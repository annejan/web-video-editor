import { useLayoutEffect, useRef } from 'react';
import { Icon } from '../icons';
import { IconButton } from './Button';
import { dismissToast, useUi } from './ui-state';

export function Toasts() {
  const toasts = useUi((s) => s.toasts);
  const ref = useRef<HTMLDivElement>(null);
  // A popover opened last lies on top, also above a dialog that is open.
  useLayoutEffect(() => {
    const region = ref.current;
    if (!region) return;
    if (region.matches(':popover-open')) region.hidePopover();
    if (toasts.length) region.showPopover();
  }, [toasts]);

  return (
    <div ref={ref} popover="manual" className="toasts" role="region" aria-label="Messages" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast toast-${t.kind}`} role={t.kind === 'error' ? 'alert' : undefined}>
          {t.kind === 'error' && <Icon name="warning" />}
          <div className="toast-text">
            <p>{t.text}</p>
            {t.detail && <p className="toast-detail">{t.detail}</p>}
            {t.action && (
              <button type="button" className="button" onClick={() => { t.action?.run(); dismissToast(t.id); }}>
                {t.action.label}
              </button>
            )}
          </div>
          <IconButton icon="close" label="Dismiss message" onClick={() => dismissToast(t.id)} />
        </div>
      ))}
    </div>
  );
}
