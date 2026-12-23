import { useEffect, useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import { Icon } from '../icons';

export type MenuEntry =
  | { label: string; run: () => void; keys?: string; disabled?: boolean; checked?: boolean; danger?: boolean }
  | { heading: string }
  | 'separator';

interface MenuProps {
  label: string;
  entries: MenuEntry[];
  /** Window coordinates of the corner it hangs from. */
  at: { x: number; y: number };
  onClose: () => void;
  /** Left and right, for walking along a menu bar. */
  onSideways?: (direction: -1 | 1) => void;
}

/** A pop-up menu. Keeps itself inside the window and gives the focus back when it closes. */
export function Menu({ label, entries, at, onClose, onSideways }: MenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; });

  useLayoutEffect(() => {
    const menu = ref.current;
    if (!menu) return;
    const box = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(4, Math.min(at.x, window.innerWidth - box.width - 4))}px`;
    menu.style.top = `${Math.max(4, Math.min(at.y, window.innerHeight - box.height - 4))}px`;
  }, [at.x, at.y, entries.length]);

  useEffect(() => {
    const before = document.activeElement;
    ref.current?.querySelector<HTMLElement>('[role^=menuitem]:not(:disabled)')?.focus();
    const outside = (e: Event) => {
      if (!(e.target instanceof Element) || ref.current?.contains(e.target)) return;
      // The button it hangs from closes the menu itself, else its click would open it again.
      if (!e.target.closest('[aria-haspopup="menu"][aria-expanded="true"]')) close.current();
    };
    const leave = () => close.current();
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('blur', leave);
    window.addEventListener('resize', leave);
    return () => {
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('blur', leave);
      window.removeEventListener('resize', leave);
      if (before instanceof HTMLElement && before.isConnected && (document.activeElement === document.body || !document.activeElement)) {
        before.focus({ preventScroll: true });
      }
    };
  }, []);

  const onKeyDown = (e: KeyboardEvent) => {
    const items = [...(ref.current?.querySelectorAll<HTMLElement>('[role^=menuitem]:not(:disabled)') ?? [])];
    const now = items.indexOf(document.activeElement as HTMLElement);
    const go = (index: number) => items[(index + items.length) % items.length]?.focus();
    // Nothing typed in a menu reaches the editor's shortcuts.
    e.stopPropagation();
    if (e.key === 'ArrowDown') go(now + 1);
    else if (e.key === 'ArrowUp') go(now - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(-1);
    else if (e.key === 'Escape' || e.key === 'Tab') onClose();
    else if (e.key === 'ArrowLeft') onSideways?.(-1);
    else if (e.key === 'ArrowRight') onSideways?.(1);
    else if (/^\S$/.test(e.key) && !e.ctrlKey && !e.metaKey) {
      const ahead = [...items.slice(now + 1), ...items.slice(0, now + 1)];
      ahead.find((i) => i.textContent?.trim().toLowerCase().startsWith(e.key.toLowerCase()))?.focus();
    } else return;
    e.preventDefault();
  };

  return (
    <div ref={ref} className="menu" role="menu" aria-label={label} onKeyDown={onKeyDown} onContextMenu={(e) => e.preventDefault()}>
      {entries.map((entry, i) => {
        if (entry === 'separator') return <div key={i} className="menu-separator" role="separator" />;
        if ('heading' in entry) return <div key={i} className="menu-heading" role="presentation">{entry.heading}</div>;
        return (
          <button
            key={i} type="button" tabIndex={-1} disabled={entry.disabled} className={entry.danger ? 'danger' : undefined}
            role={entry.checked === undefined ? 'menuitem' : 'menuitemcheckbox'} aria-checked={entry.checked}
            onPointerEnter={(e) => e.currentTarget.focus()}
            onClick={() => { onClose(); entry.run(); }}
          >
            <span className="menu-check">{entry.checked && <Icon name="check" size={14} />}</span>
            <span className="menu-label">{entry.label}</span>
            {entry.keys && <kbd>{entry.keys}</kbd>}
          </button>
        );
      })}
    </div>
  );
}
