import type { TitleStyle } from '../../core/types';
import { IconButton } from '../components/Button';
import { Check, ColourField, Row } from '../components/fields';
import { NumberField } from '../components/NumberField';
import { Slider } from '../components/Slider';
import { attempt, toast } from '../components/ui-state';
import { canAskFonts, cssFamily, GENERIC, readLocalFonts, useFonts } from './fonts';

const ALIGN = [
  { value: 'left', icon: 'align-left', label: 'Align left' },
  { value: 'center', icon: 'align-center', label: 'Centre' },
  { value: 'right', icon: 'align-right', label: 'Align right' },
] as const;

type Look = Omit<TitleStyle, 'text'>;

interface LetteringProps {
  look: Look;
  /** `coalesce`: one of a series of changes, up to `onDone`. */
  onChange: (change: Partial<Look>, coalesce?: boolean) => void;
  onDone: () => void;
}

/** Font, colours, outline and box: the same for titles and for subtitles. */
export function Lettering({ look, onChange, onDone }: LetteringProps) {
  return (
    <>
      <Row label="Font">{(id) => <FontSelect id={id} value={look.fontFamily} onChange={(fontFamily) => onChange({ fontFamily })} />}</Row>
      <Row label="Style">
        <span className="button-group">
          <IconButton icon="bold" label="Bold" pressed={look.bold} onClick={() => onChange({ bold: !look.bold })} />
          <IconButton icon="italic" label="Italic" pressed={look.italic} onClick={() => onChange({ italic: !look.italic })} />
        </span>
        <span className="button-group" role="group" aria-label="Alignment">
          {ALIGN.map((a) => (
            <IconButton key={a.value} icon={a.icon} label={a.label} pressed={look.align === a.value} onClick={() => onChange({ align: a.value })} />
          ))}
        </span>
      </Row>
      <Plain label="Size" value={look.fontSize} min={8} max={400} hardMax={2000} step={1} unit="px" onChange={(fontSize) => onChange({ fontSize }, true)} onDone={onDone} />
      <Plain label="Line height" value={look.lineHeight} min={0.6} max={3} step={0.05} onChange={(lineHeight) => onChange({ lineHeight }, true)} onDone={onDone} />
      <Row label="Colour"><ColourField label="Text colour" value={look.color} onChange={(color) => onChange({ color }, true)} onDone={onDone} /></Row>
      <Plain label="Outline" value={look.outlineWidth} min={0} max={40} hardMax={200} step={0.5} unit="px" onChange={(outlineWidth) => onChange({ outlineWidth }, true)} onDone={onDone} />
      {look.outlineWidth > 0 && (
        <Row label="Outline colour"><ColourField label="Outline colour" value={look.outlineColor} onChange={(outlineColor) => onChange({ outlineColor }, true)} onDone={onDone} /></Row>
      )}
      <Row label="Behind text">
        <Check label="Shadow" checked={look.shadow} onChange={(shadow) => onChange({ shadow })} />
        <Check label="Box" checked={look.boxColor !== null} onChange={(on) => onChange({ boxColor: on ? '#000000' : null })} />
      </Row>
      {look.boxColor !== null && (
        <>
          <Row label="Box colour"><ColourField label="Box colour" value={look.boxColor} onChange={(boxColor) => onChange({ boxColor }, true)} onDone={onDone} /></Row>
          <Plain label="Box opacity" value={Math.round(look.boxOpacity * 100)} min={0} max={100} step={1} unit="%" onChange={(v) => onChange({ boxOpacity: v / 100 }, true)} onDone={onDone} />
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
export function Plain({ label, value, min, max, hardMax = max, step, unit, onChange, onDone }: PlainProps) {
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
