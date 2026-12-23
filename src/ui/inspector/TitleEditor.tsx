import { useEffect, useRef } from 'react';
import { ops } from '../../core/ops';
import { store } from '../../core/store';
import type { TitleClip, TitleStyle } from '../../core/types';
import { IconButton } from '../components/Button';
import { Check, ColourField, Row } from '../components/fields';
import { NumberField } from '../components/NumberField';
import { Slider } from '../components/Slider';
import { attempt, toast, ui, useUi } from '../components/ui-state';
import { canAskFonts, cssFamily, GENERIC, readLocalFonts, useFonts } from './fonts';

const ALIGN = [
  { value: 'left', icon: 'align-left', label: 'Align left' },
  { value: 'center', icon: 'align-center', label: 'Centre' },
  { value: 'right', icon: 'align-right', label: 'Align right' },
] as const;

export function TitleEditor({ clip }: { clip: TitleClip }) {
  const { title } = clip;
  const patch = (change: Partial<TitleStyle>, coalesce = false) => store.edit(
    'Edit title',
    (p) => ops.updateClip(p, clip.id, (c) => (c.kind === 'title' ? { ...c, title: { ...c.title, ...change } } : c)),
    coalesce ? `title:${clip.id}:${Object.keys(change).join()}` : undefined,
  );
  const done = () => store.endCoalesce();

  const text = useRef<HTMLTextAreaElement>(null);
  const textAtFocus = useRef(title.text);
  const wanted = useUi((s) => s.titleToEdit === clip.id);
  useEffect(() => {
    if (!wanted) return;
    text.current?.focus();
    text.current?.select();
    ui.set({ titleToEdit: null });
  }, [wanted]);

  return (
    <>
      <textarea
        ref={text}
        className="title-text" aria-label="Text" dir="auto" value={title.text} rows={Math.min(8, Math.max(2, title.text.split('\n').length))}
        placeholder="Type the title" onChange={(e) => patch({ text: e.currentTarget.value }, true)} onBlur={done} onFocus={() => { textAtFocus.current = title.text; }}
        onKeyDown={(e) => {
          // The field undoes the typing. Before that there is only the title itself, which has just been added perhaps.
          if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.key.toLowerCase() !== 'z' || title.text !== textAtFocus.current) return;
          e.preventDefault();
          store.undo();
        }}
      />
      <Row label="Font">{(id) => <FontSelect id={id} value={title.fontFamily} onChange={(fontFamily) => patch({ fontFamily })} />}</Row>
      <Row label="Style">
        <span className="button-group">
          <IconButton icon="bold" label="Bold" pressed={title.bold} onClick={() => patch({ bold: !title.bold })} />
          <IconButton icon="italic" label="Italic" pressed={title.italic} onClick={() => patch({ italic: !title.italic })} />
        </span>
        <span className="button-group" role="group" aria-label="Alignment">
          {ALIGN.map((a) => (
            <IconButton key={a.value} icon={a.icon} label={a.label} pressed={title.align === a.value} onClick={() => patch({ align: a.value })} />
          ))}
        </span>
      </Row>
      <Plain label="Size" value={title.fontSize} min={8} max={400} hardMax={2000} step={1} unit="px" onChange={(fontSize) => patch({ fontSize }, true)} onDone={done} />
      <Plain label="Line height" value={title.lineHeight} min={0.6} max={3} step={0.05} onChange={(lineHeight) => patch({ lineHeight }, true)} onDone={done} />
      <Row label="Colour"><ColourField label="Text colour" value={title.color} onChange={(color) => patch({ color }, true)} onDone={done} /></Row>
      <Plain label="Outline" value={title.outlineWidth} min={0} max={40} hardMax={200} step={0.5} unit="px" onChange={(outlineWidth) => patch({ outlineWidth }, true)} onDone={done} />
      {title.outlineWidth > 0 && (
        <Row label="Outline colour"><ColourField label="Outline colour" value={title.outlineColor} onChange={(outlineColor) => patch({ outlineColor }, true)} onDone={done} /></Row>
      )}
      <Row label="Behind text">
        <Check label="Shadow" checked={title.shadow} onChange={(shadow) => patch({ shadow })} />
        <Check label="Box" checked={title.boxColor !== null} onChange={(on) => patch({ boxColor: on ? '#000000' : null })} />
      </Row>
      {title.boxColor !== null && (
        <>
          <Row label="Box colour"><ColourField label="Box colour" value={title.boxColor} onChange={(boxColor) => patch({ boxColor }, true)} onDone={done} /></Row>
          <Plain label="Box opacity" value={Math.round(title.boxOpacity * 100)} min={0} max={100} step={1} unit="%" onChange={(v) => patch({ boxOpacity: v / 100 }, true)} onDone={done} />
        </>
      )}
    </>
  );
}

interface PlainProps {
  label: string;
  value: number;
  min: number;
  max: number;
  hardMax?: number;
  step: number;
  unit?: string;
  onChange: (value: number) => void;
  onDone: () => void;
}

/** Slider and number for a value that cannot be animated. */
function Plain({ label, value, min, max, hardMax = max, step, unit, onChange, onDone }: PlainProps) {
  return (
    <div className="param">
      <span className="param-label">{label}</span>
      <Slider label={label} value={Math.min(max, value)} min={min} max={max} step={step} onChange={onChange} onDone={onDone} />
      <NumberField label={`${label}, value`} value={value} min={min} max={hardMax} step={step} unit={unit} onChange={onChange} onDone={onDone} />
    </div>
  );
}

function FontSelect({ id, value, onChange }: { id: string; value: string; onChange: (value: string) => void }) {
  const { families, complete } = useFonts();
  const known = GENERIC.some((g) => g.value === value) || families.some((f) => cssFamily(f) === value);
  return (
    <>
      <select id={id} className="select" value={value} onChange={(e) => {
        onChange(e.currentTarget.value);
        // Otherwise the next letter key picks another font in place of a tool.
        e.currentTarget.blur();
      }}
      >
        {!known && <option value={value}>{value.split(',')[0]?.replace(/"/g, '')}</option>}
        <optgroup label="General">{GENERIC.map((g) => <option key={g.value} value={g.value}>{g.label}</option>)}</optgroup>
        <optgroup label={complete ? 'On this computer' : 'Common fonts'}>
          {families.map((f) => <option key={f} value={cssFamily(f)}>{f}</option>)}
        </optgroup>
      </select>
      {!complete && canAskFonts() && (
        <button type="button" className="button button-quiet" title="The browser asks for permission to read the names of your fonts"
          onClick={() => attempt('The fonts could not be read.', async () => {
            if (!await readLocalFonts()) toast('The browser did not give the list of fonts.');
          })}
        >
          All my fonts
        </button>
      )}
    </>
  );
}
