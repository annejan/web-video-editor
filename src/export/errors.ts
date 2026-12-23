import type { ExportOptions } from '../core/contracts';

/** An error whose message is meant for the user as it is. */
export class ExportError extends Error {
  override name = 'ExportError';
}

export class ContextLostError extends ExportError {
  constructor() {
    super('The graphics card stopped working during the export. Try again.');
  }
}

export const VIDEO_CODEC_NAMES: Record<NonNullable<ExportOptions['video']>['codec'], string> = {
  avc: 'H.264', hevc: 'H.265', vp9: 'VP9', av1: 'AV1', vp8: 'VP8',
};

export const AUDIO_CODEC_NAMES: Record<NonNullable<ExportOptions['audio']>['codec'], string> = {
  aac: 'AAC', opus: 'Opus', mp3: 'MP3', 'pcm-s16': '16-bit PCM',
};

export const abortError = () => new DOMException('The export was cancelled.', 'AbortError');

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Turns whatever went wrong into a sentence the user can act on. */
export function toExportError(error: unknown, options: ExportOptions, writesToChosenFile: boolean): Error {
  if (error instanceof ExportError) return error;
  if (error instanceof DOMException && error.name === 'AbortError') return error;
  const name = error instanceof Error ? error.name : '';
  const detail = messageOf(error);
  const wrap = (message: string) => new ExportError(message, { cause: error });

  if (name === 'QuotaExceededError') {
    return wrap(writesToChosenFile
      ? 'The disk is full. Free some space or save the video on another disk.'
      : 'The browser has no storage space left for the video. Free some disk space, choose a smaller size or a lower bitrate.');
  }
  if (name === 'NotAllowedError' || name === 'NoModificationAllowedError' || name === 'NotFoundError') {
    return wrap(`The file could not be written. It may be open in another program, or the folder is read-only. (${detail})`);
  }
  if (name === 'RangeError' && /array ?buffer|allocation/i.test(detail)) {
    return wrap('There is not enough memory for the video. Choose a file to save to, a smaller size or a lower bitrate.');
  }
  if (name === 'EncodingError' || name === 'OperationError' || name === 'NotSupportedError' || /encod/i.test(detail)) {
    const parts: string[] = [];
    if (options.video) {
      const { codec, width, height } = options.video;
      parts.push(`${VIDEO_CODEC_NAMES[codec]} at ${width} × ${height}`);
    }
    if (options.audio) parts.push(AUDIO_CODEC_NAMES[options.audio.codec]);
    return wrap(`The browser's encoder failed (${parts.join(', ')}). Try another codec or a smaller size. (${detail})`);
  }
  return wrap(`The export failed: ${detail}`);
}
