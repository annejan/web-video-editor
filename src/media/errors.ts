import { InputDisposedError } from 'mediabunny';

/** An error whose message can be shown to the user as it is. */
export class MediaError extends Error {
  override name = 'MediaError';
}

const isNamed = (error: unknown, names: readonly string[]): boolean =>
  error instanceof Error && names.includes(error.name);

/** The file was moved, deleted or changed on disk since it was opened. */
export const isUnreadable = (error: unknown): boolean => isNamed(error, ['NotReadableError', 'NotFoundError']);

export const isQuotaError = (error: unknown): boolean => isNamed(error, ['QuotaExceededError']);

export const isAbortError = (error: unknown): boolean => isNamed(error, ['AbortError']);

/** The input was closed under the reader because the asset was forgotten or its file replaced. */
export const isDisposed = (error: unknown): boolean => error instanceof InputDisposedError;

export const describeError = (error: unknown): string => {
  if (error instanceof MediaError) return error.message;
  if (isUnreadable(error)) return 'The file can no longer be read. It may have been moved, changed or deleted.';
  const text = error instanceof Error ? error.message : String(error);
  return text.length > 0 ? `The browser reported: ${text}` : 'Unknown error.';
};

export const formatBytes = (bytes: number): string => {
  const units = ['bytes', 'kB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit++;
  }
  return `${value.toFixed(unit > 1 && value < 100 ? 1 : 0)} ${units[unit]}`;
};

export const formatTime = (seconds: number): string => {
  const whole = Math.max(0, Math.floor(seconds));
  const pad = (n: number): string => String(n).padStart(2, '0');
  const hours = Math.floor(whole / 3600);
  const rest = `${pad(Math.floor(whole / 60) % 60)}:${pad(whole % 60)}`;
  return hours > 0 ? `${hours}:${rest}` : rest;
};
