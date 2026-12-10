import { cx } from './utils';

export interface ToastProps {
  message: string | null;
  tone?: 'info' | 'success' | 'warn' | 'error';
}

/** The live region stays mounted so screen readers announce every message. */
export function Toast({ message, tone = 'info' }: ToastProps) {
  return (
    <div className="br-toast-region" role={tone === 'error' ? 'alert' : 'status'} aria-live={tone === 'error' ? 'assertive' : 'polite'}>
      {message && <div className={cx('br-toast', `br-toast--${tone}`)}>{message}</div>}
    </div>
  );
}
