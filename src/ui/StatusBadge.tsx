import { useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon, type IconName } from './Icon';
import { cx } from './utils';

export interface StatusBadgeProps {
  tone: 'changed' | 'unchanged' | 'auto' | 'warn' | 'error' | 'held' | 'pending';
  label: string;
  /** Reason, shown on hover and on keyboard focus. */
  detail?: string;
}

const ICONS: Partial<Record<StatusBadgeProps['tone'], IconName>> = { auto: 'auto', warn: 'warn', error: 'error', held: 'warn' };

export function StatusBadge({ tone, label, detail }: StatusBadgeProps) {
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  const icon = ICONS[tone];
  const className = cx('br-badge', `br-badge--${tone}`);
  const content = (
    <>
      {icon && <Icon name={icon} size={11} />}
      <span className="br-badge__label">{label}</span>
    </>
  );
  if (!detail) return <span className={className}>{content}</span>;

  // `title` covers the mouse; the tooltip covers the keyboard, which never shows `title`.
  return (
    <span
      className={className}
      role="note"
      tabIndex={0}
      title={detail}
      aria-label={`${label}: ${detail}`}
      onFocus={(event) => setAnchor(event.currentTarget.getBoundingClientRect())}
      onBlur={() => setAnchor(null)}
      onPointerDown={() => setAnchor(null)}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && anchor) {
          event.stopPropagation();
          setAnchor(null);
        }
      }}
    >
      {content}
      {anchor &&
        createPortal(
          <span
            className="br-tooltip"
            aria-hidden="true"
            style={{ top: anchor.bottom + 4, right: Math.max(4, window.innerWidth - anchor.right) }}
          >
            {detail}
          </span>,
          document.body,
        )}
    </span>
  );
}
