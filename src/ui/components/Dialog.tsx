import { useEffect, useId, useRef, type ReactNode } from 'react';
import { IconButton } from './Button';
import { leaveField } from './focus';

interface DialogProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** Buttons along the bottom. */
  footer?: ReactNode;
  className?: string;
  /** While work is going on that closing would lose. */
  locked?: boolean;
}

/** A modal <dialog>: the browser keeps the focus inside, closes it on Escape and gives the focus back. */
export function Dialog({ title, onClose, children, footer, className = '', locked = false }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = ref.current;
    const before = document.activeElement;
    dialog?.showModal();
    return () => {
      dialog?.close();
      if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true });
    };
  }, []);

  // Chrome closes a dialog on the second Escape even when the first one was refused. On the window, because the
  // focus may be on nothing when the button that started the work has gone.
  useEffect(() => {
    if (!locked) return;
    const refuse = (e: KeyboardEvent) => { if (e.key === 'Escape') e.preventDefault(); };
    window.addEventListener('keydown', refuse, true);
    return () => window.removeEventListener('keydown', refuse, true);
  }, [locked]);

  return (
    <dialog
      ref={ref} className={`dialog ${className}`} aria-labelledby={titleId}
      onCancel={(e) => {
        if (e.target !== e.currentTarget) return;
        e.preventDefault();
        if (!locked) onClose();
      }}
      // Closed by the browser itself, e.g. with the back gesture.
      onClose={(e) => {
        if (e.target !== e.currentTarget || !e.currentTarget.isConnected) return;
        if (locked) e.currentTarget.showModal();
        else onClose();
      }}
      onPointerDown={(e) => {
        if (locked || e.target !== e.currentTarget) return;
        leaveField();
        onClose();
      }}
    >
      <div className="dialog-box">
        <header className="dialog-head">
          <h2 id={titleId}>{title}</h2>
          <IconButton icon="close" label="Close" tip="Close (Esc)" onClick={onClose} disabled={locked} />
        </header>
        <div className="dialog-body">{children}</div>
        {footer && <footer className="dialog-foot">{footer}</footer>}
      </div>
    </dialog>
  );
}
