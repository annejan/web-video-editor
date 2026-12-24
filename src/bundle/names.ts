/** Names for files that every system can unpack: Linux, macOS and Windows. */

/** Bytes in UTF-8. Encrypted folders on Linux take no more than 143, and Windows adds the whole path up. */
const MOST = 140;
/** Longer than any real one; what comes after the last point is then part of the name. */
const LONGEST_EXTENSION = 12;

/** Separators, what Windows refuses, control characters, and signs that show a name in another order than it has. */
const UNSAFE = /[\\/:*?"<>|\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]+/gu;
/** Names of devices, which Windows takes for the device whatever extension they have. */
const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)\s*(\.|$)/i;

const encoder = new TextEncoder();

/** Shortens at a whole character. */
function shortened(text: string, bytes: number): string {
  let result = '';
  let used = 0;
  for (const { segment } of new Intl.Segmenter().segment(text)) {
    used += encoder.encode(segment).length;
    if (used > bytes) break;
    result += segment;
  }
  return result;
}

function divided(name: string): [stem: string, extension: string] {
  const dot = name.lastIndexOf('.');
  return dot > 0 && name.length - dot <= LONGEST_EXTENSION ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
}

/** A name that every system takes, as close to the original as possible. `mark` comes before the extension. */
export function safeName(name: string, mark = ''): string {
  const clean = name.toWellFormed().replace(UNSAFE, '_').replace(/^[.\s]+|[.\s]+$/gu, '');
  const [stem, extension] = divided(clean || 'file');
  const room = MOST - encoder.encode(extension + mark).length;
  const result = `${shortened(stem, room).trimEnd() || 'file'}${mark}${extension}`;
  return RESERVED.test(result) ? `_${result}` : result;
}

/** The same for a list of files that go into one folder: "clip.mp4", "clip (2).mp4". */
export function safeNames(names: readonly string[]): string[] {
  // Windows and macOS see no difference between small and capital letters, nor between the ways to write an accent.
  const key = (name: string): string => name.normalize('NFC').toUpperCase().toLowerCase();
  const used = new Set<string>();
  const next = new Map<string, number>();
  return names.map((name) => {
    const plain = key(safeName(name));
    for (let n = next.get(plain) ?? 1; ; n++) {
      const candidate = safeName(name, n === 1 ? '' : ` (${n})`);
      if (used.has(key(candidate))) continue;
      used.add(key(candidate));
      next.set(plain, n + 1);
      return candidate;
    }
  });
}
