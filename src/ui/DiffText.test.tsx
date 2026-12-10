import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { DiffSegment } from '../lib/types';
import { DiffText } from './DiffText';

afterEach(cleanup);

const seg = (beforeStart: number, beforeEnd: number, afterStart: number, afterEnd: number): DiffSegment => ({
  beforeStart,
  beforeEnd,
  afterStart,
  afterEnd,
});

function draw(
  mode: 'before' | 'after',
  before: string,
  after: string | null,
  diff: DiffSegment[],
  invalidRanges?: Array<{ start: number; end: number }>,
) {
  const { container } = render(<DiffText mode={mode} before={before} after={after} diff={diff} invalidRanges={invalidRanges} />);
  const texts = (selector: string) => Array.from(container.querySelectorAll(selector), (el) => el.textContent);
  return { text: container.textContent, ins: texts('ins'), del: texts('del'), ws: texts('.br-del-ws'), invalid: texts('.br-invalid'), container };
}

describe('DiffText', () => {
  const receipt = ['영수증.pdf', '2026-12-04_영수증_01.pdf', [seg(0, 0, 0, 11), seg(3, 3, 14, 17)]] as const;

  it('marks only the two ends that were added', () => {
    const after = draw('after', receipt[0], receipt[1], [...receipt[2]]);
    expect(after.ins).toEqual(['2026-12-04_', '_01']);
    expect(after.text).toBe(receipt[1]);
    cleanup();
    const before = draw('before', receipt[0], receipt[1], [...receipt[2]]);
    expect(before.del).toEqual([]);
    expect(before.ins).toEqual([]);
    expect(before.text).toBe(receipt[0]);
  });

  it('marks only the changed letter', () => {
    const diff = [seg(1, 2, 1, 2)];
    expect(draw('before', '회이록.pdf', '회의록.pdf', diff)).toMatchObject({ del: ['이'], ins: [], text: '회이록.pdf' });
    cleanup();
    expect(draw('after', '회이록.pdf', '회의록.pdf', diff)).toMatchObject({ ins: ['의'], del: [], text: '회의록.pdf' });
  });

  it('outlines deleted spaces instead of striking them', () => {
    expect(draw('before', 'a  b.txt', 'a b.txt', [seg(2, 3, 2, 2)]).container.querySelector('del')?.className).toBe('br-del-ws');
    cleanup();
    const mixed = draw('before', 'a (복사본) .txt', 'a.txt', [seg(1, 8, 1, 1)]);
    expect(mixed.del).toEqual([' (복사본) ']);
    expect(mixed.ws).toEqual([' ', ' ']);
    expect(mixed.text).toBe('a (복사본) .txt');
  });

  it('has no underline', () => {
    const { container } = draw('after', receipt[0], receipt[1], [...receipt[2]]);
    expect(container.querySelector('u')).toBeNull();
    for (const el of container.querySelectorAll<HTMLElement>('*')) expect(el.style.textDecoration).not.toContain('underline');
  });

  it('marks invalid ranges across a diff boundary without losing text', () => {
    const result = draw('after', 'a.txt', 'x:a?.txt', [seg(0, 0, 0, 2), seg(1, 1, 3, 4)], [{ start: 1, end: 4 }]);
    expect(result.text).toBe('x:a?.txt');
    expect(result.invalid).toEqual([':', 'a', '?']);
    expect(result.ins).toEqual(['x:', '?']);
    cleanup();
    // Positions are those of the new name: the old one marks only letters it kept.
    expect(draw('before', 'a.txt', 'x:a?.txt', [seg(0, 0, 0, 2), seg(1, 1, 3, 4)], [{ start: 1, end: 4 }]).invalid).toEqual(['a']);
    cleanup();
    expect(draw('before', 'abc.txt', 'abc?.txt', [seg(3, 3, 3, 4)], [{ start: 3, end: 4 }]).invalid).toEqual([]);
  });

  it('counts UTF-16 units and never splits an emoji', () => {
    expect(draw('after', '😀a', '😀b', [seg(2, 3, 2, 3)]).ins).toEqual(['b']);
    cleanup();
    expect(draw('after', '😀', '😁', [seg(1, 2, 1, 2)]).ins).toEqual(['😁']);
  });

  it('survives unsorted, overlapping and out-of-range segments', () => {
    const result = draw('after', '', 'abcdef', [seg(0, 0, 4, 99), seg(0, 0, 0, 2), seg(0, 0, 1, 3)]);
    expect(result.ins).toEqual(['abc', 'ef']);
    expect(result.text).toBe('abcdef');
  });

  it('shows nothing after a blocked rename and leaves the old name unmarked', () => {
    expect(draw('after', 'a.txt', null, []).text).toBe('');
    cleanup();
    expect(draw('before', 'a.txt', null, [seg(0, 1, 0, 0)])).toMatchObject({ text: 'a.txt', del: [] });
  });
});
