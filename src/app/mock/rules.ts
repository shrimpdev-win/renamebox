import type { AppError, ConflictKind, FileItem, RenameRule, TraceStep, WarningKind } from '../../lib/types';

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
export function graphemes(value: string): string[] {
  if (/^[\x20-\x7e]*$/.test(value)) return value.split('');
  return Array.from(segmenter.segment(value), (s) => s.segment);
}

export interface NameParts {
  stem: string;
  ext: string;
}
export function splitName(name: string): NameParts {
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot === name.length - 1 || /\s/.test(name.slice(dot + 1))) return { stem: name, ext: '' };
  return { stem: name.slice(0, dot), ext: name.slice(dot) };
}

function invalid(ruleId: string, code: AppError['code'] = 'invalidRule', group?: string): never {
  throw {
    code,
    ruleId,
    params: group === undefined ? {} : { group },
    fileId: null,
    osCode: null,
  } satisfies AppError;
}

function isoDay(date: Date): string {
  return [
    String(date.getFullYear()).padStart(4, '0'),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
}

function dateText(iso: string, fmt: string): string {
  const [year, month, day] = iso.split('-');
  const dates: Record<string, string> = { YYYY: year, YY: year.slice(-2), MM: month, DD: day };
  return fmt.replace(/YYYY|YY|MM|DD/g, (x) => dates[x]);
}

function removePairs(value: string): string {
  const stack: number[] = [],
    ends = new Map<number, number>();
  for (let i = 0; i < value.length; i++) {
    if (value[i] === '(') stack.push(i);
    if (value[i] === ')' && stack.length) ends.set(stack.pop()!, i);
  }
  let result = '',
    from = 0;
  for (let i = 0; i < value.length; i++) {
    const end = ends.get(i);
    if (end === undefined) continue;
    result += value.slice(from, i);
    from = end + 1;
    i = end;
  }
  return result + value.slice(from);
}

// A boundary inside a normalized grapheme uses its normalized spelling. Whole
// untouched graphemes, including decomposed Hangul captures, retain their bytes.
function originalSlice(original: string, nfc: string): (start: number, end: number) => string {
  if (original === nfc) return (a, b) => original.slice(a, b);
  const offsets = new Map<number, number>([[0, 0]]);
  let oldPos = 0,
    newPos = 0;
  for (const g of graphemes(original)) {
    oldPos += g.length;
    newPos += g.normalize('NFC').length;
    offsets.set(newPos, oldPos);
  }
  return (a, b) => {
    let left = a,
      right = b;
    while (left < right && !offsets.has(left)) left++;
    while (right > left && !offsets.has(right)) right--;
    if (left >= right) return nfc.slice(a, b);
    return nfc.slice(a, left) + original.slice(offsets.get(left), offsets.get(right)) + nfc.slice(right, b);
  };
}

type ReplaceRule = Extract<RenameRule, { type: 'replace' }>;
function compileReplace(rule: ReplaceRule): (s: string) => string {
  if (!rule.find) {
    throw { code: 'invalidRule', ruleId: rule.id, params: { reason: 'emptyFind' },
      fileId: null, osCode: null } satisfies AppError;
  }
  if (new TextEncoder().encode(rule.find).length > 1024) invalid(rule.id);
  let pattern = rule.find.normalize('NFC');
  if (rule.regex) {
    // The browser fallback has a backtracking engine. Reject nested repetitions
    // and constructs unsupported by the native Rust regex engine.
    if (
      /\\[1-9]|\\k<|\(\?[=!]|(?:\(\?<)[=!]/u.test(pattern) ||
      /\((?:[^()\\]|\\.)*[+*{](?:[^()\\]|\\.)*\)\s*[+*{]/u.test(pattern)
    )
      invalid(rule.id);
    pattern = pattern.replace(/\(\?P</g, '(?<');
  } else {
    pattern = pattern.replace(/[.*+?^$\x7b\x7d()|[\]\\]/g, '\\$&');
  }
  const flags = 'gud' + (rule.caseSensitive ? '' : 'i');
  let expression: RegExp, captures: RegExpExecArray;
  try {
    expression = new RegExp(pattern, flags);
    captures = new RegExp('(?:' + pattern + ')|', 'u').exec('')!;
  } catch {
    invalid(rule.id);
  }

  const tokens: Array<{ literal: string } | { capture: string }> = [];
  if (!rule.regex) tokens.push({ literal: rule.replacement });
  else {
    const dollar = /\$\$|\$([0-9]+)|\$\{([^}]*)\}|\$/g;
    let last = 0;
    for (const match of rule.replacement.matchAll(dollar)) {
      tokens.push({ literal: rule.replacement.slice(last, match.index) });
      const group = match[1] ?? match[2];
      if (group === undefined) {
        if (match[0] === '$' && rule.replacement[match.index! + 1] === '{')
          invalid(rule.id, 'invalidCapture', '');
        tokens.push({ literal: '$' });
      } else {
        const valid = /^\d+$/.test(group)
          ? Number(group) < captures.length
          : Object.hasOwn(captures.groups ?? {}, group);
        if (!valid) invalid(rule.id, 'invalidCapture', group);
        tokens.push({ capture: group });
      }
      last = match.index! + match[0].length;
    }
    tokens.push({ literal: rule.replacement.slice(last) });
  }
  return (value) => {
    const normalized = value.normalize('NFC'),
      slice = originalSlice(value, normalized);
    let last = 0,
      result = '';
    for (const m of normalized.matchAll(expression)) {
      result += slice(last, m.index!);
      for (const token of tokens) {
        if ('literal' in token) result += token.literal;
        else {
          const index = /^\d+$/.test(token.capture)
            ? m.indices?.[Number(token.capture)]
            : m.indices?.groups?.[token.capture];
          if (index) result += slice(index[0], index[1]);
        }
        if (result.length > 4096) return result;
      }
      last = m.index! + m[0].length;
      if (rule.match === 'first') break;
    }
    return result + slice(last, normalized.length);
  };
}

interface Context {
  file: FileItem;
  ordinal: number;
  warnings: Set<WarningKind>;
  conflict: ConflictKind | null;
  pending: boolean;
}
type Apply = (part: NameParts, ctx: Context) => void;
function compileRule(rule: RenameRule, today: string): Apply {
  switch (rule.type) {
    case 'fixedDate':
    case 'date': {
      if (!/^(?:YYYY|YY|MM|DD|[ ._-])+$/.test(rule.format)) invalid(rule.id);
      if (rule.type === 'fixedDate') {
        const d = new Date(rule.date + 'T00:00:00Z');
        if (!Number.isFinite(d.getTime()) || d.toISOString().slice(0, 10) !== rule.date) invalid(rule.id);
      }
      return (part, ctx) => {
        let iso: string = today;
        if (rule.type === 'fixedDate') iso = rule.date;
        else if (rule.source !== 'today') {
          const f = ctx.file;
          if (rule.source === 'exif' && f.exifState === 'pending') {
            ctx.pending = true;
            return;
          }
          if (rule.source === 'exif' && f.exifDate) iso = f.exifDate;
          else {
            if (rule.source === 'exif') ctx.warnings.add('exifFallback');
            const ms = rule.source === 'created' ? f.createdAtMs : f.modifiedAtMs;
            if (ms === null) {
              ctx.conflict = 'unavailableMetadata';
              return;
            }
            iso = isoDay(new Date(ms));
          }
        }
        const d = dateText(iso, rule.format);
        part.stem = rule.side === 'prefix' ? d + rule.separator + part.stem : part.stem + rule.separator + d;
      };
    }
    case 'sequence': {
      if (
        ![rule.start, rule.step, rule.width].every(Number.isSafeInteger) ||
        rule.start < 0 ||
        rule.step < 1 ||
        rule.width < 1 ||
        rule.width > 9
      )
        invalid(rule.id);
      return (part, ctx) => {
        const n = rule.start + ctx.ordinal * rule.step;
        if (!Number.isSafeInteger(n)) {
          ctx.conflict = 'ruleLimit';
          return;
        }
        const num = String(n).padStart(rule.width, '0');
        if (rule.position === 'replace') part.stem = num;
        else if (rule.position === 'prefix') part.stem = num + rule.separator + part.stem;
        else part.stem += rule.separator + num;
      };
    }
    case 'replace': {
      const replace = compileReplace(rule);
      return (part) => {
        part.stem = replace(part.stem);
      };
    }
    case 'insert':
    case 'trimEnd':
    case 'remove': {
      if (
        ('index' in rule && (!Number.isSafeInteger(rule.index) || rule.index < 0)) ||
        ('count' in rule && (!Number.isSafeInteger(rule.count) || rule.count < 0))
      )
        invalid(rule.id);
      return (part) => {
        const chars = graphemes(part.stem);
        if (rule.type === 'insert') {
          const i = rule.position === 'front' ? 0 : rule.position === 'back' ? chars.length : rule.index;
          chars.splice(i, 0, rule.text);
        } else if (rule.type === 'remove') chars.splice(rule.index, rule.count);
        else chars.splice(Math.max(0, chars.length - rule.count), rule.count);
        part.stem = chars.join('');
      };
    }
    case 'replaceAllName':
      return (part) => {
        part.stem = rule.text;
      };
    case 'removeParentheses':
      return (part) => {
        part.stem = removePairs(part.stem);
      };
    case 'normalizeNfc':
      return (part) => {
        part.stem = part.stem.normalize('NFC');
        part.ext = part.ext.normalize('NFC');
      };
    case 'whitespace':
      return (part) => {
        const stem = rule.trimEdges ? part.stem.trim() : part.stem;
        part.stem = stem.replace(/\s+/gu, () => rule.replacement);
      };
    case 'mapChars': {
      const chars = new Set(Array.from(rule.characters));
      return (part) => {
        part.stem = Array.from(part.stem, (c) => (chars.has(c) ? rule.replacement : c)).join('');
      };
    }
    case 'letterCase':
      return (part) => {
        if (rule.style === 'upper') part.stem = part.stem.toUpperCase();
        else if (rule.style === 'lower') part.stem = part.stem.toLowerCase();
        else
          part.stem = part.stem
            .toLowerCase()
            .replace(/[^ _-]+/gu, (word) => word.replace(/\p{Cased_Letter}/u, (c) => c.toUpperCase()));
      };
    case 'extension':
      return (part) => {
        part.ext = rule.action === 'lower' ? part.ext.toLowerCase() : part.ext.toUpperCase();
      };
    case 'extensionSet':
      return (part) => {
        const ext = rule.value.replace(/^\./, '');
        part.ext = ext ? '.' + ext : '';
      };
  }
}

export function compileRules(rules: RenameRule[], clock: Date) {
  if (rules.length > 64) invalid(rules[64].id);
  const today = isoDay(clock);
  const steps = rules.map((rule) => ({ rule, apply: rule.enabled ? compileRule(rule, today) : null }));
  return (file: FileItem, ordinal: number) => {
    const parts = splitName(file.name),
      initialExt = parts.ext;
    const ctx: Context = { file, ordinal, warnings: new Set(), conflict: null, pending: false };
    const trace: TraceStep[] = [];
    for (const { rule, apply } of steps) {
      const before = parts.stem + parts.ext;
      apply?.(parts, ctx);
      const after = parts.stem + parts.ext;
      trace.push({ ruleId: rule.id, enabled: rule.enabled, kind: 'rule', before, after });
      if (after.length > 4096) ctx.conflict = 'ruleLimit';
      if (ctx.pending || ctx.conflict) break;
    }
    return { parts, initialExt, ctx, trace };
  };
}
