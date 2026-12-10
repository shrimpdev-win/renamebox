import type { ReactNode } from 'react';
import type { DiffSegment } from '../lib/types';
import { cx } from './utils';

export interface DiffTextProps {
  mode: 'before' | 'after';
  before: string;
  after: string | null;
  diff: DiffSegment[];
  invalidRanges?: Array<{ start: number; end: number }>;
  className?: string;
}

interface Range {
  start: number;
  end: number;
}

/** Clamped to the text, never inside a surrogate pair, sorted and merged. */
function normalize(ranges: Range[], text: string): Range[] {
  const splitsPair = (at: number) => /^[\uD800-\uDBFF][\uDC00-\uDFFF]$/.test(text.slice(at - 1, at + 1));
  const merged: Range[] = [];
  const sorted = ranges
    .map(({ start, end }) => ({ start: Math.max(0, start), end: Math.min(text.length, end) }))
    .filter((range) => range.start < range.end)
    .map(({ start, end }) => ({ start: splitsPair(start) ? start - 1 : start, end: splitsPair(end) ? end + 1 : end }))
    .sort((a, b) => a.start - b.start);
  for (const range of sorted) {
    const last = merged[merged.length - 1];
    if (last && range.start <= last.end) last.end = Math.max(last.end, range.end);
    else merged.push(range);
  }
  return merged;
}

/** Moves ranges of the new name onto the letters the old name shares with it. */
function toBefore(ranges: Range[], diff: DiffSegment[], before: string, after: string): Range[] {
  const result: Range[] = [];
  let beforeAt = 0;
  let afterAt = 0;
  const end: DiffSegment = { beforeStart: before.length, beforeEnd: before.length, afterStart: after.length, afterEnd: after.length };
  for (const segment of [...diff].sort((a, b) => a.afterStart - b.afterStart || a.beforeStart - b.beforeStart).concat(end)) {
    for (const range of ranges) {
      const from = Math.max(range.start, afterAt);
      const to = Math.min(range.end, segment.afterStart);
      if (from < to) result.push({ start: from - afterAt + beforeAt, end: to - afterAt + beforeAt });
    }
    beforeAt = segment.beforeEnd;
    afterAt = segment.afterEnd;
  }
  return result;
}

/** Text of [start, end), with the parts inside `invalid` marked. */
function withInvalid(text: string, start: number, end: number, invalid: Range[]): ReactNode {
  const parts: ReactNode[] = [];
  let at = start;
  for (const range of invalid) {
    const from = Math.max(range.start, at);
    const to = Math.min(range.end, end);
    if (from >= to) continue;
    if (at < from) parts.push(text.slice(at, from));
    parts.push(
      <span key={from} className="br-invalid">
        {text.slice(from, to)}
      </span>,
    );
    at = to;
  }
  if (at === start) return text.slice(start, end);
  if (at < end) parts.push(text.slice(at, end));
  return parts;
}

/** Deleted spaces get a border: a strike through a space reads as a hyphen. */
function deleted(text: string, range: Range, invalid: Range[]): ReactNode {
  const value = text.slice(range.start, range.end);
  const render = (start: number, end: number) => withInvalid(text, start, end, invalid);
  if (/^\s+$/u.test(value)) {
    return (
      <del key={range.start} className="br-del-ws">
        {render(range.start, range.end)}
      </del>
    );
  }
  const from = range.start + (value.length - value.trimStart().length);
  const to = range.end - (value.length - value.trimEnd().length);
  return (
    <del key={range.start}>
      {range.start < from && <span className="br-del-ws">{render(range.start, from)}</span>}
      {render(from, to)}
      {to < range.end && <span className="br-del-ws">{render(to, range.end)}</span>}
    </del>
  );
}

/**
 * One side of a name change. Offsets are UTF-16 units, as JS strings use.
 * `invalidRanges` are positions in the new name, as the engine reports them; the
 * old name marks only the letters that were kept.
 */
export function DiffText({ mode, before, after, diff, invalidRanges = [], className }: DiffTextProps) {
  const text = mode === 'before' ? before : (after ?? '');
  const changed =
    after === null
      ? []
      : normalize(
          diff.map((s) =>
            mode === 'before'
              ? { start: s.beforeStart, end: s.beforeEnd }
              : { start: s.afterStart, end: s.afterEnd },
          ),
          text,
        );
  const invalid = normalize(
    mode === 'after' ? invalidRanges : after === null ? [] : toBefore(invalidRanges, diff, before, after),
    text,
  );

  const parts: ReactNode[] = [];
  let at = 0;
  for (const range of changed) {
    if (at < range.start) parts.push(<span key={`t${at}`}>{withInvalid(text, at, range.start, invalid)}</span>);
    parts.push(
      mode === 'before' ? (
        deleted(text, range, invalid)
      ) : (
        <ins key={range.start}>{withInvalid(text, range.start, range.end, invalid)}</ins>
      ),
    );
    at = range.end;
  }
  if (at < text.length) parts.push(<span key={`t${at}`}>{withInvalid(text, at, text.length, invalid)}</span>);

  return (
    <span className={cx('br-diff', className)} title={text || undefined}>
      {parts}
    </span>
  );
}
