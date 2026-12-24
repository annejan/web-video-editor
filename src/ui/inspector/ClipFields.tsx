import { canKeepPitch, isStill, ops } from '../../core/ops';
import { store } from '../../core/store';
import type { BlendMode, Clip, FitMode, Track, Transition, TransitionType } from '../../core/types';
import { findClip, type SelectedGroup } from '../components/clips';
import { Check, ColourField, Row, Select } from '../components/fields';
import { NumberField } from '../components/NumberField';
import { TimecodeField } from '../components/TimecodeField';
import { toast } from '../components/ui-state';
import { changeSpeed } from '../menu/actions';
import { resizeFreezeFrame, setReversed } from '../menu/time-actions';
import { useEditor } from '../useEditor';
import { AnimatedField } from './AnimatedField';
import { Normalise } from './Normalise';
import { soundTarget, transformTarget } from './targets';

const FITS = [
  { value: 'contain', label: 'Fit inside' }, { value: 'cover', label: 'Fill and crop' }, { value: 'stretch', label: 'Stretch' }, { value: 'none', label: 'Original size' },
] as const satisfies readonly { value: FitMode; label: string }[];

const BLENDS = [
  { value: 'normal', label: 'Normal' }, { value: 'multiply', label: 'Multiply' }, { value: 'screen', label: 'Screen' }, { value: 'overlay', label: 'Overlay' },
  { value: 'add', label: 'Add' }, { value: 'darken', label: 'Darken' }, { value: 'lighten', label: 'Lighten' }, { value: 'difference', label: 'Difference' },
] as const satisfies readonly { value: BlendMode; label: string }[];

const TRANSITIONS = [
  { value: 'none', label: 'None' }, { value: 'crossfade', label: 'Crossfade' }, { value: 'dip-to-black', label: 'Dip to black' },
  { value: 'wipe-left', label: 'Wipe left' }, { value: 'wipe-right', label: 'Wipe right' }, { value: 'wipe-up', label: 'Wipe up' }, { value: 'wipe-down', label: 'Wipe down' },
  { value: 'slide-left', label: 'Slide left' }, { value: 'slide-right', label: 'Slide right' }, { value: 'circle', label: 'Circle' }, { value: 'zoom', label: 'Zoom' },
] as const satisfies readonly { value: TransitionType | 'none'; label: string }[];

const update = (label: string, id: string, fn: (clip: Clip) => Clip): void => store.edit(label, (p) => ops.updateClip(p, id, fn));

/** Name, place, length and speed: the same for the picture and its sound. */
export function CommonFields({ group }: { group: SelectedGroup }) {
  const fps = useEditor((s) => s.project.settings.fps);
  const clip = (group.video ?? group.audio)!.clip;
  const timed = useEditor((s) => !isStill(s.project, clip));
  const ids = [group.video?.clip.id, group.audio?.clip.id].filter((id) => id !== undefined);
  const trim = (delta: number) => {
    if (clip.kind === 'media' && clip.frozen) resizeFreezeFrame(clip, delta);
    else store.edit('Change duration', (p) => ops.trimClip(p, { id: clip.id, edge: 'end', delta }));
    const now = findClip(store.getState().project, clip.id)?.clip.duration ?? 0;
    if (delta > 0 && now < clip.duration + delta) toast('The clip is as long as it can be: the file or the space on the track ends.');
  };
  const move = (delta: number) => {
    const before = store.getState().project;
    store.edit('Move clip', (p) => ops.moveClips(p, { ids, anchorId: clip.id, deltaFrames: delta, trackDelta: 0 }));
    if (store.getState().project === before && delta !== 0) toast('The clip cannot be moved there: it is too far away, or a linked clip is on a locked track.');
  };
  return (
    <>
      <Row label="Name">
        {(id) => (
          <input id={id} key={clip.name} type="text" className="text-input" defaultValue={clip.name} spellCheck={false}
            onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
            onBlur={(e) => {
              const name = e.currentTarget.value.trim();
              if (name && name !== clip.name) store.edit('Rename clip', (p) => ids.reduce((q, i) => ops.updateClip(q, i, (c) => ({ ...c, name })), p));
              else e.currentTarget.value = clip.name;
            }}
          />
        )}
      </Row>
      <Row label="Position">
        <TimecodeField label="Position on the timeline" frame={clip.start} fps={fps}
          onCommit={(f) => move(f - clip.start)} />
      </Row>
      <Row label="Duration">
        <TimecodeField label="Duration" frame={clip.duration} fps={fps} onCommit={(f) => trim(Math.max(1, f) - clip.duration)} />
      </Row>
      {clip.kind === 'media' && timed && (
        <Row label="Speed">
          <NumberField label="Speed" value={clip.speed * 100} min={5} max={2000} step={5} digits={1} unit="%"
            onChange={(v) => changeSpeed(clip.id, v / 100)} />
          {clip.speed !== 1 && (
            <button type="button" className="button button-small" onClick={() => changeSpeed(clip.id, 1)}>Normal</button>
          )}
          <Check label="Reverse" checked={clip.reversed ?? false} onChange={(on) => setReversed([clip.id], on)} />
        </Row>
      )}
      {clip.kind === 'media' && timed && clip.speed !== 1 && group.audio && <PitchField clip={group.audio.clip} />}
    </>
  );
}

function PitchField({ clip }: { clip: Clip }) {
  if (clip.kind !== 'media') return null;
  const keep = clip.keepPitch ?? false;
  return (
    <Row label="" hint={keep && !canKeepPitch(clip.speed) ? 'Only possible from 25% to 400%. At this speed the pitch changes too.' : undefined}>
      <Check label="Keep the pitch of the sound" checked={keep}
        onChange={(keepPitch) => store.edit(keepPitch ? 'Keep pitch' : 'Change pitch with speed', (p) => ops.setKeepPitch(p, { id: clip.id, keepPitch }))} />
    </Row>
  );
}

const percent = { toShown: (v: number) => v * 100, fromShown: (v: number) => v / 100 };

export function PictureFields({ clip }: { clip: Clip }) {
  const width = useEditor((s) => s.project.settings.width);
  const height = useEditor((s) => s.project.settings.height);
  const { x, y, scale, rotation } = clip.transform;
  const moved = [x, y, rotation].some((a) => a.value !== 0 || a.keyframes.length) || scale.value !== 1 || scale.keyframes.length > 0;
  return (
    <>
      {clip.kind === 'color' && (
        <Row label="Colour">
          <ColourField label="Colour" value={clip.color} onDone={() => store.endCoalesce()}
            onChange={(color) => store.edit('Change colour', (p) => ops.updateClip(p, clip.id, (c) => (c.kind === 'color' ? { ...c, color } : c)), `color:${clip.id}`)} />
        </Row>
      )}
      {clip.kind === 'media' && (
        <Row label="Fit">{(id) => <Select id={id} label="Fit" value={clip.fit} options={FITS} onChange={(fit) => update('Change fit', clip.id, (c) => ({ ...c, fit }))} />}</Row>
      )}
      <Row label="Blend">{(id) => <Select id={id} label="Blend" value={clip.blend} options={BLENDS} onChange={(blend) => update('Change blending', clip.id, (c) => ({ ...c, blend }))} />}</Row>
      <AnimatedField label="X" clip={clip} target={transformTarget('x')} min={-width} max={width} hardMin={-width * 10} hardMax={width * 10} step={1} unit="px" defaultValue={0} />
      <AnimatedField label="Y" clip={clip} target={transformTarget('y')} min={-height} max={height} hardMin={-height * 10} hardMax={height * 10} step={1} unit="px" defaultValue={0} />
      <AnimatedField label="Scale" clip={clip} target={transformTarget('scale')} min={0} max={400} hardMax={2000} step={0.5} unit="%" defaultValue={1} {...percent} />
      <AnimatedField label="Rotation" clip={clip} target={transformTarget('rotation')} min={-180} max={180} hardMin={-36000} hardMax={36000} step={0.5} unit="°" defaultValue={0} />
      <AnimatedField label="Opacity" clip={clip} target={transformTarget('opacity')} min={0} max={100} step={1} unit="%" defaultValue={1} {...percent} />
      {moved && (
        <Row label="">
          <button type="button" className="button button-small" onClick={() => update('Reset position', clip.id, (c) => ({
            ...c, transform: { ...c.transform, x: still(0), y: still(0), scale: still(1), rotation: still(0) },
          }))}
          >
            Reset position and size
          </button>
        </Row>
      )}
      <Fades clip={clip} />
    </>
  );
}

const still = (value: number) => ({ value, keyframes: [] });

const SILENCE = -60;
const decibels = {
  toShown: (gain: number) => (gain > 0 ? Math.max(SILENCE, 20 * Math.log10(gain)) : SILENCE),
  fromShown: (db: number) => (db <= SILENCE ? 0 : 10 ** (db / 20)),
  format: (db: number) => (db <= SILENCE ? '−∞' : null),
};

export function SoundFields({ clip }: { clip: Clip }) {
  return (
    <>
      <AnimatedField label="Volume" clip={clip} target={soundTarget('volume')} min={SILENCE} max={12} hardMax={24} step={0.1} unit="dB" defaultValue={1} {...decibels} />
      {clip.kind === 'media' && <Normalise ids={[clip.id]} />}
      <AnimatedField label="Pan" clip={clip} target={soundTarget('pan')} min={-100} max={100} step={1} defaultValue={0} {...percent} />
      <Fades clip={clip} />
    </>
  );
}

function Fades({ clip }: { clip: Clip }) {
  const fps = useEditor((s) => s.project.settings.fps);
  return (
    <>
      <Row label="Fade in"><TimecodeField label="Fade in" frame={clip.fadeIn} fps={fps} onCommit={(fadeIn) => update('Fade in', clip.id, (c) => ({ ...c, fadeIn }))} /></Row>
      <Row label="Fade out"><TimecodeField label="Fade out" frame={clip.fadeOut} fps={fps} onCommit={(fadeOut) => update('Fade out', clip.id, (c) => ({ ...c, fadeOut }))} /></Row>
    </>
  );
}

const isUnlocked = (m: { clip: Clip; track: Track } | null): m is { clip: Clip; track: Track } => m !== null && !m.track.locked;

/** The transition into this clip. The sound of a linked pair crossfades over the same time. */
export function TransitionFields({ group }: { group: SelectedGroup }) {
  const fps = useEditor((s) => s.project.settings.fps);
  const transition = (group.video ?? group.audio)!.clip.transitionIn;
  const set = (next: Transition | null) => store.edit(next ? 'Transition' : 'Remove transition', (p) => {
    const q = isUnlocked(group.video) ? ops.setTransition(p, group.video.clip.id, next) : p;
    return isUnlocked(group.audio) ? ops.setTransition(q, group.audio.clip.id, next && { type: 'crossfade', duration: next.duration }) : q;
  });
  const options = group.video ? TRANSITIONS : TRANSITIONS.slice(0, 2);
  return (
    <>
      <Row label="Into this clip">
        {(id) => (
          <Select id={id} label="Transition into this clip" value={transition?.type ?? 'none'} options={options}
            onChange={(type) => set(type === 'none' ? null : { type, duration: transition?.duration ?? Math.max(1, Math.round((fps.num / fps.den) * 0.5)) })} />
        )}
      </Row>
      {transition && (
        <Row label="Duration">
          <TimecodeField label="Duration of the transition" frame={transition.duration} fps={fps} onCommit={(f) => set({ ...transition, duration: Math.max(1, f) })} />
        </Row>
      )}
    </>
  );
}
