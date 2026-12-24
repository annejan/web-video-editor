import type { EditorStore, MediaService, Player } from '../core/contracts';
import { ops } from '../core/ops';
import { claimPriority } from '../core/priority';
import type { Asset, Id, Project } from '../core/types';
import { Alignment, placeRecording, type Placement } from './alignment';
import { type Microphone, listMicrophones, microphoneProblem, type MicrophoneChoice, openMicrophone } from './microphone';
import { type Block, openSource, type Source } from './source';
import { openTake, type FinishedTake, type InterruptedTake, type Take } from './take';
import type { TakeNote } from './take-protocol';
import { MAX_SAMPLES } from './wav';

export interface RecordOptions extends MicrophoneChoice {
  /** Null: the first audio track with room, or a new one. */
  trackId: Id | null;
  countIn: boolean;
  /** The project is not heard while recording. */
  mute: boolean;
  /** Milliseconds that the recording is moved to the right, for what the browser does not know about the equipment. */
  offset: number;
}

export type RecorderPhase =
  /** Nothing is open. */
  | 'off'
  /** Waiting for the browser, or for the user's permission. */
  | 'opening'
  /** The microphone is on, and its level can be seen. */
  | 'listening'
  | 'counting'
  | 'recording'
  | 'saving';

export interface RecorderState {
  phase: RecorderPhase;
  /** Seconds left of the count-in. */
  count: number;
  /** Frame at which the recording begins. */
  start: number;
  trackId: Id | null;
  microphones: Microphone[];
  /** A sentence for the user. */
  problem: string | null;
}

export interface RecorderDeps {
  store: EditorStore;
  media: Pick<MediaService, 'addRecording' | 'keepRecording' | 'file' | 'problem'>;
  player: Pick<Player, 'play' | 'pause' | 'position' | 'setRecording' | 'getState' | 'subscribe'>;
  /** Stores the project without the usual delay. False when that cannot be done. */
  saveNow(projectId: Id): Promise<boolean>;
  /** Tells the user something that must not go unnoticed. */
  tell(text: string, detail?: string): void;
}

const COUNT_IN = 3;
/** Milliseconds between looks at the position of playback. */
const LOOK_EVERY = 100;
/** The note is brought up to date this often, in looks. */
const NOTE_EVERY = 20;
/** Milliseconds to wait at the end for sound that is still on its way. */
const LAST_SOUND_TIMEOUT = 1500;
/** Milliseconds to wait for the project to be stored. */
const STORE_TIMEOUT = 5000;

/** What there is only during a recording. */
interface Session {
  options: RecordOptions;
  note: TakeNote;
  take: Take;
  alignment: Alignment;
  samples: number;
  /** Capture time in milliseconds of the end of the last sample. */
  until: number;
  /** Playback was going on, so there is a position to record against. */
  played: boolean;
  /** Timeline seconds at the last look. */
  position: number;
  looks: number;
  timer: ReturnType<typeof setInterval>;
}

const pad = (n: number) => String(n).padStart(2, '0');
const nameOf = (d: Date) =>
  `Voice-over ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}.${pad(d.getMinutes())}.${pad(d.getSeconds())}.wav`;
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const seconds = ({ settings: { fps } }: Project) => fps.den / fps.num;

/** Records the microphone while the project plays, and puts the result on the timeline as one step. */
export class Recorder {
  private state: RecorderState = { phase: 'off', count: 0, start: 0, trackId: null, microphones: [], problem: null };
  private readonly listeners = new Set<() => void>();
  private track: MediaStreamTrack | null = null;
  private source: Source | null = null;
  private opened: MicrophoneChoice | null = null;
  private session: Session | null = null;
  /** Goes up when whatever is being started should not go on. */
  private turn = 0;
  private peak = 0;
  private endPriority: (() => void) | null = null;

  constructor(private readonly deps: RecorderDeps) {}

  getState = (): RecorderState => this.state;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  /** From the count-in until the recording is on the timeline: nothing else may change the project or the playhead. */
  get busy(): boolean {
    return ['counting', 'recording', 'saving'].includes(this.state.phase);
  }

  /** The highest peak, 0..1, since it was last asked for. */
  level(): number {
    const { peak } = this;
    this.peak = 0;
    return peak;
  }

  /** Seconds of the project recorded so far. */
  elapsed(): number {
    const { session } = this;
    if (!session?.played) return 0;
    return Math.max(0, session.position - this.state.start * seconds(this.deps.store.getState().project));
  }

  /** Turns the microphone on, to see its level. The browser asks for permission here. */
  async listen(choice: MicrophoneChoice): Promise<boolean> {
    if (this.busy) return false;
    const same = this.opened && this.opened.deviceId === choice.deviceId && this.opened.processing === choice.processing;
    if (same && this.state.phase === 'listening') return true;
    this.close();
    const { turn } = this;
    this.set({ phase: 'opening', problem: null });
    let track: MediaStreamTrack | null = null;
    let source: Source | null = null;
    let gone = false;
    try {
      track = await openMicrophone(choice);
      source = await openSource(track, (block) => this.hear(block), () => {
        gone = true;
        if (source && source === this.source) this.lost();
      });
      if (gone) throw new DOMException('The microphone was disconnected.', 'NotReadableError');
      if (turn !== this.turn) {
        source.stop();
        track.stop();
        return false;
      }
      Object.assign(this, { track, source, opened: { deviceId: choice.deviceId, processing: choice.processing } });
      this.peak = 0;
      this.set({ phase: 'listening', microphones: await listMicrophones() });
      return turn === this.turn;
    } catch (error) {
      track?.stop();
      if (turn === this.turn) this.set({ phase: 'off', problem: microphoneProblem(error) });
      return false;
    }
  }

  /** Names of the microphones, if the browser tells them by now. */
  async refreshMicrophones(): Promise<void> {
    this.set({ microphones: await listMicrophones() });
  }

  /** Turns the microphone off. Not during a recording. */
  close(): void {
    if (this.busy) return;
    this.release();
    this.set({ phase: 'off', problem: null });
  }

  /** Call from a click or key press: the browser may need that for sound. */
  async record(options: RecordOptions): Promise<void> {
    if (this.busy || this.state.phase === 'opening') return;
    this.deps.player.pause();
    if (!(await this.listen(options)) || !this.source) return;
    const { turn, source } = this;
    const { project, playhead: start } = this.deps.store.getState();
    const { trackId } = options;
    this.set({ phase: 'counting', count: options.countIn ? COUNT_IN : 0, start, trackId, problem: null });
    const until = performance.now() + this.state.count * 1000;
    const note: TakeNote = { name: nameOf(new Date()), projectId: project.id, projectName: project.name, trackId, start, offset: null };
    const take = await openTake(source.sampleRate, note, (full, message) => this.cutShort(full
      ? 'There is no more room to store the recording, so it was stopped.'
      : 'The recording could not be stored any further, so it was stopped.', message));
    if (!take.stored) this.deps.tell('This browser does not let the editor store files, so a crash would lose the recording. Save it when you are done.');
    // The count goes down to one; the last second belongs to the recording already, for those who begin early.
    while (turn === this.turn && this.state.count > 1) {
      await wait(Math.max(0, until - (this.state.count - 1) * 1000 - performance.now()));
      if (turn === this.turn) this.set({ count: this.state.count - 1 });
    }
    if (turn !== this.turn) return void take.discard();
    const session: Session = {
      options, note, take, alignment: new Alignment(), samples: 0, until: performance.now(), played: false, position: 0, looks: 0,
      timer: setInterval(() => this.look(), LOOK_EVERY),
    };
    this.session = session;
    await wait(Math.max(0, until - performance.now()));
    if (this.session !== session || turn !== this.turn) return;
    this.deps.player.setRecording({ silent: options.mute });
    await this.deps.player.play(1);
    this.look();
  }

  /** Ends the recording and puts it on the timeline. During the count-in: goes back to where it was. */
  async stop(): Promise<void> {
    if (this.state.phase === 'counting') return this.cancel();
    const { session } = this;
    if (this.state.phase !== 'recording' || !session) return;
    session.position = this.deps.player.position()?.heard ?? session.position;
    const stopped = performance.now();
    this.set({ phase: 'saving' });
    clearInterval(session.timer);
    this.deps.player.pause();
    this.deps.player.setRecording(null);
    // What was said until now may still be on its way from the microphone.
    while (this.source && session.until < stopped && performance.now() < stopped + LAST_SOUND_TIMEOUT) await wait(20);
    this.session = null;
    await this.save(session);
    this.set({ phase: this.source ? 'listening' : 'off' });
  }

  /** Puts back what a page left behind when it was closed. True when it is in the project. */
  async recover(found: InterruptedTake): Promise<boolean> {
    const { project } = this.deps.store.getState();
    const { note } = found;
    try {
      // The page may have died, or the disk may have been full, when the project had the recording already.
      // Without a note the name is not known, but the moment at which the file was completed is as good.
      const same = Object.values(project.assets).find((a) => a.recorded && a.size === found.file.size
        && (note ? a.name === found.file.name : a.lastModified === found.file.lastModified));
      if (same) {
        if (await this.deps.media.file(same.id) === null) await this.deps.media.keepRecording(same, found.file);
        if (this.deps.media.problem(same.id) === null) await found.discard();
        return true;
      }
      const placement = note && note.offset !== null && note.projectId === project.id
        ? placeRecording({ start: note.start, frame: seconds(project), offset: note.offset, end: Infinity, length: found.seconds })
        : null;
      const asset = await this.deps.media.addRecording(found.file, null, (a) => this.add('Recover voice-over', a, note?.trackId ?? null, placement));
      if (this.deps.media.problem(asset.id) === null) await found.discard();
      return true;
    } catch (error) {
      this.deps.tell('The recording could not be read. It is still stored in this browser.', messageOf(error));
      return false;
    }
  }

  private cancel(): void {
    const { session } = this;
    this.turn++;
    this.session = null;
    if (session) clearInterval(session.timer);
    void session?.take.discard();
    this.deps.player.pause();
    this.deps.player.setRecording(null);
    this.set({ phase: this.source ? 'listening' : 'off', count: 0 });
  }

  private hear({ samples, time }: Block): void {
    for (const v of samples) this.peak = Math.max(this.peak, Math.abs(v));
    const { session, source } = this;
    if (!session || !source) return;
    session.alignment.heard(session.samples / source.sampleRate, time);
    session.samples += samples.length;
    session.until = time + (samples.length / source.sampleRate) * 1000;
    // The array is gone after this.
    session.take.add(samples);
    if (session.samples > MAX_SAMPLES - source.sampleRate) this.cutShort('A single recording cannot be longer than this, so it was stopped.');
  }

  /** Compares the microphone with playback. */
  private look(): void {
    const { session } = this;
    if (!session) return;
    const position = this.deps.player.position();
    if (position === null) {
      // Something else has stopped it, such as another project.
      if (session.played && !this.deps.player.getState().playing) void this.stop();
      return;
    }
    session.alignment.played(position, performance.now());
    session.position = position.heard;
    if (!session.played) {
      session.played = true;
      this.set({ phase: 'recording', count: 0 });
    }
    if (++session.looks % NOTE_EVERY !== 0) return;
    const fit = session.alignment.fit();
    if (fit) session.take.note({ ...session.note, offset: fit.offset + session.options.offset / 1000 });
  }

  /** The microphone has gone. */
  private lost(): void {
    const problem = 'The microphone was disconnected.';
    this.release();
    if (this.busy) this.cutShort(problem);
    else this.set({ phase: 'off' });
    this.set({ problem });
  }

  /** Stops because it cannot go on, and says so. */
  private cutShort(why: string, detail?: string): void {
    const { phase } = this.state;
    if (phase === 'counting') {
      this.cancel();
      this.deps.tell(why, detail);
    } else if (phase === 'recording') {
      this.deps.tell(`${why} Everything until then was kept.`, detail);
      void this.stop();
    }
  }

  private async save({ options, note, take, alignment, samples, position }: Session): Promise<void> {
    const { project } = this.deps.store.getState();
    const frame = seconds(project);
    const fit = alignment.fit() ?? { offset: note.start * frame, drift: 0 };
    take.note({ ...note, offset: fit.offset + options.offset / 1000 });
    let finished: FinishedTake;
    try {
      finished = await take.finish(fit.drift);
    } catch (error) {
      take.release();
      this.deps.tell('The recording could not be completed. The editor offers it again when you reload the page.', messageOf(error));
      return;
    }
    // Uncorrected, it is best to be right in the middle.
    const middle = finished.corrected ? 0 : (fit.drift * finished.seconds) / 2;
    const offset = fit.offset + middle + options.offset / 1000;
    const placement = placeRecording({ start: note.start, frame, offset, end: position, length: finished.seconds });
    if (samples === 0 || !placement) {
      void take.discard();
      this.deps.tell('Nothing was recorded.');
      return;
    }
    try {
      const asset = await this.deps.media.addRecording(finished.file, finished.handle, (a) => this.add('Record voice-over', a, note.trackId, placement));
      const problem = this.deps.media.problem(asset.id);
      if (problem === null) await take.discard();
      else {
        // The asset still uses the file from here.
        take.release();
        this.deps.tell(problem);
      }
    } catch (error) {
      take.release();
      this.deps.tell('The recording could not be added. The editor offers it again when you reload the page.', messageOf(error));
    }
  }

  /** Resolves to whether the project has been stored with it. */
  private async add(label: string, asset: Asset, trackId: Id | null, placement: Placement | null): Promise<boolean> {
    let clipIds: Id[] = [];
    this.deps.store.edit(label, (p) => {
      const project = ops.addAssets(p, [asset]);
      if (!placement) return project;
      const { start, sourceIn, sourceOut } = placement;
      const where = { assetId: asset.id, start, sourceIn, sourceOut, mode: 'overwrite', streams: 'audio' } as const;
      let placed = ops.placeAsset(project, { ...where, trackId });
      // The track has gone or was locked.
      if (placed.clipIds.length === 0) placed = ops.placeAsset(project, { ...where, trackId: null });
      ({ clipIds } = placed);
      return placed.project;
    });
    if (clipIds.length) this.deps.store.set({ selection: clipIds });
    return Promise.race([this.deps.saveNow(this.deps.store.getState().project.id), wait(STORE_TIMEOUT).then(() => false)]);
  }

  private release(): void {
    if (!this.busy) this.turn++;
    this.source?.stop();
    this.track?.stop();
    this.source = null;
    this.track = null;
    this.opened = null;
  }

  private set(patch: Partial<RecorderState>): void {
    this.state = { ...this.state, ...patch };
    if (this.busy) {
      this.endPriority ??= claimPriority();
    } else {
      this.endPriority?.();
      this.endPriority = null;
    }
    for (const fn of [...this.listeners]) fn();
  }
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
