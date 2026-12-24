import { type ReactNode, useState } from 'react';
import { effectDef, EFFECT_DEFS, type EffectParamDef } from '../../core/effect-defs';
import { ops } from '../../core/ops';
import { store } from '../../core/store';
import type { Clip, EffectInstance, TrackKind } from '../../core/types';
import { IconButton } from '../components/Button';
import { Check, ColourField, Row } from '../components/fields';
import { Menu, type MenuEntry } from '../components/Menu';
import { attempt } from '../components/ui-state';
import { Icon } from '../icons';
import { player } from '../services';
import { AnimatedField } from './AnimatedField';
import { CurveEditor } from './CurveEditor';
import { LutField } from './LutField';
import { Section } from './Section';
import { effectTarget } from './targets';

function addEntries(clip: Clip, target: TrackKind): MenuEntry[] {
  const entries: MenuEntry[] = [];
  let category = '';
  for (const def of EFFECT_DEFS) {
    if (def.target !== target) continue;
    if (def.category !== category) entries.push({ heading: def.category });
    category = def.category;
    entries.push({ label: def.label, run: () => store.edit(`Add ${def.label.toLowerCase()}`, (p) => ops.addEffect(p, clip.id, def.type)) });
  }
  return entries;
}

export function EffectStack({ clip, target }: { clip: Clip; target: TrackKind }) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const add = (
    <button type="button" className="button button-small" aria-haspopup="menu" aria-expanded={menu !== null}
      onClick={(e) => {
        const box = e.currentTarget.getBoundingClientRect();
        setMenu(menu ? null : { x: box.left, y: box.bottom + 2 });
      }}
    >
      <Icon name="plus" size={12} /> Add effect
    </button>
  );
  return (
    <Section id={`effects-${target}`} title={target === 'video' ? 'Picture effects' : 'Sound effects'} action={add}>
      {clip.effects.length === 0 && <p className="hint">No effects. They are applied from top to bottom.</p>}
      {clip.effects.map((effect, i) => <Effect key={effect.id} clip={clip} effect={effect} index={i} count={clip.effects.length} />)}
      {menu && <Menu label="Add effect" at={menu} entries={addEntries(clip, target)} onClose={() => setMenu(null)} />}
    </Section>
  );
}

/** A parameter with only two values, e.g. mirror on or off. */
const isSwitch = (p: EffectParamDef): boolean => p.max - p.min === p.step;

function Effect({ clip, effect, index, count }: { clip: Clip; effect: EffectInstance; index: number; count: number }) {
  const def = effectDef(effect.type);
  const name = def?.label ?? effect.type;
  const change = (what: string, fn: (e: EffectInstance) => EffectInstance, key?: string) =>
    store.edit(what, (p) => ops.updateEffect(p, clip.id, effect.id, fn), key);
  const setColour = (key: string, value: string, coalesce: boolean) => change(
    `${name}: colour`, (e) => ({ ...e, colors: { ...e.colors, [key]: value } }), coalesce ? `colour:${effect.id}:${key}` : undefined,
  );
  const param = (p: EffectParamDef) => (
    <AnimatedField key={p.key} label={p.label} clip={clip} target={effectTarget(effect.id, p.key, p.default)}
      min={p.min} max={p.max} step={p.step} unit={p.unit} defaultValue={p.default} />
  );
  const groups = new Set(def?.params.flatMap((p) => p.group ?? []));
  const move = (to: number) => store.edit('Reorder effects', (p) => ops.moveEffect(p, clip.id, effect.id, to));

  return (
    <div className={`effect${effect.enabled ? '' : ' is-off'}`} role="group" aria-label={name}>
      <header className="effect-head">
        <IconButton icon={effect.enabled ? 'eye' : 'eye-off'} size={14} label={`${name} on`} tip={effect.enabled ? 'Switch the effect off' : 'Switch the effect on'}
          pressed={effect.enabled} onClick={() => change(effect.enabled ? 'Switch effect off' : 'Switch effect on', (e) => ({ ...e, enabled: !e.enabled }))} />
        <h4>{name}</h4>
        <IconButton icon="up" size={14} label={`Move ${name} up`} disabled={index === 0} onClick={() => move(index - 1)} />
        <IconButton icon="down" size={14} label={`Move ${name} down`} disabled={index === count - 1} onClick={() => move(index + 1)} />
        <IconButton icon="close" size={14} label={`Remove ${name}`}
          onClick={() => store.edit(`Remove ${name.toLowerCase()}`, (p) => ops.removeEffect(p, clip.id, effect.id))} />
      </header>
      {!def && <p className="hint">This version of the editor does not know this effect and leaves it out.</p>}
      {def?.colors.map((c) => (
        <Row key={c.key} label={c.label}>
          <ColourField label={c.label} value={effect.colors[c.key] ?? c.default} onChange={(v) => setColour(c.key, v, true)} onDone={() => store.endCoalesce()} />
          <PickColour clip={clip} index={index} onPick={(v) => setColour(c.key, v, false)} />
        </Row>
      ))}
      {def?.curves && <CurveEditor clipId={clip.id} effect={effect} defs={def.curves} />}
      {def?.lut && <LutField clipId={clip.id} effect={effect} />}
      {def?.params.filter((p) => !p.group).map((p) => (isSwitch(p) ? (
        <Row key={p.key} label="">
          <Check label={p.label} checked={(effect.params[p.key]?.value ?? p.default) > (p.min + p.max) / 2}
            onChange={(on) => change(name, (e) => ({ ...e, params: { ...e.params, [p.key]: { value: on ? p.max : p.min, keyframes: [] } } }))} />
        </Row>
      ) : param(p)))}
      {[...groups].map((group) => {
        const members = def!.params.filter((p) => p.group === group);
        return <ParamGroup key={group} name={group} effect={effect} params={members}>{members.map(param)}</ParamGroup>;
      })}
    </div>
  );
}

/** Parameters that most people leave alone. Open from the start when one of them is in use. */
function ParamGroup({ name, effect, params, children }: { name: string; effect: EffectInstance; params: EffectParamDef[]; children: ReactNode }) {
  const [open, setOpen] = useState(() => params.some(({ key, default: value }) => {
    const now = effect.params[key];
    return now !== undefined && (now.keyframes.length > 0 || now.value !== value);
  }));
  return (
    <>
      <button type="button" className="param-group" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Icon name={open ? 'down' : 'right'} size={12} /> {name}
      </button>
      {open && children}
    </>
  );
}

interface EyeDropperWindow {
  EyeDropper?: new () => { open(): Promise<{ sRGBHex: string }> };
}

/** Resolves when what has been drawn is on the screen. */
const onScreen = () => new Promise<void>((resolve) => { requestAnimationFrame(() => requestAnimationFrame(() => resolve())); });

/**
 * Takes the colour from a point on the screen, e.g. the green behind an actor. Not in every browser. Meanwhile the
 * monitor shows the clip as the effect gets it: the effect itself would already have changed the colour.
 */
function PickColour({ clip, index, onPick }: { clip: Clip; index: number; onPick: (hex: string) => void }) {
  const { EyeDropper } = window as EyeDropperWindow;
  if (!EyeDropper) return null;
  return (
    <button type="button" className="button button-small" onClick={() => attempt('The colour could not be read.', async () => {
      player.pause();
      try {
        await player.preview((p) => ops.updateClip(p, clip.id, (c) => ({ ...c, effects: c.effects.slice(0, index) })));
        await onScreen();
        const { sRGBHex } = await new EyeDropper().open();
        if (/^#[0-9a-f]{6}$/i.test(sRGBHex)) onPick(sRGBHex.toLowerCase());
      } finally {
        void player.preview(null);
      }
    })}
    >
      Pick from picture
    </button>
  );
}
