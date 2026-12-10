import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import type { PreviewRow } from '../lib/types';
import { cx, isTextEntry, useLatestRef } from './utils';

export interface VirtualTableProps {
  totalCount: number;
  /** Default 28. */
  rowHeight?: number;
  /** The loaded page; rows[0] is row `rowOffset` of the whole list. */
  rows: PreviewRow[];
  rowOffset: number;
  selectedIds: ReadonlySet<string>;
  focusedId: string | null;
  expandedId: string | null;
  /** Rows on screen plus overscan: [start, end). */
  onVisibleRangeChange?: (start: number, end: number) => void;
  /** Space. Check boxes inside the cells call it themselves. */
  onToggleSelect: (fileId: string, shiftKey: boolean) => void;
  onFocusRow: (fileId: string) => void;
  /** Enter. Never called by arrow keys. */
  onToggleExpand: (fileId: string) => void;
  /** Cells only (role="gridcell"); the row element is the table's. */
  renderRowCells: (row: PreviewRow, index: number) => ReactNode;
  renderExpanded?: (row: PreviewRow) => ReactNode;
  /** Header cells only (role="columnheader"). */
  header: ReactNode;
  emptyState?: ReactNode;
  ariaLabel: string;
  className?: string;
}

const OVERSCAN = 6;
const FALLBACK_HEIGHT = 600;

export function VirtualTable({
  totalCount,
  rowHeight = 28,
  rows,
  rowOffset,
  selectedIds,
  focusedId,
  expandedId,
  onVisibleRangeChange,
  onToggleSelect,
  onFocusRow,
  onToggleExpand,
  renderRowCells,
  renderExpanded,
  header,
  emptyState,
  ariaLabel,
  className,
}: VirtualTableProps) {
  const baseId = useId();
  const scrollerRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const [viewport, setViewport] = useState({ first: 0, count: Math.ceil(FALLBACK_HEIGHT / rowHeight) });
  const [panelHeight, setPanelHeight] = useState(0);
  /** A row the keyboard moved to whose page is not loaded yet. */
  const pendingIndex = useRef<number | null>(null);
  /** Remembered positions, for ids that scrolled out of the loaded page. */
  const focusedAt = useRef<{ id: string; index: number } | null>(null);
  const expandedAt = useRef<{ id: string; index: number } | null>(null);

  const rowAt = (index: number): PreviewRow | undefined => rows[index - rowOffset];
  const indexOf = (id: string | null, memory: typeof focusedAt): number => {
    if (id === null) {
      memory.current = null;
      return -1;
    }
    const local = rows.findIndex((row) => row.fileId === id);
    if (local >= 0) memory.current = { id, index: rowOffset + local };
    return memory.current?.id === id && memory.current.index < totalCount ? memory.current.index : -1;
  };
  const focusedIndex = indexOf(focusedId, focusedAt);
  const expandedIndex = renderExpanded ? indexOf(expandedId, expandedAt) : -1;
  const extra = expandedIndex >= 0 ? panelHeight : 0;
  const rowTop = (index: number) => index * rowHeight + (expandedIndex >= 0 && index > expandedIndex ? extra : 0);

  const layout = useLatestRef({ rowHeight, extra, expandedIndex, totalCount });

  const measure = useCallback(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const l = layout.current;
    const height = Math.max(l.rowHeight, (scroller.clientHeight || FALLBACK_HEIGHT) - (headerRef.current?.offsetHeight ?? 0));
    let top = scroller.scrollTop;
    const panelTop = (l.expandedIndex + 1) * l.rowHeight;
    if (l.expandedIndex >= 0 && top > panelTop) top = Math.max(panelTop, top - l.extra);
    const count = Math.ceil(height / l.rowHeight) + 1;
    const first = Math.min(Math.floor(top / l.rowHeight), Math.max(0, l.totalCount - count + 1));
    // Scrolling inside one row changes nothing that is rendered.
    setViewport((old) => (old.first === first && old.count === count ? old : { first, count }));
  }, [layout]);

  useLayoutEffect(measure, [measure, rowHeight, extra, expandedIndex, totalCount]);

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    scroller.addEventListener('scroll', measure, { passive: true });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(scroller);
    return () => {
      scroller.removeEventListener('scroll', measure);
      observer?.disconnect();
    };
  }, [measure]);

  // The detail panel is the only row content with its own height.
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel) return;
    const read = () => setPanelHeight(panel.offsetHeight);
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(read);
    observer.observe(panel);
    return () => observer.disconnect();
  }, [expandedId, expandedIndex >= 0, viewport]);

  const start = Math.max(0, Math.min(viewport.first, totalCount) - OVERSCAN);
  const end = Math.min(totalCount, viewport.first + viewport.count + OVERSCAN);

  // A focused check box that scrolled away takes the focus with it: keep it in the table.
  const focusInside = useRef(false);
  useLayoutEffect(() => {
    if (focusInside.current && document.activeElement === document.body) scrollerRef.current?.focus({ preventScroll: true });
  }, [start, end, rows]);

  const onRange = useLatestRef(onVisibleRangeChange);
  useEffect(() => {
    onRange.current?.(start, end);
  }, [start, end, onRange]);

  const scrollToIndex = useCallback(
    (index: number) => {
      const scroller = scrollerRef.current;
      if (!scroller) return;
      const l = layout.current;
      const height = (scroller.clientHeight || FALLBACK_HEIGHT) - (headerRef.current?.offsetHeight ?? 0);
      const top = index * l.rowHeight + (l.expandedIndex >= 0 && index > l.expandedIndex ? l.extra : 0);
      if (top < scroller.scrollTop) scroller.scrollTop = top;
      else if (top + l.rowHeight > scroller.scrollTop + height) scroller.scrollTop = top + l.rowHeight - height;
      else return;
      measure();
    },
    [layout, measure],
  );

  // The page with the row the keyboard asked for has arrived.
  useEffect(() => {
    const index = pendingIndex.current;
    if (index === null) return;
    if (index >= totalCount) {
      pendingIndex.current = null;
      return;
    }
    const row = rows[index - rowOffset];
    if (!row) return;
    pendingIndex.current = null;
    onFocusRow(row.fileId);
  }, [rows, rowOffset, totalCount, onFocusRow]);

  function moveTo(index: number) {
    if (totalCount === 0) return;
    const target = Math.min(totalCount - 1, Math.max(0, index));
    scrollToIndex(target);
    const row = rowAt(target);
    pendingIndex.current = row ? null : target;
    if (row) onFocusRow(row.fileId);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    if (event.ctrlKey || event.altKey || event.metaKey || isTextEntry(event.target)) return;
    const inControl = event.target !== event.currentTarget;
    const current = pendingIndex.current ?? focusedIndex;
    const page = Math.max(1, viewport.count - 2);
    const focusedRow = focusedIndex >= 0 && pendingIndex.current === null ? rowAt(focusedIndex) : undefined;
    switch (event.key) {
      case 'ArrowDown':
        moveTo(current < 0 ? viewport.first : current + 1);
        break;
      case 'ArrowUp':
        moveTo(current < 0 ? viewport.first : current - 1);
        break;
      case 'PageDown':
        moveTo((current < 0 ? viewport.first : current) + page);
        break;
      case 'PageUp':
        moveTo((current < 0 ? viewport.first : current) - page);
        break;
      case 'Home':
        moveTo(0);
        break;
      case 'End':
        moveTo(totalCount - 1);
        break;
      case ' ':
        if (inControl) return;
        if (focusedRow && !event.repeat) onToggleSelect(focusedRow.fileId, event.shiftKey);
        break;
      case 'Enter':
        if (inControl) return;
        if (focusedRow && !event.repeat) onToggleExpand(focusedRow.fileId);
        break;
      default:
        return;
    }
    event.preventDefault();
    // A check box in a row passes the arrows on; its row may be about to unmount.
    if (inControl) scrollerRef.current?.focus({ preventScroll: true });
  }

  function handleRowClick(event: MouseEvent, row: PreviewRow) {
    pendingIndex.current = null;
    if (row.fileId !== focusedId) onFocusRow(row.fileId);
    const onControl = event.target instanceof Element && event.target.closest('button, input, select, a, label, [tabindex]');
    if (!onControl || onControl === scrollerRef.current) scrollerRef.current?.focus({ preventScroll: true });
  }

  const domId = (index: number) => `${baseId}row${index}`;

  const rendered: ReactNode[] = [];
  for (let index = start; index < end; index++) {
    const row = rowAt(index);
    const style = { transform: `translateY(${rowTop(index)}px)`, height: rowHeight };
    if (!row) {
      rendered.push(
        <div key={`loading${index}`} role="row" aria-rowindex={index + 2} aria-busy="true" className="br-row br-row--loading" style={style}>
          <span role="gridcell" className="br-row__skeleton" />
        </div>,
      );
      continue;
    }
    const focused = row.fileId === focusedId;
    const expanded = row.fileId === expandedId && renderExpanded !== undefined;
    rendered.push(
      <div
        key={row.fileId}
        id={domId(index)}
        role="row"
        aria-rowindex={index + 2}
        aria-selected={selectedIds.has(row.fileId)}
        aria-expanded={renderExpanded ? expanded : undefined}
        data-file-id={row.fileId}
        data-status={row.status}
        data-focused={focused || undefined}
        className={cx('br-row', focused && 'br-row--focused', !selectedIds.has(row.fileId) && 'br-row--unchecked')}
        style={style}
        onClick={(event) => handleRowClick(event, row)}
      >
        {renderRowCells(row, index)}
      </div>,
    );
    if (expanded) {
      rendered.push(
        <div
          key={`${row.fileId}:detail`}
          ref={panelRef}
          role="row"
          aria-rowindex={index + 2}
          className="br-row-detail"
          style={{ transform: `translateY(${rowTop(index) + rowHeight}px)` }}
        >
          <div role="gridcell" className="br-row-detail__cell">
            {renderExpanded(row)}
          </div>
        </div>,
      );
    }
  }

  const focusedMounted = focusedIndex >= start && focusedIndex < end && rowAt(focusedIndex) !== undefined;

  return (
    <div
      ref={scrollerRef}
      role="grid"
      aria-label={ariaLabel}
      aria-rowcount={totalCount + 1}
      aria-multiselectable="true"
      aria-activedescendant={focusedMounted ? domId(focusedIndex) : undefined}
      tabIndex={0}
      className={cx('br-table', className)}
      onKeyDown={handleKeyDown}
      onFocus={() => {
        focusInside.current = true;
      }}
      onBlur={() => {
        focusInside.current = false;
      }}
    >
      <div ref={headerRef} role="row" aria-rowindex={1} className="br-table__header">
        {header}
      </div>
      {totalCount === 0 ? (
        emptyState && <div className="br-table__empty">{emptyState}</div>
      ) : (
        <div role="rowgroup" className="br-table__body" style={{ height: totalCount * rowHeight + extra }}>
          {rendered}
        </div>
      )}
    </div>
  );
}
