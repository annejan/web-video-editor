import { useSyncExternalStore } from 'react';

/** Families that at least one of Windows, macOS, Linux and Android has. The browser takes the next in the list when one is missing. */
const COMMON = [
  'Arial', 'Arial Black', 'Avenir Next', 'Bahnschrift', 'Calibri', 'Cambria', 'Candara', 'Comic Sans MS', 'Consolas', 'Courier New',
  'DejaVu Sans', 'DejaVu Serif', 'Franklin Gothic Medium', 'Futura', 'Garamond', 'Georgia', 'Gill Sans', 'Helvetica', 'Helvetica Neue',
  'Impact', 'Liberation Sans', 'Liberation Serif', 'Lucida Console', 'Menlo', 'Noto Sans', 'Noto Serif', 'Optima', 'Palatino',
  'Roboto', 'Segoe UI', 'Tahoma', 'Times New Roman', 'Trebuchet MS', 'Ubuntu', 'Verdana',
];

export const GENERIC = [
  { value: 'system-ui, sans-serif', label: 'Standard' },
  { value: 'sans-serif', label: 'Sans serif' },
  { value: 'serif', label: 'Serif' },
  { value: 'monospace', label: 'Monospace' },
  { value: 'cursive', label: 'Handwriting' },
] as const;

interface FontWindow {
  queryLocalFonts?: () => Promise<{ family: string }[]>;
}

interface Fonts {
  families: string[];
  /** The whole list of this computer. */
  complete: boolean;
}

let fonts: Fonts | null = null;
const listeners = new Set<() => void>();

const set = (next: Fonts): void => {
  fonts = next;
  for (const fn of listeners) fn();
};

export const canAskFonts = (): boolean => 'queryLocalFonts' in window;

/** Reads the names of the installed fonts. The browser asks for permission, so call it from a click. */
export async function readLocalFonts(): Promise<boolean> {
  const found = await (window as FontWindow).queryLocalFonts?.();
  if (!found?.length) return false;
  const families = [...new Set(found.map((f) => f.family))].sort((a, b) => a.localeCompare(b));
  set({ families, complete: true });
  return true;
}

/** Which of the common families are installed: text in one that is missing is as wide as in the fallback. */
function installed(families: string[]): string[] {
  const g = document.createElement('canvas').getContext('2d');
  if (!g) return families;
  const sample = 'mmMMwwWWllii@#0123456789';
  const width = (font: string): number => {
    g.font = `72px ${font}`;
    return g.measureText(sample).width;
  };
  const fallbacks = ['monospace', 'serif', 'sans-serif'].map((name) => ({ name, width: width(name) }));
  return families.filter((family) => fallbacks.some((f) => width(`"${family}", ${f.name}`) !== f.width));
}

function current(): Fonts {
  if (!fonts) {
    fonts = { families: installed(COMMON), complete: false };
    // Permission given earlier: no need to ask again.
    navigator.permissions?.query({ name: 'local-fonts' as PermissionName })
      .then((p) => (p.state === 'granted' ? readLocalFonts() : false))
      .catch(() => false);
  }
  return fonts;
}

export const useFonts = (): Fonts => useSyncExternalStore((fn) => {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}, current);

/** `"Trebuchet MS", sans-serif`: the CSS value for a family. */
export const cssFamily = (family: string): string => `"${family.replace(/["\\]/g, '')}", sans-serif`;
