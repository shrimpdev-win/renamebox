import type { ButtonHTMLAttributes, KeyboardEvent, Ref } from 'react';
import { Icon, type IconName } from './Icon';
import { cx, ignoreHeldEnter } from './utils';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'primary' | 'default' | 'subtle' | 'danger';
  size?: 'sm' | 'md';
  icon?: IconName;
  /** Toggle state; sets aria-pressed. */
  active?: boolean;
  ref?: Ref<HTMLButtonElement>;
}

export function Button({
  variant = 'default',
  size = 'md',
  icon,
  active,
  className,
  children,
  type = 'button',
  onKeyDown,
  ...rest
}: ButtonProps) {
  const hasLabel = children !== undefined && children !== null && children !== false && children !== '';

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    ignoreHeldEnter(event);
    onKeyDown?.(event);
  }

  return (
    <button
      aria-pressed={active}
      {...rest}
      type={type}
      className={cx(
        'br-button',
        `br-button--${variant}`,
        size === 'sm' && 'br-button--sm',
        icon && !hasLabel && 'br-button--icon',
        active && 'br-button--active',
        className,
      )}
      onKeyDown={handleKeyDown}
    >
      {icon && <Icon name={icon} size={size === 'sm' ? 12 : 14} />}
      {hasLabel && <span className="br-button__label">{children}</span>}
    </button>
  );
}
