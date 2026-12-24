import { useEffect, useRef } from 'react';
import { ops } from '../../core/ops';
import { store } from '../../core/store';
import { defaultSubtitleStyle, isTooFast, MAX_READING_SPEED, readingSpeed } from '../../core/subtitles';
import type { Subtitle, SubtitleStyle } from '../../core/types';
import { Row, Select } from '../components/fields';
import { TimecodeField } from '../components/TimecodeField';
import { ui, useUi } from '../components/ui-state';
import { Icon } from '../icons';
import { Lettering, Plain } from '../inspector/Lettering';
import { Section } from '../inspector/Section';
import { useEditor } from '../useEditor';
import { subtitlesOf } from './actions';
import { SubtitleText } from './SubtitleText';
import './subtitles.css';

/** The properties of the one subtitle that is selected. */
export function SubtitleInspector({ subtitle }: { subtitle: Subtitle }) {
  const fps = useEditor((s) => s.project.settings.fps);
  const locked = useEditor((s) => s.project.subtitles?.locked ?? false);
  const { id, start, duration } = subtitle;
  const speed = Math.round(readingSpeed(subtitle, fps));
  return (
    <>
      {locked && <p className="locked-note"><Icon name="lock" size={14} /> The subtitle track is locked. Unlock it to make changes.</p>}
      <fieldset disabled={locked}>
        <Section id="subtitle" title="Subtitle">
          <SubtitleText subtitle={subtitle} label="Text" rows={3} />
          <Row label="Position">
            <TimecodeField label="Position on the timeline" frame={start} fps={fps} onCommit={(f) => store.edit('Move subtitle',
              (p) => ops.moveClips(p, { ids: [id], anchorId: id, deltaFrames: f - start, trackDelta: 0 }))} />
          </Row>
          <Row label="Duration">
            <TimecodeField label="Duration" frame={duration} fps={fps} onCommit={(f) => store.edit('Trim subtitle',
              (p) => ops.trimSubtitle(p, { id, edge: 'end', delta: Math.max(1, f) - duration }))} />
          </Row>
          <Row label="Reading speed">
            <span className={isTooFast(subtitle, fps) ? 'subtitle-speed is-fast' : ''}>
              {isTooFast(subtitle, fps) && <Icon name="warning" size={13} />}{speed} characters per second
            </span>
            {isTooFast(subtitle, fps) && <span className="hint">More than {MAX_READING_SPEED} is hard to follow: show it longer, or say it shorter.</span>}
          </Row>
        </Section>
      </fieldset>
      <SubtitleLook />
    </>
  );
}

const POSITIONS = [
  { value: 'bottom', label: 'At the bottom' }, { value: 'middle', label: 'In the middle' }, { value: 'top', label: 'At the top' },
] as const satisfies readonly { value: SubtitleStyle['position']; label: string }[];

/** One look for all subtitles. */
export function SubtitleLook() {
  const style = useEditor((s) => s.project.subtitles?.style);
  const height = useEditor((s) => s.project.settings.height);
  const width = useEditor((s) => s.project.settings.width);
  const wanted = useUi((s) => s.subtitleStyle);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!wanted) return;
    box.current?.scrollIntoView({ block: 'nearest' });
    box.current?.querySelector('button')?.focus({ preventScroll: true });
    ui.set({ subtitleStyle: false });
  }, [wanted]);
  if (!style) return null;
  const patch = (change: Partial<SubtitleStyle>, coalesce = false) => store.edit(
    'Look of the subtitles', (p) => ops.setSubtitleStyle(p, change), coalesce ? `subtitle-style:${Object.keys(change).join()}` : undefined,
  );
  const done = () => store.endCoalesce();
  return (
    <div ref={box}>
      <Section id="subtitle-style" title="Look of all subtitles" wanted={wanted}>
        <Lettering look={style} onChange={patch} onDone={done} />
        <Row label="Place">
          {(id) => <Select id={id} label="Place in the picture" value={style.position} options={POSITIONS} onChange={(position) => patch({ position })} />}
        </Row>
        {style.position !== 'middle' && (
          <Plain label="From the edge" value={style.margin} min={0} max={Math.round(height / 2)} step={1} unit="px" onChange={(margin) => patch({ margin }, true)} onDone={done} />
        )}
        <Plain label="Side margins" value={style.sideMargin} min={0} max={Math.round(width * 0.4)} step={1} unit="px" onChange={(sideMargin) => patch({ sideMargin }, true)} onDone={done} />
        <button type="button" className="button button-small" onClick={() => patch(defaultSubtitleStyle(store.getState().project.settings))}>Standard look</button>
      </Section>
    </div>
  );
}

/** Whether everything that is selected is a subtitle; false when nothing is. */
export const useOnlySubtitles = (): boolean => useEditor((s) => {
  if (s.selection.length === 0) return false;
  const ids = new Set(subtitlesOf(s).map((item) => item.id));
  return s.selection.every((id) => ids.has(id));
});
