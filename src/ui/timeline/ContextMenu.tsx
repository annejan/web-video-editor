import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent } from 'react';
import { Icon } from '../icons';
import { useValue, Value } from './value';

export type MenuEntry =
  | 'separator'
  | {
    label: string;
    /** Shown at the right, for the eye only. */
    keys?: string;
    disabled?: boolean;
    checked?: boolean;
    run?: () => void;
    items?: MenuEntry[];
  };

interface OpenMenu {
  x: number;
  y: number;
  entries: MenuEntry[];
  /** Gets the focus back. */
  before: Element | null;
}

const menu = new Value<OpenMenu | null>(null);

export function openMenu(x: number, y: number, entries: MenuEntry[]): void {
  menu.set({ x, y, entries, before: document.activeElement });
}

const closeMenu = () => menu.set(null);

/** The one context menu of the timeline. */
export function ContextMenu() {
  const open = useValue(menu, (m) => m);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const { before } = open;
    const outside = (e: Event) => {
      if (!(e.target instanceof Node && ref.current?.contains(e.target))) closeMenu();
    };
    addEventListener('pointerdown', outside, true);
    addEventListener('wheel', outside, { capture: true, passive: true });
    addEventListener('blur', closeMenu);
    addEventListener('resize', closeMenu);
    return () => {
      removeEventListener('pointerdown', outside, true);
      removeEventListener('wheel', outside, true);
      removeEventListener('blur', closeMenu);
      removeEventListener('resize', closeMenu);
      // Not when the chosen action has moved the focus to a field of its own.
      const lost = document.activeElement === document.body || document.activeElement === null;
      if (lost && before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true });
    };
  }, [open]);

  if (!open) return null;
  return (
    <div ref={ref} onContextMenu={(e) => e.preventDefault()}>
      <MenuList key={`${open.x},${open.y}`} entries={open.entries} x={open.x} y={open.y} onBack={closeMenu} />
    </div>
  );
}

interface ListProps {
  entries: MenuEntry[];
  x: number;
  y: number;
  /** Where a submenu goes when there is no room at the right: left of this. */
  flipX?: number;
  onBack: () => void;
}

function MenuList({ entries, x, y, flipX, onBack }: ListProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState({ x, y });
  const [sub, setSub] = useState<{ index: number; x: number; y: number; flipX: number } | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const { width, height } = el.getBoundingClientRect();
    const right = x + width > innerWidth - 4;
    setAt({
      x: Math.max(4, right ? (flipX ?? x) - width : x),
      y: Math.max(4, Math.min(y, innerHeight - height - 4)),
    });
    el.querySelector<HTMLElement>('[role^="menuitem"]:not([aria-disabled="true"])')?.focus({ preventScroll: true });
  }, [x, y, flipX]);

  const items = () => [...(ref.current?.querySelectorAll<HTMLElement>(':scope > [role^="menuitem"]') ?? [])];

  const openSub = (index: number, el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    setSub({ index, x: rect.right - 2, y: rect.top - 5, flipX: rect.left + 2 });
  };

  const choose = (index: number, el: HTMLElement) => {
    const entry = entries[index];
    if (!entry || entry === 'separator' || entry.disabled) return;
    if (entry.items) {
      openSub(index, el);
      return;
    }
    closeMenu();
    entry.run?.();
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const all = items();
    const now = all.findIndex((el) => el === document.activeElement);
    const go = (step: number) => all[(now + step + all.length) % all.length]?.focus();
    const current = all[now];
    if (e.key === 'ArrowDown') go(1);
    else if (e.key === 'ArrowUp') go(now < 0 ? 0 : -1);
    else if (e.key === 'Home') all[0]?.focus();
    else if (e.key === 'End') all.at(-1)?.focus();
    else if ((e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowRight') && current) {
      const index = Number(current.dataset['index']);
      const entry = entries[index];
      if (e.key !== 'ArrowRight' || (entry && entry !== 'separator' && entry.items)) choose(index, current);
    } else if (e.key === 'Escape' || e.key === 'ArrowLeft') {
      if (e.key === 'ArrowLeft' && flipX === undefined) return;
      onBack();
    } else if (e.key === 'Tab') closeMenu();
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <>
      <div ref={ref} className="tl-menu" role="menu" style={{ left: at.x, top: at.y }} onKeyDown={onKeyDown}>
        {entries.map((entry, i) => (entry === 'separator' ? <div key={i} className="tl-menu-line" role="separator" /> : (
          <div
            key={i} className="tl-menu-item" data-index={i} tabIndex={-1}
            role={entry.checked === undefined ? 'menuitem' : 'menuitemcheckbox'} aria-checked={entry.checked}
            aria-disabled={entry.disabled || undefined} aria-haspopup={entry.items ? 'menu' : undefined}
            aria-expanded={entry.items ? sub?.index === i : undefined}
            onPointerEnter={(e) => {
              e.currentTarget.focus({ preventScroll: true });
              if (entry.items && !entry.disabled) openSub(i, e.currentTarget);
              else setSub(null);
            }}
            onClick={(e) => choose(i, e.currentTarget)}
          >
            <span className="tl-menu-check">{entry.checked ? <Icon name="check" size={12} /> : null}</span>
            <span className="tl-menu-label">{entry.label}</span>
            {entry.items ? <Icon name="right" size={12} /> : <kbd aria-hidden="true">{entry.keys}</kbd>}
          </div>
        )))}
      </div>
      {sub && <SubMenu parent={entries} sub={sub} onBack={() => {
        items().find((el) => el.dataset['index'] === String(sub.index))?.focus();
        setSub(null);
      }} />}
    </>
  );
}

function SubMenu({ parent, sub, onBack }: { parent: MenuEntry[]; sub: { index: number; x: number; y: number; flipX: number }; onBack: () => void }) {
  const entry = parent[sub.index];
  if (!entry || entry === 'separator' || !entry.items) return null;
  return <MenuList key={sub.index} entries={entry.items} x={sub.x} y={sub.y} flipX={sub.flipX} onBack={onBack} />;
}
