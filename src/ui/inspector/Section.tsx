import { type ReactNode, useEffect } from 'react';
import { useStored } from '../components/stored';
import { Icon } from '../icons';

interface SectionProps {
  id: string;
  title: string;
  children: ReactNode;
  action?: ReactNode;
  /** Something in it is needed now: unfolds it. */
  wanted?: boolean;
}

/** A part of the inspector that folds away. Remembers whether it was open. */
export function Section({ id, title, children, action, wanted = false }: SectionProps) {
  const [open, setOpen] = useStored<boolean>(`section.${id}`, true, (v) => typeof v === 'boolean');
  useEffect(() => { if (wanted) setOpen(true); }, [wanted, setOpen]);
  return (
    <section className="section">
      <header className="section-head">
        <h3>
          <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
            <Icon name={open ? 'down' : 'right'} size={12} /> {title}
          </button>
        </h3>
        {action}
      </header>
      {open && <div className="section-body">{children}</div>}
    </section>
  );
}
