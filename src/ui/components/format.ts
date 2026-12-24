const pad = (n: number): string => String(n).padStart(2, '0');

/** Source time for people: 0:07.3, 12:04, 1:02:03. */
export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  if (seconds < 60) return `0:${seconds < 9.95 ? '0' : ''}${seconds.toFixed(1)}`;
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor(total / 60) % 60;
  return h ? `${h}:${pad(m)}:${pad(total % 60)}` : `${m}:${pad(total % 60)}`;
}

const signed = (value: number, digits = 1): string => value.toFixed(digits).replace('-', '−');

/** −16.0 LUFS. */
export const formatLoudness = (lufs: number): string => (Number.isFinite(lufs) ? `${signed(lufs)} LUFS` : 'silence');

/** −1.0 dB, of a true peak. */
export const formatPeak = (decibels: number): string => (Number.isFinite(decibels) ? `${signed(decibels)} dB` : 'silence');

export function formatBytes(bytes: number): string {
  const units = ['B', 'kB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000;
    unit++;
  }
  return `${unit === 0 || value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}
