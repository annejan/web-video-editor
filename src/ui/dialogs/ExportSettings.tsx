import type { ReactNode } from 'react';
import type { ExportCapabilities } from '../../core/contracts';
import { formatTimecode, fpsValue } from '../../core/time';
import type { ProjectSettings } from '../../core/types';
import { Row, Select } from '../components/fields';
import { NumberField } from '../components/NumberField';
import {
  AUDIO_LABELS, audioBitrate, CONTAINER_LABELS, type ExportForm, QUALITIES, sameShape, sizeForSide, VIDEO_LABELS, videoBitrate,
} from './export-presets';

interface ExportSettingsProps {
  form: ExportForm;
  caps: ExportCapabilities;
  settings: ProjectSettings;
  onChange: (patch: Partial<ExportForm>) => void;
  marked: { from: number; to: number } | null;
  onlyMarked: boolean;
  onOnlyMarked: (on: boolean) => void;
  /** More about the sound, when there is any. */
  sound?: ReactNode;
  /** More settings, above the choice of the part. */
  children?: ReactNode;
}

const SIDES = [2160, 1440, 1080, 720, 480, 360];

export function ExportSettings({ form, caps, settings, onChange, marked, onlyMarked, onOnlyMarked, sound, children }: ExportSettingsProps) {
  const container = caps.containers.find((c) => c.container === form.container);
  const sizes = [
    { key: 'project', label: `Project size, ${settings.width} × ${settings.height}`, width: settings.width, height: settings.height },
    ...SIDES.map((side) => {
      const s = sizeForSide(settings, side);
      return { key: `side-${side}`, label: `${side}p, ${s.width} × ${s.height}`, ...s };
    }).filter((s) => s.width !== settings.width || s.height !== settings.height),
    { key: 'vertical', label: 'Vertical, 1080 × 1920', width: 1080, height: 1920 },
    { key: 'square', label: 'Square, 1080 × 1080', width: 1080, height: 1080 },
  ].filter((s, i, all) => all.findIndex((o) => o.width === s.width && o.height === s.height) === i);
  const size = sizes.find((s) => s.width === form.width && s.height === form.height);
  const fps = fpsValue(settings.fps);
  const kbps = Math.round(videoBitrate(form, fps) / 1000);

  return (
    <>
      <Row label="Format">
        {(id) => (
          <Select id={id} label="Format" value={form.container} options={caps.containers.map((c) => ({ value: c.container, label: `${CONTAINER_LABELS[c.container]}${c.video.length ? '' : ', sound only'}` }))}
            onChange={(next) => {
              const c = caps.containers.find((x) => x.container === next);
              onChange({ container: next, ...(c?.video.length ? (form.video ? {} : { video: c.video[0] ?? null }) : { video: null }) });
            }} />
        )}
      </Row>
      {container && container.video.length > 0 && (
        <Row label="Picture">
          {(id) => (
            <Select id={id} label="Picture" value={form.video ?? 'none'} options={[...container.video.map((v) => ({ value: v, label: VIDEO_LABELS[v] })), ...(container.audio.length ? [{ value: 'none' as const, label: 'No picture' }] : [])]}
              onChange={(v) => onChange(v === 'none' ? { video: null, audio: form.audio ?? container.audio[0] ?? null } : { video: v })} />
          )}
        </Row>
      )}
      {form.container === 'mp4' && form.video && form.video !== 'avc' && !container?.video.includes('avc') && (
        <p className="hint export-note">This browser cannot make H.264 video. An MP4 file with {VIDEO_LABELS[form.video]} plays in current browsers and players, but not on older televisions and telephones.</p>
      )}
      <Row label="Sound">
        {(id) => (
          <Select id={id} label="Sound" value={form.audio ?? 'none'} options={[...(container?.audio ?? []).map((a) => ({ value: a, label: AUDIO_LABELS[a] })), ...(form.video ? [{ value: 'none' as const, label: 'No sound' }] : [])]}
            onChange={(a) => onChange({ audio: a === 'none' ? null : a })} />
        )}
      </Row>
      {form.audio === 'opus' && (form.container === 'mp4' || form.container === 'mov') && (
        <p className="hint export-note">An {form.container.toUpperCase()} file with Opus plays in browsers and most players, but not in QuickTime and on some televisions.{container?.audio.includes('aac') ? ' AAC plays everywhere.' : ''}</p>
      )}
      {form.audio && sound}
      {form.video && (
        <>
          <Row label="Size">
            {(id) => (
              <Select id={id} label="Size" value={size?.key ?? 'other'} options={[...sizes.map((s) => ({ value: s.key, label: s.label })), ...(size ? [] : [{ value: 'other', label: 'Own size' }])]}
                onChange={(key) => {
                  const s = sizes.find((o) => o.key === key);
                  if (s) onChange({ width: s.width, height: s.height });
                }} />
            )}
          </Row>
          <Row label="Width × height">
            <NumberField label="Width" value={form.width} min={16} max={8192} step={2} unit="px" onChange={(w) => onChange({ width: Math.round(w / 2) * 2 })} />
            <NumberField label="Height" value={form.height} min={16} max={8192} step={2} unit="px" onChange={(h) => onChange({ height: Math.round(h / 2) * 2 })} />
          </Row>
          {!sameShape(form, settings) && (
            <p className="hint export-note">This has another shape than the project ({settings.width} × {settings.height}). The whole picture is shown, with bars beside or above it. To fill the frame, change the size in the project settings instead.</p>
          )}
        </>
      )}
      {(form.video || form.audio !== 'pcm-s16') && (
        <Row label="Quality">
          {(id) => (
            <Select id={id} label="Quality" value={form.quality} options={QUALITIES}
              onChange={(quality) => onChange(quality === 'custom'
                ? { quality, videoKbps: kbps, audioKbps: Math.round(audioBitrate({ ...form, audio: 'aac' }, settings.sampleRate) / 1000) }
                : { quality })} />
          )}
        </Row>
      )}
      {form.quality === 'custom' ? (
        <Row label="Bitrate">
          {form.video && <NumberField label="Picture bitrate" value={form.videoKbps} min={100} max={400_000} step={100} digits={0} unit="kbit/s" onChange={(videoKbps) => onChange({ videoKbps })} />}
          {form.audio && form.audio !== 'pcm-s16' && <NumberField label="Sound bitrate" value={form.audioKbps} min={32} max={510} step={8} digits={0} unit="kbit/s" onChange={(audioKbps) => onChange({ audioKbps })} />}
        </Row>
      ) : form.video && (
        <Row label="Bitrate"><span className="row-value">{kbps >= 1000 ? `${(kbps / 1000).toFixed(1)} Mbit/s` : `${kbps} kbit/s`}, {Number(fps.toFixed(3))} frames per second</span></Row>
      )}
      {children}
      <fieldset className="range-choice">
        <legend>Part</legend>
        <label className="check"><input type="radio" name="range" checked={!onlyMarked || !marked} onChange={() => onOnlyMarked(false)} /><span>Whole timeline</span></label>
        <label className="check" title={marked ? undefined : 'Mark a part with I and O in the project monitor'}>
          <input type="radio" name="range" checked={onlyMarked && marked !== null} disabled={!marked} onChange={() => onOnlyMarked(true)} />
          <span>Marked part{marked ? `, ${formatTimecode(marked.from, settings.fps)} to ${formatTimecode(marked.to - 1, settings.fps)}` : ' (mark with I and O)'}</span>
        </label>
      </fieldset>
    </>
  );
}
