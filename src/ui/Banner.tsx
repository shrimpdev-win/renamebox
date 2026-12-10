import { Button } from './Button';
import { Icon, type IconName } from './Icon';
import { cx } from './utils';

export interface BannerProps {
  tone: 'success' | 'info' | 'warn' | 'error';
  message: string;
  detail?: string;
  actionLabel?: string;
  onAction?: () => void;
  secondaryActionLabel?: string;
  onSecondaryAction?: () => void;
  onDismiss?: () => void;
  dismissLabel?: string;
  actionTestId?: string;
}

const ICONS: Record<BannerProps['tone'], IconName> = { success: 'check', info: 'sparkles', warn: 'warn', error: 'error' };

/**
 * Result message above the run button. It never takes focus by itself; the app
 * may focus it (tabIndex -1), and Enter there does nothing.
 */
export function Banner({
  tone,
  message,
  detail,
  actionLabel,
  onAction,
  secondaryActionLabel,
  onSecondaryAction,
  onDismiss,
  dismissLabel,
  actionTestId,
}: BannerProps) {
  return (
    <div className={cx('br-banner', `br-banner--${tone}`)} role={tone === 'error' ? 'alert' : 'status'} tabIndex={-1}>
      <Icon name={ICONS[tone]} size={16} className="br-banner__icon" />
      <div className="br-banner__text">
        <span className="br-banner__message">{message}</span>
        {detail && <span className="br-banner__detail">{detail}</span>}
      </div>
      <div className="br-banner__actions">
        {actionLabel && onAction && (
          <Button variant="primary" onClick={onAction} data-testid={actionTestId}>
            {actionLabel}
          </Button>
        )}
        {secondaryActionLabel && onSecondaryAction && <Button onClick={onSecondaryAction}>{secondaryActionLabel}</Button>}
        {onDismiss && (
          <Button variant="subtle" icon="close" aria-label={dismissLabel} title={dismissLabel} onClick={onDismiss} />
        )}
      </div>
    </div>
  );
}
