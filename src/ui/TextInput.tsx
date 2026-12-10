import type { KeyboardEventHandler, ReactNode, Ref } from 'react';
import { Icon, type IconName } from './Icon';
import { cx } from './utils';

export interface TextInputProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  invalid?: boolean;
  leadingIcon?: IconName;
  trailing?: ReactNode;
  id?: string;
  'aria-label'?: string;
  className?: string;
  inputRef?: Ref<HTMLInputElement>;
  type?: string;
  min?: number;
  max?: number;
  onKeyDown?: KeyboardEventHandler<HTMLInputElement>;
}

export function TextInput({
  value,
  onChange,
  invalid,
  leadingIcon,
  trailing,
  className,
  inputRef,
  type = 'text',
  disabled,
  ...rest
}: TextInputProps) {
  return (
    <span className={cx('br-input', invalid && 'br-input--invalid', disabled && 'br-input--disabled', className)}>
      {leadingIcon && <Icon name={leadingIcon} size={13} />}
      <input
        {...rest}
        ref={inputRef}
        type={type}
        value={value}
        disabled={disabled}
        aria-invalid={invalid || undefined}
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => onChange(event.target.value)}
      />
      {trailing}
    </span>
  );
}
