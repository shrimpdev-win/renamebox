import { Icon } from './Icon';
import { cx } from './utils';

export interface SelectOption {
  value: string;
  label: string;
}

export interface SelectProps {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  disabled?: boolean;
  id?: string;
  'aria-label'?: string;
  className?: string;
}

export function Select({ value, options, onChange, disabled, id, 'aria-label': ariaLabel, className }: SelectProps) {
  return (
    <span className={cx('br-select', disabled && 'br-select--disabled', className)}>
      <select id={id} value={value} disabled={disabled} aria-label={ariaLabel} onChange={(event) => onChange(event.target.value)}>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <Icon name="chevronDown" size={10} />
    </span>
  );
}
