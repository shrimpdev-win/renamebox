import { useId, useState, type ReactNode } from 'react';
import { t } from '../../lib/i18n';
import type { RenameRule, Side } from '../../lib/types';
import { Button, Select, TextInput, ToggleSwitch } from '../../ui';

export type RuleType = RenameRule['type'];

const names = {
  date: '날짜 붙이기',
  fixedDate: '지정 날짜 붙이기',
  sequence: '일련번호',
  replace: '단어 바꾸기',
  insert: '앞에 넣기',
  remove: '위치부터 자르기',
  trimEnd: '뒤에서 자르기',
  removeParentheses: '괄호와 그 안 지우기',
  replaceAllName: '이름 전체 바꾸기',
  normalizeNfc: '한글 자모 합치기',
  whitespace: '겹친 공백 줄이기',
  mapChars: '지정 문자 바꾸기',
  letterCase: '영문',
  extension: '확장자',
  extensionSet: '확장자 지정',
} satisfies Record<RuleType, string>;

export const ruleTypes = Object.keys(names) as RuleType[];
export const ruleLabel = (type: RuleType) => t(names[type]);

function localDate(): string {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
}

export function newRule(type: RuleType): RenameRule {
  const base = { id: crypto.randomUUID(), enabled: true };
  switch (type) {
    case 'date':
      return { ...base, type, source: 'today', format: 'YYYY-MM-DD', side: 'prefix', separator: '_' };
    case 'fixedDate':
      return {
        ...base,
        type,
        date: localDate(),
        confirmOnPresetLoad: true,
        format: 'YYYY-MM-DD',
        side: 'prefix',
        separator: '_',
      };
    case 'sequence':
      return { ...base, type, start: 1, step: 1, width: 3, position: 'suffix', separator: '_' };
    case 'replace':
      return { ...base, type, find: '', replacement: '', regex: false, caseSensitive: false, match: 'all' };
    case 'insert':
      return { ...base, type, position: 'front', index: 0, text: '' };
    case 'remove':
      return { ...base, type, index: 0, count: 1 };
    case 'trimEnd':
      return { ...base, type, count: 1 };
    case 'removeParentheses':
    case 'normalizeNfc':
      return { ...base, type };
    case 'replaceAllName':
      return { ...base, type, text: '' };
    case 'whitespace':
      return { ...base, type, replacement: '_', trimEdges: true };
    case 'mapChars':
      return { ...base, type, characters: '-', replacement: '_' };
    case 'letterCase':
      return { ...base, type, style: 'lower' };
    case 'extension':
      return { ...base, type, action: 'lower' };
    case 'extensionSet':
      return { ...base, type, value: '' };
  }
}

function IntegerInput({
  label,
  value,
  min,
  max = 4294967295,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max?: number;
  onChange: (value: number) => void;
}) {
  const [empty, setEmpty] = useState(false);
  return (
    <label className="br-field" style={{ display: 'contents' }} onBlur={() => setEmpty(false)}>
      <span className="br-field__label">{label}</span>
      <TextInput
        type="number"
        min={min}
        max={max}
        aria-label={label}
        value={empty ? '' : String(value)}
        onChange={(input) => {
          setEmpty(input === '');
          const number = Number(input);
          if (input && Number.isInteger(number) && number >= min && number <= max) onChange(number);
        }}
      />
    </label>
  );
}

type Choice<T extends string> = [T, string];

export function RuleFields({ rule, onChange, onOpenRegexGuide }: {
  rule: RenameRule;
  onChange: (value: RenameRule) => void;
  onOpenRegexGuide?: () => void;
}) {
  const findHint = useId();
  const text = (label: string, value: string, set: (value: string) => void, type = 'text', describedBy?: string) => (
    <label className="br-field" style={{ display: 'contents' }}>
      <span className="br-field__label">{label}</span>
      <TextInput type={type} aria-label={label} aria-describedby={describedBy} value={value} onChange={set} />
    </label>
  );
  function select<T extends string>(label: string, value: T, options: Choice<T>[], set: (value: T) => void) {
    return (
      <label className="br-field" style={{ display: 'contents' }}>
        <span className="br-field__label">{label}</span>
        <Select
          aria-label={label}
          value={value}
          options={options.map(([id, name]) => ({ value: id, label: name }))}
          onChange={(next) => {
            const found = options.find(([id]) => id === next);
            if (found) set(found[0]);
          }}
        />
      </label>
    );
  }
  const integer = (label: string, value: number, min: number, set: (value: number) => void, max?: number) => (
    <IntegerInput key={label} label={label} value={value} min={min} max={max} onChange={set} />
  );
  const toggle = (label: string, checked: boolean, set: (value: boolean) => void) => (
    <div className="br-fields__full">
      <ToggleSwitch label={label} checked={checked} onChange={set} />
    </div>
  );
  const positions: Choice<Side>[] = [
    ['prefix', t('앞')],
    ['suffix', t('뒤')],
  ];
  let fields: ReactNode;
  switch (rule.type) {
    case 'date':
    case 'fixedDate':
      fields = (
        <>
          {rule.type === 'date'
            ? select(
                t('기준'),
                rule.source,
                [
                  ['today', t('오늘')],
                  ['modified', t('파일 수정일')],
                  ['created', t('파일 생성일')],
                  ['exif', t('사진 촬영일')],
                ],
                (source) => onChange({ ...rule, source }),
              )
            : text(t('날짜'), rule.date, (date) => onChange({ ...rule, date }), 'date')}
          {text(t('형식'), rule.format, (format) => onChange({ ...rule, format }))}
          {select(t('위치'), rule.side, positions, (side) => onChange({ ...rule, side }))}
          {text(t('구분자'), rule.separator, (separator) => onChange({ ...rule, separator }))}
        </>
      );
      break;
    case 'sequence':
      fields = (
        <>
          {integer(t('시작'), rule.start, 0, (start) => onChange({ ...rule, start }))}
          {integer(t('간격'), rule.step, 1, (step) => onChange({ ...rule, step }))}
          {integer(t('자릿수'), rule.width, 1, (width) => onChange({ ...rule, width }), 9)}
          {select(t('위치'), rule.position, [...positions, ['replace', t('이름 대신')]], (position) =>
            onChange({ ...rule, position }),
          )}
          {rule.position !== 'replace' &&
            text(t('구분자'), rule.separator, (separator) => onChange({ ...rule, separator }))}
        </>
      );
      break;
    case 'replace':
      fields = (
        <>
          {text(t('찾을 말'), rule.find, (find) => onChange({ ...rule, find }), 'text', rule.find ? undefined : findHint)}
          {!rule.find && (
            <span className="br-fields__full br-hint" id={findHint} role="status">{t('찾을 말을 적어 주세요')}</span>
          )}
          {text(t('바꿀 말'), rule.replacement, (replacement) => onChange({ ...rule, replacement }))}
          {select(
            t('범위'),
            rule.match,
            [
              ['all', t('모두')],
              ['first', t('처음 하나')],
            ],
            (match) => onChange({ ...rule, match }),
          )}
          <div className="br-fields__full app-regex-toggle">
            <ToggleSwitch label={t('정규식')} checked={rule.regex} onChange={(regex) => onChange({ ...rule, regex })} />
            {onOpenRegexGuide && <Button size="sm" onClick={onOpenRegexGuide}>{t('정규식 예시')}</Button>}
          </div>
          {toggle(t('대소문자 구분'), rule.caseSensitive, (caseSensitive) =>
            onChange({ ...rule, caseSensitive }),
          )}
        </>
      );
      break;
    case 'insert':
      fields = (
        <>
          {select(
            t('방법'),
            rule.position,
            [
              ['front', t('앞에 넣기')],
              ['back', t('뒤에 넣기')],
              ['index', t('중간에 넣기')],
            ],
            (position) => onChange({ ...rule, position }),
          )}
          {rule.position === 'index' &&
            integer(t('위치'), rule.index + 1, 1, (n) => onChange({ ...rule, index: n - 1 }))}
          {text(t('넣을 글자'), rule.text, (value) => onChange({ ...rule, text: value }))}
        </>
      );
      break;
    case 'remove':
      fields = (
        <>
          {integer(t('위치'), rule.index + 1, 1, (n) => onChange({ ...rule, index: n - 1 }))}
          {integer(t('글자 수'), rule.count, 0, (count) => onChange({ ...rule, count }))}
        </>
      );
      break;
    case 'trimEnd':
      fields = integer(t('글자 수'), rule.count, 0, (count) => onChange({ ...rule, count }));
      break;
    case 'replaceAllName':
      fields = text(t('바뀔 이름'), rule.text, (value) => onChange({ ...rule, text: value }));
      break;
    case 'whitespace':
      fields = (
        <>
          {text(t('바꿀 말'), rule.replacement, (replacement) => onChange({ ...rule, replacement }))}
          {toggle(t('양끝 공백 제거'), rule.trimEdges, (trimEdges) => onChange({ ...rule, trimEdges }))}
        </>
      );
      break;
    case 'mapChars':
      fields = (
        <>
          {text(t('찾을 말'), rule.characters, (characters) => onChange({ ...rule, characters }))}
          {text(t('바꿀 말'), rule.replacement, (replacement) => onChange({ ...rule, replacement }))}
        </>
      );
      break;
    case 'letterCase':
      fields = select(
        t('방법'),
        rule.style,
        [
          ['lower', t('모두 소문자')],
          ['upper', t('모두 대문자')],
          ['title', t('단어 첫 글자만 대문자')],
        ],
        (style) => onChange({ ...rule, style }),
      );
      break;
    case 'extension':
      fields = select(
        t('방법'),
        rule.action,
        [
          ['lower', t('소문자로')],
          ['upper', t('대문자로')],
        ],
        (action) => onChange({ ...rule, action }),
      );
      break;
    case 'extensionSet':
      fields = text(t('새 확장자'), rule.value, (value) => onChange({ ...rule, value }));
      break;
    case 'removeParentheses':
    case 'normalizeNfc':
      return null;
  }
  return <div className="rule-fields br-fields">{fields}</div>;
}
