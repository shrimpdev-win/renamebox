import { useLayoutEffect, useRef, type KeyboardEvent, type PointerEvent } from 'react';

export interface SplitterProps {
  orientation?: 'vertical';
  /** Distance since the last call, in px; positive moves the splitter right. */
  onResize: (deltaPx: number) => void;
  ariaLabel: string;
}

const STEP = 10;

/** Drag, or arrow keys (Shift: four times as far). */
export function Splitter({ orientation = 'vertical', onResize, ariaLabel }: SplitterProps) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointer: number; x: number } | null>(null);

  // A focusable separator must report a value: where it is across its container, in percent.
  useLayoutEffect(() => {
    const element = ref.current;
    const parent = element?.parentElement;
    if (!element || !parent) return;
    const box = parent.getBoundingClientRect();
    const value = box.width ? Math.round(((element.getBoundingClientRect().left - box.left) / box.width) * 100) : 0;
    element.setAttribute('aria-valuenow', String(Math.min(100, Math.max(0, value))));
  });

  function handlePointerDown(event: PointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    drag.current = { pointer: event.pointerId, x: event.clientX };
    event.currentTarget.setPointerCapture?.(event.pointerId);
    event.currentTarget.focus({ preventScroll: true });
  }

  function handlePointerMove(event: PointerEvent<HTMLDivElement>) {
    const state = drag.current;
    if (!state || state.pointer !== event.pointerId) return;
    const delta = event.clientX - state.x;
    if (delta === 0) return;
    state.x = event.clientX;
    onResize(delta);
  }

  function end(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.pointer === event.pointerId) drag.current = null;
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    event.stopPropagation();
    onResize((event.key === 'ArrowRight' ? STEP : -STEP) * (event.shiftKey ? 4 : 1));
  }

  return (
    <div
      ref={ref}
      className="br-splitter"
      role="separator"
      tabIndex={0}
      aria-orientation={orientation}
      aria-label={ariaLabel}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={0}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onKeyDown={handleKeyDown}
    />
  );
}
