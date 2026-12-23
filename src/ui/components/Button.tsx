import type { ButtonHTMLAttributes, Ref } from 'react';
import { Icon, type IconName } from '../icons';

interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'title' | 'type'> {
  icon: IconName;
  /** The name for screen readers. */
  label: string;
  /** Shown on hover; the label when left out. */
  tip?: string;
  pressed?: boolean;
  size?: number;
  ref?: Ref<HTMLButtonElement>;
}

export function IconButton({ icon, label, tip, pressed, size, className = '', ...rest }: IconButtonProps) {
  return (
    <button
      type="button" className={`icon-button ${className}`} aria-label={label} title={tip ?? label}
      aria-pressed={pressed} {...rest}
    >
      <Icon name={icon} {...(size ? { size } : {})} />
    </button>
  );
}
