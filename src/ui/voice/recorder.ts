import { store } from '../../core/store';
import { media } from '../../media';
import { saveNow } from '../../persist';
import { Recorder, type RecordOptions } from '../../record/recorder';
import { type InterruptedTake, interruptedTakes } from '../../record/take';
import { formatDuration } from '../components/format';
import { readStored, writeStored } from '../components/stored';
import { toast, ui } from '../components/ui-state';
import { player } from '../services';
import { unsavedRecordings } from './save';

/** One for the whole page, like the player. */
export const recorder = new Recorder({ store, media, player, saveNow, tell: (text, detail) => toast(text, 'error', detail) });

export type VoiceOptions = Omit<RecordOptions, 'trackId'>;

const DEFAULTS: VoiceOptions = { deviceId: null, processing: false, countIn: true, mute: true, offset: 0 };
/** Milliseconds. */
export const MAX_OFFSET = 1000;

const isOptions = (value: unknown): boolean => {
  if (typeof value !== 'object' || value === null) return false;
  const { deviceId, processing, countIn, mute, offset } = value as Partial<Record<keyof VoiceOptions, unknown>>;
  return (deviceId === null || typeof deviceId === 'string') && [processing, countIn, mute].every((v) => typeof v === 'boolean')
    && typeof offset === 'number' && Math.abs(offset) <= MAX_OFFSET;
};

/** Belongs to the equipment, so it is kept for the browser and not in the project. */
export const readOptions = (): VoiceOptions => readStored('voice', DEFAULTS, isOptions);
export const writeOptions = (options: VoiceOptions): void => writeStored('voice', options);

export const openVoiceOver = (): void => ui.set({ voiceOver: true });

export function closeVoiceOver(): void {
  if (recorder.busy) return;
  recorder.close();
  ui.set({ voiceOver: false });
}

/** Asks before the page goes away with a recording that is being made, or that could not be stored and exists only here. */
export function guardRecording(): void {
  window.addEventListener('beforeunload', (e) => {
    const onlyHere = () => unsavedRecordings(store.getState().project).some((a) => media.problem(a.id) !== null);
    if (recorder.busy || onlyHere()) e.preventDefault();
  });
}

/** Offers what is left of recordings during which the page was closed or crashed, one after the other. */
export async function offerInterrupted(): Promise<void> {
  try {
    ask(await interruptedTakes());
  } catch (error) {
    console.warn('Could not look for recordings that were cut short.', error);
  }
}

function ask([take, ...others]: InterruptedTake[]): void {
  if (!take) return;
  const here = take.note?.projectId === store.getState().project.id;
  const next = () => ask(others);
  const of = take.note && !here ? ` for “${take.note.projectName}”` : '';
  ui.set({
    question: {
      title: 'A recording was cut short',
      text: `The editor was closed during a voice-over${of}. ${formatDuration(take.seconds)} of it could be kept. ${here && take.note?.offset !== null
        ? 'It can go to its place on the timeline.' : 'It can go into the bin of this project.'} After Cancel you are asked again next time.`,
      answers: [
        { label: 'Delete it', run: () => void take.discard().then(next) },
        { label: 'Add to the project', run: () => void recorder.recover(take).then(next) },
      ],
    },
  });
}
