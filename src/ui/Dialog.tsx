import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Button } from './Button';
import { dialogStack } from './dialogStack';
import { getTabbable, useLatestRef } from './utils';

export interface DialogProps {
  open: boolean;
  title: string;
  /** Close button and Esc. The dialog never closes itself: set `open` to false. */
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  /** Width in px. Default 480. */
  width?: number;
  closeLabel: string;
  ariaDescribedBy?: string;
}

/**
 * Modal below the title bar: focus stays inside, Esc closes, focus returns to
 * where it was. Initial focus: `data-autofocus`, else the first control of the
 * content, else of the footer.
 */
export function Dialog(props: DialogProps) {
  if (!props.open || typeof document === 'undefined') return null;
  return <DialogSurface {...props} />;
}

function DialogSurface({ title, onClose, children, footer, width = 480, closeLabel, ariaDescribedBy }: DialogProps) {
  const titleId = useId();
  const layerRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const footerRef = useRef<HTMLDivElement>(null);
  const lastFocused = useRef<HTMLElement | null>(null);
  const onCloseRef = useLatestRef(onClose);
  // Read while rendering the opening frame, before anything inside takes focus.
  const [opener] = useState(() => {
    const active = document.activeElement;
    return active instanceof HTMLElement && active !== document.body ? active : null;
  });

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const token = {};
    dialogStack.push(token);

    const initial = (): HTMLElement =>
      dialog.querySelector<HTMLElement>('[data-autofocus]') ??
      (contentRef.current && getTabbable(contentRef.current)[0]) ??
      (footerRef.current && getTabbable(footerRef.current)[0]) ??
      dialog;
    if (!dialog.contains(document.activeElement)) initial().focus();
    if (document.activeElement instanceof HTMLElement && dialog.contains(document.activeElement)) {
      lastFocused.current = document.activeElement;
    }

    function refocus() {
      const last = lastFocused.current;
      (last && dialog!.contains(last) && !last.matches(':disabled') ? last : initial()).focus();
      if (!dialog!.contains(document.activeElement)) dialog!.focus();
    }

    function onKeyDown(event: KeyboardEvent) {
      if (!dialogStack.isTop(token) || event.defaultPrevented) return;
      if (event.key === 'Escape') {
        if (event.isComposing) return;
        event.preventDefault();
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const active = document.activeElement;
      if (!dialog!.contains(active)) {
        event.preventDefault();
        refocus();
        return;
      }
      const tabbable = getTabbable(dialog!);
      const first = tabbable[0] ?? dialog!;
      const last = tabbable[tabbable.length - 1] ?? dialog!;
      if (event.shiftKey ? active === first || active === dialog : active === last) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    }

    function onFocusIn(event: FocusEvent) {
      const target = event.target;
      if (!dialogStack.isTop(token) || !(target instanceof HTMLElement)) return;
      if (dialog!.contains(target)) lastFocused.current = target;
      else if (!layerRef.current?.contains(target)) refocus();
    }

    // A press outside (title bar, caption buttons) must not take focus away.
    function onMouseDown(event: MouseEvent) {
      if (dialogStack.isTop(token) && event.target instanceof Node && !dialog!.contains(event.target)) event.preventDefault();
    }

    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('mousedown', onMouseDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('mousedown', onMouseDown, true);
      dialogStack.remove(token);
      const current = document.activeElement;
      // Focus already went somewhere on purpose (e.g. the next dialog): leave it there.
      if (current && current !== document.body && !dialog.contains(current)) return;
      if (opener?.isConnected && !opener.matches(':disabled')) opener.focus({ preventScroll: true });
    };
  }, [opener, onCloseRef]);

  return createPortal(
    <div ref={layerRef} className="br-dialog-layer">
      <div className="br-dialog-smoke" aria-hidden="true" />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={ariaDescribedBy}
        tabIndex={-1}
        className="br-dialog"
        style={{ width }}
      >
        <div className="br-dialog__header">
          <h2 id={titleId} className="br-dialog__title">
            {title}
          </h2>
          <Button variant="subtle" icon="close" aria-label={closeLabel} title={closeLabel} onClick={() => onClose()} />
        </div>
        <div ref={contentRef} className="br-dialog__body">
          {children}
        </div>
        {footer && (
          <div ref={footerRef} className="br-dialog__footer">
            {footer}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
