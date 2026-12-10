import { useId } from 'react';
import { cx, ignoreHeldEnter } from './utils';

export interface ToggleSwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label?: string;
  disabled?: boolean;
  id?: string;
  'aria-label'?: string;
}

export function ToggleSwitch({ checked, onChange, label, disabled = false, id, 'aria-label': ariaLabel }: ToggleSwitchProps) {
  const autoId = useId();
  const switchId = id ?? autoId;
  return (
    <span className={cx('br-toggle', disabled && 'br-toggle--disabled')}>
      <button
        id={switchId}
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={ariaLabel}
        disabled={disabled}
        className="br-toggle__switch"
        onKeyDown={ignoreHeldEnter}
        onClick={() => onChange(!checked)}
      >
        <span className="br-toggle__track">
          <span className="br-toggle__knob" />
        </span>
      </button>
      {label && (
        <label htmlFor={switchId} className="br-toggle__label">
          {label}
        </label>
      )}
    </span>
  );
}
