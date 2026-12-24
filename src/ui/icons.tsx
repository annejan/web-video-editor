import type { JSX, ReactNode } from 'react';

const line = (children: ReactNode): JSX.Element => (
  <g fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">{children}</g>
);

/** Drawn on a 16 × 16 grid. */
const ICONS = {
  play: <path fill="currentColor" d="M4 2.6v10.8a.6.6 0 0 0 .92.5l8.3-5.4a.6.6 0 0 0 0-1L4.92 2.1A.6.6 0 0 0 4 2.6z" />,
  pause: <path fill="currentColor" d="M3.5 2.5h3v11h-3zM9.5 2.5h3v11h-3z" />,
  'step-back': <path fill="currentColor" d="M10.5 3v10L4.2 8zM11.4 3H13v10h-1.6z" />,
  'step-forward': <path fill="currentColor" d="M5.5 3v10l6.3-5zM3 3h1.6v10H3z" />,
  'previous-cut': <path fill="currentColor" d="M2.2 3h1.6v10H2.2zM9 3v10L4.2 8zM13.8 3v10L9 8z" />,
  'next-cut': <path fill="currentColor" d="M12.2 3h1.6v10h-1.6zM7 3v10l4.8-5zM2.2 3v10L7 8z" />,
  'mark-in': line(<path d="M10 2.5H6v11h4M9 8h4.5" />),
  'mark-out': line(<path d="M6 2.5h4v11H6M7 8H2.5" />),
  insert: line(<><path d="M2 10.5h3.5v3H2zM10.5 10.5H14v3h-3.5zM8 2v9M5.5 8.5 8 11l2.5-2.5" /></>),
  overwrite: line(<><path d="M2 10.5h12v3H2zM8 2v5.5M5.5 5 8 7.5 10.5 5" /></>),
  fullscreen: line(<path d="M2.5 6V2.5H6M10 2.5h3.5V6M13.5 10v3.5H10M6 13.5H2.5V10" />),
  volume: line(<><path d="M2 6v4h2.5L8 13V3L4.5 6zM10.5 5.7a3.2 3.2 0 0 1 0 4.6M12.4 3.8a6 6 0 0 1 0 8.4" /></>),
  muted: line(<><path d="M2 6v4h2.5L8 13V3L4.5 6zM11 6l3.5 4M14.5 6 11 10" /></>),
  import: line(<path d="M8 2v7.5M5 6.7l3 3 3-3M2.5 11v2.5h11V11" />),
  search: line(<><circle cx="7" cy="7" r="4.3" /><path d="m10.2 10.2 3.3 3.3" /></>),
  list: line(<path d="M2.5 4h1M6 4h7.5M2.5 8h1M6 8h7.5M2.5 12h1M6 12h7.5" />),
  grid: line(<path d="M2.5 2.5h4.5V7H2.5zM9 2.5h4.5V7H9zM2.5 9h4.5v4.5H2.5zM9 9h4.5v4.5H9z" />),
  filter: line(<path d="M2.5 4h11M4.5 8h7M6.5 12h3" />),
  bin: line(<path d="M3 4.5h10M6 4.5V2.8h4v1.7M4.2 4.5l.6 9h6.4l.6-9M6.8 7v4M9.2 7v4" />),
  film: line(<path d="M2 3h12v10H2zM5 3v10M11 3v10M2 6.3h3M2 9.7h3M11 6.3h3M11 9.7h3" />),
  sound: line(<path d="M2 7v2M4.4 4.5v7M6.8 6.5v3M9.2 2.5v11M11.6 5.5v5M14 7v2" />),
  microphone: line(<path d="M8 1.8a2.1 2.1 0 0 0-2.1 2.1v3.6a2.1 2.1 0 0 0 4.2 0V3.9A2.1 2.1 0 0 0 8 1.8zM3.6 7.3a4.4 4.4 0 0 0 8.8 0M8 11.7v2.5M5.6 14.2h4.8" />),
  record: <circle cx="8" cy="8" r="4.6" fill="currentColor" />,
  stop: <path fill="currentColor" d="M4 3.4h8a.6.6 0 0 1 .6.6v8a.6.6 0 0 1-.6.6H4a.6.6 0 0 1-.6-.6V4a.6.6 0 0 1 .6-.6z" />,
  image: line(<><path d="M2 3h12v10H2zM2.5 11.5l3.2-3.2 2.6 2.6 2.3-2.2 3 3" /><circle cx="10.7" cy="5.8" r=".9" /></>),
  title: line(<path d="M3 4.8V3h10v1.8M8 3v10M6 13h4" />),
  plus: line(<path d="M8 3v10M3 8h10" />),
  close: line(<path d="m4 4 8 8M12 4l-8 8" />),
  up: line(<path d="m4 10 4-4 4 4" />),
  down: line(<path d="m4 6 4 4 4-4" />),
  left: line(<path d="m10 4-4 4 4 4" />),
  right: line(<path d="m6 4 4 4-4 4" />),
  eye: line(<><path d="M1.5 8S4 3.8 8 3.8 14.5 8 14.5 8 12 12.2 8 12.2 1.5 8 1.5 8z" /><circle cx="8" cy="8" r="1.9" /></>),
  'eye-off': line(<path d="M3.2 5.6A11 11 0 0 0 1.5 8S4 12.2 8 12.2c1 0 1.9-.25 2.7-.64M6.2 4.1A6 6 0 0 1 8 3.8C12 3.8 14.5 8 14.5 8a11 11 0 0 1-1.7 2.1M2.5 2.5l11 11" />),
  reset: line(<path d="M3 3v3.5h3.5M3.3 6.3A5.3 5.3 0 1 1 2.8 9.5" />),
  undo: line(<path d="M5.5 3 2.5 6l3 3M2.5 6h6.5a4 4 0 0 1 0 8H6" />),
  redo: line(<path d="M10.5 3l3 3-3 3M13.5 6H7a4 4 0 0 0 0 8h3" />),
  backwards: <path fill="currentColor" d="M8 3v10L1.5 8zM14.5 3v10L8 8z" />,
  freeze: line(<path d="M8 1.8v12.4M2.6 4.9l10.8 6.2M13.4 4.9 2.6 11.1M6.3 3 8 4.5 9.7 3M6.3 13 8 11.5 9.7 13" />),
  keyframe: <path fill="none" stroke="currentColor" strokeWidth="1.4" d="M8 3.2 12.8 8 8 12.8 3.2 8z" />,
  'keyframe-on': <path fill="currentColor" d="M8 2.4 13.6 8 8 13.6 2.4 8z" />,
  warning: line(<path d="M8 2.2 14.5 13.5h-13zM8 6.5v3.3M8 11.7v.1" />),
  lock: line(<path d="M3.5 7.5h9v6h-9zM5.5 7.5V5a2.5 2.5 0 0 1 5 0v2.5" />),
  bold: <path fill="currentColor" d="M4 2.5h4.6a2.9 2.9 0 0 1 1.7 5.2 3.1 3.1 0 0 1-1.3 5.8H4zm2.1 1.8v2.6h2.2a1.3 1.3 0 0 0 0-2.6zm0 4.3v3.1h2.7a1.55 1.55 0 0 0 0-3.1z" />,
  italic: line(<path d="M6.5 3h5M4.5 13h5M9.2 3 6.8 13" />),
  'align-left': line(<path d="M2.5 3.5h11M2.5 6.5h7M2.5 9.5h11M2.5 12.5h7" />),
  'align-center': line(<path d="M2.5 3.5h11M4.5 6.5h7M2.5 9.5h11M4.5 12.5h7" />),
  'align-right': line(<path d="M2.5 3.5h11M6.5 6.5h7M2.5 9.5h11M6.5 12.5h7" />),
  scopes: line(<path d="M2 2.5v11h12M4.5 10.5l2-4 2.2 2.5L11 4l2.5 4.5" />),
  'scope-waveform': line(<path d="M2 11.5c1.5 0 1.5-7 3-7s1.5 5 3 5 1.5-6 3-6 1.5 4 3 4" />),
  'scope-parade': line(<path d="M2.5 13V6M4.5 13V9M7.5 13V3M9.5 13V7M12.5 13V8M14 13v-2" />),
  'scope-vectorscope': line(<><circle cx="8" cy="8" r="6" /><path d="M8 8 4.8 3.2M8 5.5v5M5.5 8h5" /></>),
  'scope-histogram': line(<path d="M2 13.5h12M2.5 13c2.5 0 2-7 4-7s1.5 3 3 3 1-5 2.2-5 .8 9 2.3 9" />),
  check: line(<path d="m3 8.5 3.2 3.2L13 4.8" />),
} satisfies Record<string, JSX.Element>;

export type IconName = keyof typeof ICONS;

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return <svg className="icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" focusable="false">{ICONS[name]}</svg>;
}

export function Logo({ size = 20 }: { size?: number }) {
  return (
    <svg className="icon" width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <rect width="32" height="32" rx="8" fill="var(--accent)" />
      <path fill="#fff" d="M12 9.4v13.2a1 1 0 0 0 1.52.85l10.6-6.6a1 1 0 0 0 0-1.7l-10.6-6.6A1 1 0 0 0 12 9.4z" />
    </svg>
  );
}
