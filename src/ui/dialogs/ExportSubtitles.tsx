import { useState } from 'react';
import type { ExportCapabilities, ExportOptions } from '../../core/contracts';
import { store } from '../../core/store';
import { subtitleFile, subtitlesOf } from '../subtitles/actions';
import { Check, Row, Select } from '../components/fields';
import { useEditor } from '../useEditor';
import type { ExportForm } from './export-presets';

type How = NonNullable<ExportOptions['subtitles']>;

const LABELS: Record<How, string> = { picture: 'In the picture', track: 'As a track to switch on', none: 'Leave them out' };

/** What becomes of the subtitles. Not part of the form, because it does not depend on the preset. */
export interface SubtitleChoice {
  how: How;
  /** An .srt file beside the video. */
  file: boolean;
}

export function useSubtitleChoice(form: ExportForm | null, caps: ExportCapabilities | null) {
  const [choice, setChoice] = useState<SubtitleChoice>({ how: 'picture', file: false });
  const some = useEditor((s) => subtitlesOf(s).some((item) => item.text.trim() !== ''));
  const inTrack = caps?.containers.find((c) => c.container === form?.container)?.subtitles ?? false;
  const how: How = choice.how === 'track' && !inTrack ? 'picture' : choice.how;
  return {
    some, inTrack, choice: { ...choice, how }, setChoice,
    options: some && how !== 'picture' ? { subtitles: how } : {},
    /** With the name of the video, so that players find it by themselves. */
    makeFile: (videoName: string, range: { from: number; to: number } | null): File | null =>
      (some && choice.file ? subtitleFile(videoName.replace(/\.[^.]+$/, ''), 'srt', range ?? undefined) : null),
  };
}

export function ExportSubtitles({ state, withPicture }: { state: ReturnType<typeof useSubtitleChoice>; withPicture: boolean }) {
  const { some, inTrack, choice, setChoice } = state;
  if (!some) return null;
  const hidden = store.getState().project.subtitles?.hidden ?? false;
  const options: How[] = ['picture', ...(inTrack ? ['track' as const] : []), 'none'];
  return (
    <>
      {withPicture && (
        <Row label="Subtitles">
          {(id) => (
            <Select id={id} label="Subtitles" value={choice.how} options={options.map((value) => ({ value, label: LABELS[value] }))}
              onChange={(how) => setChoice({ ...choice, how })} />
          )}
        </Row>
      )}
      {withPicture && hidden && choice.how === 'picture' && (
        <p className="hint export-note">The subtitle track is hidden, so the subtitles will not be in the picture.</p>
      )}
      {withPicture && choice.how === 'track' && (
        <p className="hint export-note">Players such as mpv show them in the look of the player. Browsers do not show a track inside a file.</p>
      )}
      <Row label={withPicture ? '' : 'Subtitles'}>
        <Check label="Also as an .srt file" checked={choice.file} onChange={(file) => setChoice({ ...choice, file })} />
      </Row>
    </>
  );
}
