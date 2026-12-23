import type { JSX, ReactNode } from 'react';

const line = (children: ReactNode): JSX.Element => (
  <g fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">{children}</g>
);

/** Icons only the timeline needs, on the same 16 × 16 grid as the shared ones. */
const ICONS = {
  select: <path fill="currentColor" d="M4 1.8v11.4l3-2.9 1.9 4.1 1.8-.8-1.9-4h4.1z" />,
  razor: line(<><circle cx="4" cy="4.2" r="1.9" /><circle cx="4" cy="11.8" r="1.9" /><path d="m5.6 5.3 7.9 6.2M5.6 10.7l7.9-6.2" /></>),
  spacer: line(<path d="M2.5 2.5v11M6 8h7.5M10.8 5.2 13.6 8l-2.8 2.8M6 5.5v5" />),
  slip: line(<path d="M2.5 3.5v9M13.5 3.5v9M5 8h6M6.5 6 4.7 8l1.8 2M9.5 6l1.8 2-1.8 2" />),
  magnet: line(<path d="M3.5 2.5v5.2a4.5 4.5 0 0 0 9 0V2.5H9.7v5.2a1.7 1.7 0 0 1-3.4 0V2.5zM3.5 5h2.8M9.7 5h2.8" />),
  marker: line(<path d="M4 14V2.5h8.5L10.2 5.7l2.3 3.2H4" />),
  split: line(<path d="M8 1.8v12.4M5.8 4.5H1.8v7h4M10.2 4.5h4v7h-4" />),
  fit: line(<path d="M2 3v10M14 3v10M4.5 8h7M6.2 6.2 4.4 8l1.8 1.8M9.8 6.2 11.6 8 9.8 9.8" />),
  minus: line(<path d="M3.5 8h9" />),
  unlock: line(<path d="M3.5 7.5h9v6h-9zM5.5 7.5V5a2.5 2.5 0 0 1 4.7-1.2" />),
  link: line(<path d="M6.5 9.5l3-3M7.2 4.7l1.5-1.5a2.9 2.9 0 0 1 4.1 4.1l-1.5 1.5M8.8 11.3l-1.5 1.5a2.9 2.9 0 0 1-4.1-4.1l1.5-1.5" />),
  solo: line(<path d="M2.8 10V8a5.2 5.2 0 0 1 10.4 0v2M2.8 9.3h2.4v4H2.8zM10.8 9.3h2.4v4h-2.4z" />),
  grip: <path fill="currentColor" d="M5 3h2v2H5zM9 3h2v2H9zM5 7h2v2H5zM9 7h2v2H9zM5 11h2v2H5zM9 11h2v2H9z" />,
} satisfies Record<string, JSX.Element>;

export function TimelineIcon({ name, size = 16 }: { name: keyof typeof ICONS; size?: number }) {
  return <svg className="icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden="true" focusable="false">{ICONS[name]}</svg>;
}
