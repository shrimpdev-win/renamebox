import { describe, expect, it } from 'vitest';
import type { ConflictPolicy, FileItem, RenameRule } from '../../lib/types';
import { builtInPresets, evaluatePreview, sampleFiles } from './engine';

type Input<T> = T extends RenameRule ? Omit<T, 'id' | 'enabled'> : never;
const rule = (body: Input<RenameRule>, id = 'r'): RenameRule => ({ id, enabled: true, ...body });
const file = (name: string, n = 1, parent = 'C:\\docs'): FileItem => ({
  ...sampleFiles()[0],
  id: 'sample-' + n,
  name,
  displayParent: parent,
});
const evaluate = (
  files: FileItem[],
  rules: RenameRule[],
  policy: ConflictPolicy = 'autoResolve',
  ids = files.map((f) => f.id),
) => evaluatePreview(files, ids, rules, policy);
const replace = (find: string, replacement: string, regex = false) =>
  rule({
    type: 'replace',
    find,
    replacement,
    regex,
    caseSensitive: false,
    match: 'all',
  });

describe('sample presets', () => {
  const cases = [
    ['P01', '영수증.pdf', '2026-12-04_영수증_01.pdf'],
    ['P02', 'IMG_4821.JPG', '20261203_001.JPG'],
    ['P03', 'DSC00124.MP4', '20261203_인터뷰_001.MP4'],
    ['P04', '표지_진짜최종.PSD', '표지_v03.PSD'],
    ['P05', 'Hero  Banner.PNG', 'hero_banner.png'],
    ['P06', '견적.xlsx', '견적_2026-12-03.xlsx'],
    ['P07', '결론.png', '01-결론.png'],
    ['P08', '계약서 (검토용).pdf', '계약서.pdf'],
    ['P09', 'Cover.Final.JPG', 'Cover.Final.jpg'],
  ];
  it.each(cases)('%s implements its PRD example', (id, before, after) => {
    const f = { ...file(before), exifDate: '2026-12-03', exifState: 'found' as const };
    const { rows } = evaluate([f], builtInPresets().find((p) => p.id === id)!.rules);
    expect(rows[0].after).toBe(after);
  });
  it('exports fresh catalogs and twelve session-local files', () => {
    const catalog = builtInPresets();
    catalog[0].rules[0].enabled = false;
    expect(builtInPresets()[0].rules[0].enabled).toBe(true);
    const files = sampleFiles();
    expect(new Set(files.map((f) => f.id)).size).toBe(12);
    expect(new Set(files.map((f) => f.displayParent)).size).toBe(3);
  });
});

describe('preview and trace', () => {
  it('reports disjoint UTF-16 spans including single Hangul syllable replacements', () => {
    const f = file('영수증.pdf');
    const [dated] = evaluate([f], builtInPresets()[0].rules).rows;
    expect(dated.diff.map((d) => dated.after!.slice(d.afterStart, d.afterEnd))).toEqual([
      '2026-12-04_',
      '_01',
    ]);
    expect(dated.diff.every((d) => d.beforeStart === d.beforeEnd)).toBe(true);
    const [corrected] = evaluate([file('😀회이록.pdf')], [replace('회이록', '회의록')]).rows;
    expect(corrected.diff).toEqual([{ beforeStart: 3, beforeEnd: 4, afterStart: 3, afterEnd: 4 }]);
  });
  it('preserves original code units outside normalized matches and inside captures', () => {
    const receipt = '영수증'.normalize('NFD'),
      text = '개요'.normalize('NFD');
    const [row] = evaluate(
      [file(receipt + '_' + text + '.txt')],
      [replace('(영수증)', '$1_$price_$글자_$$1', true)],
    ).rows;
    expect(row.after).toBe(receipt + '_$price_$글자_$1_' + text + '.txt');
    expect(evaluate([file(receipt + '.txt')], [rule({ type: 'normalizeNfc' })]).rows[0].after).toBe(
      '영수증.txt',
    );
  });
  it('treats numeric and named captures independently of adjacent underscores', () => {
    const f = file('2026-11.txt');
    expect(evaluate([f], [replace('(?P<year>[0-9]+)-([0-9]+)', '$1_$2', true)]).rows[0].after).toBe(
      '2026_11.txt',
    );
    expect(evaluate([f], [replace('(?P<year>[0-9]+)-([0-9]+)', '$' + '{year}_$2', true)]).rows[0].after).toBe(
      '2026_11.txt',
    );
    for (const replacement of ['$3', '$' + '{bad}', '$' + '{year']) {
      expect(() => evaluate([f], [replace('(missing)', replacement, true)])).toThrow(
        expect.objectContaining({ code: 'invalidCapture' }),
      );
    }
    expect(() => evaluate([f], [replace('(', 'a', true)])).toThrow(
      expect.objectContaining({ code: 'invalidRule' }),
    );
  });
  it('cuts graphemes and processes matched nested parentheses in one pass', () => {
    const f = file('x👨‍👩‍👧한.pdf');
    expect(evaluate([f], [rule({ type: 'trimEnd', count: 2 })]).rows[0].after).toBe('x.pdf');
    expect(evaluate([f], [rule({ type: 'remove', index: 1, count: 1 })]).rows[0].after).toBe('x한.pdf');
    expect(
      evaluate([file('메모(안(쪽))끝(열림.txt')], [rule({ type: 'removeParentheses' })]).rows[0].after,
    ).toBe('메모끝(열림.txt');
    expect(
      evaluate([file("don't STOP_hello-world.txt")], [rule({ type: 'letterCase', style: 'title' })]).rows[0]
        .after,
    ).toBe("Don't Stop_Hello-World.txt");
  });
  it('keeps disabled steps and all auto fixes visible in the trace', () => {
    const rules = [
      { ...rule({ type: 'replaceAllName', text: 'other' }, 'off'), enabled: false },
      rule({ type: 'replaceAllName', text: 'NUL' }),
    ];
    const { rows, traces } = evaluate([file('x.txt')], rules);
    expect(rows[0].after).toBe('NUL_.txt');
    expect(traces.get('sample-1')!.map((step) => [step.kind, step.enabled, step.after])).toEqual([
      ['rule', false, 'x.txt'],
      ['rule', true, 'NUL.txt'],
      ['autoResolve', true, 'NUL_.txt'],
    ]);
  });
  it('counts numbering in the submitted order and preserves .env and internal prose dots', () => {
    const files = [file('.env'), file('1. 개요 DRAFT', 2)];
    const { rows } = evaluate(
      files,
      [rule({ type: 'sequence', start: 98, step: 2, width: 2, position: 'suffix', separator: '_' })],
      'block',
      files.map((f) => f.id).reverse(),
    );
    expect(rows.map((r) => r.after)).toEqual(['1. 개요 DRAFT_98', '.env_100']);
  });
  it('marks extension semantics and EXIF fallback/unavailable/pending states', () => {
    expect(
      evaluate([file('README')], [rule({ type: 'extensionSet', value: '.txt' })]).rows[0].warnings,
    ).toEqual(['extensionChange']);
    expect(
      evaluate([file('x.JPG')], [rule({ type: 'extension', action: 'lower' })]).rows[0].warnings,
    ).toEqual([]);
    const f = file('x.heic'),
      rules = builtInPresets()[1].rules;
    expect(evaluate([f], rules).rows[0].warnings).toContain('exifFallback');
    expect(evaluate([{ ...f, modifiedAtMs: null }], rules).rows[0].conflicts).toContain(
      'unavailableMetadata',
    );
    expect(evaluate([{ ...f, exifState: 'pending' }], rules).rows[0].status).toBe('pending');
  });
});

describe('stable allocation and conflict policies', () => {
  it('reserves unchanged and unselected files per folder; multiple reasons count as one row', () => {
    const f = [file('a.pdf'), file('b.pdf', 2), file('CON_.pdf', 3), file('x.pdf', 4, 'D:\\docs')];
    const { rows } = evaluate(f, [rule({ type: 'replaceAllName', text: 'CON' })], 'autoResolve', [
      f[0].id,
      f[1].id,
      f[3].id,
    ]);
    expect(rows.map((r) => r.after)).toEqual(['CON_ (2).pdf', 'CON_ (3).pdf', 'CON_.pdf']);
    expect(rows[0].autoResolved.map((a) => a.reason)).toEqual(['reservedName', 'targetOccupied']);
  });
  it.each(['block', 'skipErrors'] as const)(
    '%s reports both duplicate targets and continues evaluating independent rows',
    (policy) => {
      const files = [file('표지_최종.PSD'), file('표지_진짜최종.PSD', 2), file('자료_최종.PSD', 3)];
      const result = evaluate(files, builtInPresets()[3].rules, policy);
      expect(result.rows.map((r) => r.status)).toEqual([
        policy === 'block' ? 'blocked' : 'skipped',
        policy === 'block' ? 'blocked' : 'skipped',
        'changed',
      ]);
      expect(result.rows[1].conflicts).toContain('duplicateTarget');
    },
  );
  it('keeps a chain against an occupied outside target from moving', () => {
    const files = [file('0.txt'), file('1.txt', 2), file('2.txt', 3)];
    const { rows } = evaluate(
      files,
      [rule({ type: 'sequence', start: 1, step: 1, width: 1, position: 'replace', separator: '' })],
      'skipErrors',
      [files[0].id, files[1].id],
    );
    expect(rows.map((r) => r.status)).toEqual(['skipped', 'skipped']);
  });
  it('treats an occupied equivalent NFD/case spelling as a conflict; permits swaps and case-only renames', () => {
    const files = [file('새.pdf'), file('영수증'.normalize('NFD') + '.PDF', 2)];
    expect(
      evaluate(files, [rule({ type: 'replaceAllName', text: '영수증' })], 'autoResolve', [files[0].id])
        .rows[0].after,
    ).toBe('영수증 (2).pdf');
    const swap = evaluate([file('ab.txt'), file('ba.txt', 2)], [replace('(.)(.)', '$2$1', true)], 'block');
    expect(swap.rows.map((r) => r.status)).toEqual(['changed', 'changed']);
    expect(
      evaluate([file('x.JPG')], [rule({ type: 'extension', action: 'lower' })], 'block').rows[0].status,
    ).toBe('changed');
  });
  it.each([
    ['A:B?.txt', 'A_B_.txt'],
    ['COM¹.txt', 'COM¹_.txt'],
    ['CON.tar.gz', 'CON_.tar.gz'],
    ['CONIN$', 'CONIN$_'],
    ['memo.  ', 'memo'],
  ])('repairs %s', (value, expected) => {
    expect(evaluate([file(value)], []).rows[0].after).toBe(expected);
  });
  it('preserves extensions and graphemes while fitting the duplicate suffix', () => {
    const f = [file('a.jpg'), file('b.jpg', 2)];
    const { rows } = evaluate(f, [rule({ type: 'replaceAllName', text: '😀'.repeat(150) })]);
    expect(rows[0].after).toBe('😀'.repeat(125) + '.jpg');
    expect(rows[1].after).toBe('😀'.repeat(123) + ' (2).jpg');
    expect(evaluate([file('a.pdf')], [rule({ type: 'replaceAllName', text: '' })]).rows[0].after).toBe(
      'untitled.pdf',
    );
  });
});
