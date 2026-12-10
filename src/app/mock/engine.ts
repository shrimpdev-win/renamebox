import type {
  AutoResolveDetail,
  ConflictPolicy,
  DiffSegment,
  FileItem,
  Id,
  PreviewRow,
  RenameRule,
  TraceStep,
} from '../../lib/types';
import { compileRules, graphemes, type NameParts } from './rules';

export { builtInPresets, sampleFiles } from './catalog';

const invalidCharacters = /[\\/:*?"<>|\x00-\x1f]/g;
const devices = /^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|(?:COM|LPT)[1-9¹²³])$/i;
const pathKey = (parent: string, name: string) => (parent + '\\' + name).normalize('NFC').toUpperCase();

function prefixToFit(value: string, room: number): string {
  if (value.length <= room) return value;
  let prefix = '';
  for (const g of graphemes(value)) {
    if (prefix.length + g.length > room) break;
    prefix += g;
  }
  return prefix;
}

function reserved(name: string): boolean {
  return devices.test(name.split('.', 1)[0].replace(/ +$/, ''));
}

// Prefer complete extension and sequence suffix. Validate the truncated token again:
// cutting "CONSOLE" to "CON" would otherwise create a Windows device name.
function fit(stem: string, ext: string, suffix: string): string | null {
  const room = 255 - ext.length - suffix.length;
  if (room < 1) return null;
  let body = prefixToFit(stem, room).replace(/[ .]+$/, '') || 'untitled';
  if (body.length > room) return null;
  if (reserved(body + suffix + ext)) {
    const dot = body.indexOf('.');
    if (dot >= 0) body = prefixToFit(body.slice(0, dot).trimEnd() + '_' + body.slice(dot), room);
    else body = prefixToFit(body, room - 1) + '_';
  }
  return body + suffix + ext;
}

function checkName(parts: NameParts, auto: boolean, row: PreviewRow) {
  let { stem, ext } = parts;
  const change = (reason: AutoResolveDetail['reason'], nextStem: string, nextExt: string) => {
    const before = stem + ext,
      after = nextStem + nextExt;
    if (auto) {
      row.autoResolved.push({ reason, before, after });
      stem = nextStem;
      ext = nextExt;
    } else if (!row.conflicts.includes(reason)) row.conflicts.push(reason);
  };
  const invalids = [...(stem + ext).matchAll(invalidCharacters)];
  if (invalids.length) {
    if (!auto) row.invalidRanges = invalids.map((m) => ({ start: m.index!, end: m.index! + 1 }));
    change('invalidCharacter', stem.replace(invalidCharacters, '_'), ext.replace(invalidCharacters, '_'));
  }
  if (/[ .]$/.test(stem + ext)) {
    const trimmedExt = ext.replace(/[ .]+$/, '');
    change('trailingDotOrSpace', trimmedExt ? stem : stem.replace(/[ .]+$/, ''), trimmedExt);
  }
  if (!stem.replace(/[ .]/g, '')) change('emptyName', 'untitled', ext);
  if (reserved(stem + ext)) {
    const end = stem.indexOf('.');
    const head = (end < 0 ? stem : stem.slice(0, end)).trimEnd();
    change('reservedName', head + '_' + (end < 0 ? '' : stem.slice(end)), ext);
  }
  if (stem.length + ext.length > 255) {
    const name = fit(stem, ext, '');
    if (name === null) row.conflicts.push('componentTooLong');
    else change('componentTooLong', name.slice(0, name.length - ext.length), ext);
  }
  return { stem, ext };
}

type Match = [number, number];
function anchors(a: string[], b: string[]): Match[] {
  const result: Match[] = [];
  let left = 0,
    ai = a.length,
    bi = b.length;
  while (left < ai && left < bi && a[left] === b[left]) {
    result.push([left, left]);
    left++;
  }
  while (ai > left && bi > left && a[ai - 1] === b[bi - 1]) {
    ai--;
    bi--;
  }
  const width = bi - left + 1,
    height = ai - left + 1;
  if (width > 1 && height > 1 && width * height <= 1_100_000) {
    const dp = new Uint16Array(width * height);
    for (let i = ai - 1; i >= left; i--) {
      for (let j = bi - 1; j >= left; j--) {
        const k = (i - left) * width + j - left;
        dp[k] = a[i] === b[j] ? dp[k + width + 1] + 1 : Math.max(dp[k + width], dp[k + 1]);
      }
    }
    let i = left,
      j = left;
    while (i < ai && j < bi) {
      const k = (i - left) * width + j - left;
      if (a[i] === b[j]) {
        result.push([i++, j++]);
      } else if (dp[k + width] > dp[k + 1]) i++;
      else j++;
    }
  }
  while (ai < a.length) result.push([ai++, bi++]);
  return result;
}

function offsets(tokens: string[]) {
  const result = [0];
  for (const token of tokens) result.push(result[result.length - 1] + token.length);
  return result;
}

function diff(before: string, after: string): DiffSegment[] {
  if (before === after) return [];
  const tokens = (s: string) => s.match(/[\p{L}\p{M}]+|\p{N}+|\s+|[^\p{L}\p{M}\p{N}\s]/gu) ?? [];
  const a = tokens(before),
    b = tokens(after),
    posA = offsets(a),
    posB = offsets(b);
  let lastA = 0,
    lastB = 0;
  const spans: DiffSegment[] = [];
  for (const [i, j] of [...anchors(a, b), [a.length, b.length]]) {
    const startA = posA[lastA],
      startB = posB[lastB],
      endA = posA[i],
      endB = posB[j];
    if (startA !== endA || startB !== endB) {
      const ga = graphemes(before.slice(startA, endA)),
        gb = graphemes(after.slice(startB, endB));
      const oa = offsets(ga),
        ob = offsets(gb);
      let p = 0,
        q = 0;
      for (const [x, y] of [...anchors(ga, gb), [ga.length, gb.length]]) {
        if (p !== x || q !== y)
          spans.push({
            beforeStart: startA + oa[p],
            beforeEnd: startA + oa[x],
            afterStart: startB + ob[q],
            afterEnd: startB + ob[y],
          });
        p = x + 1;
        q = y + 1;
      }
    }
    lastA = i + 1;
    lastB = j + 1;
  }
  return spans;
}

interface Draft {
  row: PreviewRow;
  parent: string;
  parts: NameParts;
  proposed: string;
  initialExt: string;
  trace: TraceStep[];
}

// Freeze unselected, unchanged and held sources. When a suffix cannot fit,
// that file also remains in place and its source must be reserved on the next pass.
function assignAuto(drafts: Draft[], external: Set<string>) {
  const fixed = new Set(external);
  for (const d of drafts) {
    if (d.row.conflicts.length || d.row.status === 'pending' || d.proposed === d.row.before)
      fixed.add(pathKey(d.parent, d.row.before));
  }
  for (;;) {
    let retry = false;
    const assigned = new Set<string>(),
      nextSuffix = new Map<string, number>();
    const results = new Map<Draft, AutoResolveDetail>();
    for (const d of drafts) {
      if (d.row.conflicts.length || d.row.status === 'pending' || d.proposed === d.row.before) continue;
      const base = pathKey(d.parent, d.proposed);
      let target = base,
        candidate: string | null = d.proposed;
      let n = nextSuffix.get(base) ?? 2;
      while (fixed.has(target) || assigned.has(target)) {
        candidate = fit(d.parts.stem, d.parts.ext, ' (' + n++ + ')');
        if (candidate === null) break;
        target = pathKey(d.parent, candidate);
      }
      if (candidate === null || d.parent.length + 1 + candidate.length + 1 > 32767) {
        d.row.conflicts.push(candidate === null ? 'componentTooLong' : 'pathTooLong');
        fixed.add(pathKey(d.parent, d.row.before));
        retry = true;
        break;
      }
      assigned.add(target);
      if (candidate !== d.proposed) {
        nextSuffix.set(base, n);
        results.set(d, {
          reason: fixed.has(base) ? 'targetOccupied' : 'duplicateTarget',
          before: d.proposed,
          after: candidate,
        });
      }
    }
    if (retry) continue;
    for (const [d, detail] of results) {
      d.row.after = detail.after;
      d.row.autoResolved.push(detail);
    }
    break;
  }
}

function markConflicts(drafts: Draft[], external: Set<string>) {
  const targets = new Map<string, Draft[]>();
  for (const d of drafts) {
    if (d.row.status === 'pending' || d.row.after === null) continue;
    const key = pathKey(d.parent, d.proposed);
    const group = targets.get(key);
    if (group) group.push(d);
    else targets.set(key, [d]);
  }
  for (const group of targets.values()) {
    if (group.length > 1) for (const d of group) d.row.conflicts.push('duplicateTarget');
  }
  const occupied = new Set(external);
  for (const d of drafts) {
    if (d.row.conflicts.length || d.row.status === 'pending' || d.row.before === d.proposed)
      occupied.add(pathKey(d.parent, d.row.before));
  }
  // Set iteration visits newly occupied sources; each dependency edge is seen once.
  for (const key of occupied) {
    for (const d of targets.get(key) ?? []) {
      if (d.proposed === d.row.before || d.row.conflicts.includes('targetOccupied')) continue;
      d.row.conflicts.push('targetOccupied');
      occupied.add(pathKey(d.parent, d.row.before));
    }
  }
}

export function evaluatePreview(
  files: FileItem[],
  orderedFileIds: Id[],
  rules: RenameRule[],
  policy: ConflictPolicy,
) {
  const clock =
    files.length && files.every((f) => f.id.startsWith('sample-')) ? new Date(2026, 11, 4, 12) : new Date();
  const run = compileRules(rules, clock);
  const byId = new Map(files.map((f) => [f.id, f]));
  const sources = new Set<string>();
  const ambiguousSources = new Set<string>();
  for (const file of files) {
    const key = pathKey(file.displayParent, file.name);
    if (sources.has(key)) ambiguousSources.add(key);
    sources.add(key);
  }
  const selected = new Set(orderedFileIds);
  if (selected.size !== orderedFileIds.length || orderedFileIds.some((id) => !byId.has(id))) {
    throw { code: 'invalidInput', params: {}, fileId: null, ruleId: null, osCode: null };
  }
  const external = new Set(
    files.filter((f) => !selected.has(f.id)).map((f) => pathKey(f.displayParent, f.name)),
  );
  const drafts: Draft[] = orderedFileIds.map((id, ordinal) => {
    const file = byId.get(id)!;
    const { parts: raw, initialExt, ctx, trace } = run(file, ordinal);
    const row: PreviewRow = {
      fileId: id,
      before: file.name,
      after: null,
      status: ctx.pending ? 'pending' : 'unchanged',
      autoResolved: [],
      diff: [],
      conflicts: ctx.conflict ? [ctx.conflict] : [],
      invalidRanges: [],
      warnings: [...ctx.warnings],
    };
    let parts = raw;
    if (ambiguousSources.has(pathKey(file.displayParent, file.name))) {
      row.conflicts.push('unsupportedEntry');
    }
    if (!ctx.conflict && !ctx.pending) {
      parts = checkName(raw, policy === 'autoResolve', row);
      row.after = parts.stem + parts.ext;
      if (file.displayParent.length + row.after.length + 2 > 32767) row.conflicts.push('pathTooLong');
    }
    return { row, trace, parts, initialExt, parent: file.displayParent, proposed: parts.stem + parts.ext };
  });
  if (policy === 'autoResolve') assignAuto(drafts, external);
  else markConflicts(drafts, external);
  const traces = new Map<Id, TraceStep[]>();
  for (const d of drafts) {
    const { row, trace } = d;
    if (row.after !== null) {
      if (d.initialExt.toLowerCase() !== d.parts.ext.toLowerCase()) row.warnings.push('extensionChange');
      if (d.parent.length + row.after.length + 2 > 260) row.warnings.push('legacyPathLength');
      row.diff = diff(row.before, row.after);
      row.status = row.before === row.after ? 'unchanged' : 'changed';
      for (const fix of row.autoResolved)
        trace.push({
          kind: 'autoResolve',
          ruleId: null,
          enabled: true,
          before: fix.before,
          after: fix.after,
        });
    }
    if (row.conflicts.length) row.status = policy === 'skipErrors' ? 'skipped' : 'blocked';
    traces.set(row.fileId, trace);
  }
  return { rows: drafts.map((d) => d.row), traces };
}
