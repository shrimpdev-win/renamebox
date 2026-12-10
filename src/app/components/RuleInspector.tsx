import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { t, useLocale } from '../../lib/i18n';
import type { RenameRule } from '../../lib/types';
import { Button, Icon, Select, ToggleSwitch } from '../../ui';
import { newRule, RuleFields, ruleLabel, ruleTypes, type RuleType } from './ruleFields';
import { RegexGuideDialog } from './RegexGuideDialog';
import { applyRegexExample, type RegexExample } from './regexExamples';

interface Props {
  rules: RenameRule[];
  onChange: (rules: RenameRule[]) => void;
  disabled: boolean;
  guide?: { open: boolean; show: () => void; close: () => void; resume: () => void };
}
type Drag = { id: string; pointer: number; target: string };

function describe(rule: RenameRule): string {
  switch (rule.type) {
    case 'date':
      return (
        t(
          { today: '오늘', modified: '파일 수정일', created: '파일 생성일', exif: '사진 촬영일' }[
            rule.source
          ],
        ) +
        ' · ' +
        rule.format
      );
    case 'fixedDate':
      return rule.date;
    case 'sequence':
      return (
        String(rule.start).padStart(rule.width, '0') +
        ', ' +
        String(rule.start + rule.step).padStart(rule.width, '0')
      );
    case 'replace':
      return rule.find ? rule.find + ' → ' + (rule.replacement || t('지움')) : t('찾을 말을 적어 주세요');
    case 'insert':
    case 'replaceAllName':
      return rule.text;
    case 'trimEnd':
    case 'remove':
      return String(rule.count);
    case 'mapChars':
      return rule.characters + ' → ' + (rule.replacement || t('지움'));
    case 'whitespace':
      return t('공백') + ' → ' + (rule.replacement || t('지움'));
    case 'letterCase':
      return t({ lower: '모두 소문자', upper: '모두 대문자', title: '단어 첫 글자만 대문자' }[rule.style]);
    case 'extension':
      return rule.action === 'lower' ? t('소문자로') : t('대문자로');
    case 'extensionSet':
      return rule.value || t('지움');
    default:
      return '';
  }
}

export function RuleInspector({ rules, onChange, disabled, guide }: Props) {
  useLocale();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [addType, setAddType] = useState<RuleType>('date');
  const [drag, setDrag] = useState<Drag | null>(null);
  const list = useRef<HTMLOListElement>(null);
  const selected = rules.find((rule) => rule.id === selectedId) ?? rules[0];
  const dragging = drag !== null;

  useEffect(() => {
    if (!dragging) return;
    const cancel = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setDrag(null);
      }
    };
    window.addEventListener('keydown', cancel);
    return () => window.removeEventListener('keydown', cancel);
  }, [dragging]);

  function changeRule(next: RenameRule) {
    if (!disabled) onChange(rules.map((rule) => (rule.id === next.id ? next : rule)));
  }

  function reorder(id: string, targetIndex: number) {
    const index = rules.findIndex((rule) => rule.id === id);
    if (disabled || index < 0 || targetIndex < 0 || index === targetIndex || targetIndex >= rules.length)
      return;
    const ordered = rules.slice();
    ordered.splice(targetIndex, 0, ordered.splice(index, 1)[0]);
    onChange(ordered);
    setSelectedId(id);
  }

  function remove(id: string) {
    if (disabled) return;
    const index = rules.findIndex((rule) => rule.id === id);
    const remaining = rules.filter((rule) => rule.id !== id);
    setSelectedId(remaining[Math.min(index, remaining.length - 1)]?.id ?? null);
    onChange(remaining);
  }

  function shortcut(event: KeyboardEvent<HTMLElement>) {
    if (disabled || guide?.open || event.nativeEvent.isComposing || !selected) return;
    const target = event.target as HTMLElement;
    if (target.closest('input:not([type=checkbox]),select,textarea,[contenteditable=true]')) return;
    const id = target.closest<HTMLElement>('[data-rule-id]')?.dataset.ruleId ?? selected.id;
    const index = rules.findIndex((rule) => rule.id === id);
    if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.preventDefault();
      event.stopPropagation();
      reorder(id, index + (event.key === 'ArrowUp' ? -1 : 1));
    } else if (event.key === 'Delete') {
      event.preventDefault();
      event.stopPropagation();
      remove(id);
    }
  }

  function startDrag(event: PointerEvent<HTMLButtonElement>, id: string) {
    if (disabled || rules.length < 2 || !event.isPrimary || event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    setSelectedId(id);
    setDrag({ id, target: id, pointer: event.pointerId });
  }

  function rowAtPointer(event: PointerEvent<HTMLButtonElement>): string | undefined {
    const nodes = list.current?.children;
    if (!nodes?.length) return;
    const area = list.current!.getBoundingClientRect();
    if (event.clientX < area.left || event.clientX > area.right) return;
    for (const row of Array.from(nodes)) {
      if (event.clientY < row.getBoundingClientRect().bottom) return (row as HTMLElement).dataset.ruleId;
    }
    return (nodes[nodes.length - 1] as HTMLElement).dataset.ruleId;
  }

  function finishDrag(event: PointerEvent<HTMLButtonElement>) {
    if (!drag || drag.pointer !== event.pointerId) return;
    const id = rowAtPointer(event);
    setDrag(null);
    if (id)
      reorder(
        drag.id,
        rules.findIndex((rule) => rule.id === id),
      );
  }

  function add() {
    if (disabled || rules.length >= 64) return;
    const next = newRule(addType);
    onChange([...rules, next]);
    setSelectedId(next.id);
  }

  const replaceSelected = selected?.type === 'replace';
  const atLimit = !replaceSelected && rules.length >= 64;
  function applyExample(example: RegexExample) {
    if (!guide || disabled || atLimit) return;
    const next = applyRegexExample(example, replaceSelected ? selected.id : crypto.randomUUID());
    if (replaceSelected) changeRule(next);
    else onChange([...rules, next]);
    setSelectedId(next.id);
    guide.resume();
    guide.close();
  }

  return (
    <section className="rule-inspector" aria-label={t('규칙')} onKeyDown={shortcut}>
      <h2 className="br-section__title">{t('규칙')}</h2>
      {rules.length === 0 && <p className="br-hint">{t('규칙이 없습니다. 아래에서 더하세요.')}</p>}
      <ol
        className="rule-list"
        style={{ listStyle: 'none', padding: 0, margin: 0 }}
        ref={list}
        aria-label={t('규칙')}
      >
        {rules.map((rule, index) => {
          const label = ruleLabel(rule.type);
          const active = selected?.id === rule.id;
          const summary = rule.enabled ? describe(rule) : t('꺼짐');
          return (
            <li
              key={rule.id}
              data-rule-id={rule.id}
              data-selected={active}
              data-enabled={rule.enabled}
              data-dragging={drag?.id === rule.id}
              data-drop={drag?.target === rule.id && drag.id !== rule.id}
              className="br-rule"
            >
              <button
                type="button"
                className="br-grip"
                aria-label={t('규칙이나 줄의 순서 바꾸기')}
                disabled={disabled || rules.length < 2}
                style={{ touchAction: 'none' }}
                onPointerDown={(e) => startDrag(e, rule.id)}
                onPointerMove={(e) => {
                  if (!drag || drag.pointer !== e.pointerId) return;
                  const target = rowAtPointer(e);
                  if (target && target !== drag.target) setDrag({ ...drag, target });
                }}
                onPointerUp={finishDrag}
                onPointerCancel={() => setDrag(null)}
                onLostPointerCapture={() => setDrag(null)}
              >
                <Icon name="grip" size={14} />
              </button>
              <ToggleSwitch
                checked={rule.enabled}
                disabled={disabled}
                aria-label={t('{0} 켜기', label)}
                onChange={(enabled) => changeRule({ ...rule, enabled })}
              />
              <button
                type="button"
                className="br-rule__main"
                aria-pressed={active}
                onClick={() => setSelectedId(rule.id)}
              >
                <strong className="br-rule__name">{label}</strong>
                {summary && <small className="br-rule__summary">{summary}</small>}
              </button>
              <Button
                variant="subtle"
                size="sm"
                icon="arrowUp"
                aria-label={t('{0} 위로', label)}
                disabled={disabled || index === 0}
                onClick={() => reorder(rule.id, index - 1)}
              />
              <Button
                variant="subtle"
                size="sm"
                icon="arrowDown"
                aria-label={t('{0} 아래로', label)}
                disabled={disabled || index === rules.length - 1}
                onClick={() => reorder(rule.id, index + 1)}
              />
            </li>
          );
        })}
      </ol>
      <div className="rule-add br-actions">
        <Select
          value={addType}
          disabled={disabled}
          aria-label={t('규칙 더하기')}
          options={ruleTypes.map((type) => ({ value: type, label: ruleLabel(type) }))}
          onChange={(type) => {
            const choice = ruleTypes.find((value) => value === type);
            if (choice) setAddType(choice);
          }}
        />
        <Button icon="plus" size="sm" disabled={disabled || rules.length >= 64} onClick={add}>
          {t('규칙 더하기')}
        </Button>
      </div>
      {selected && (
        <fieldset className="rule-editor br-card" disabled={disabled}>
          <legend className="br-card__title">{t('{0} 설정', ruleLabel(selected.type))}</legend>
          <RuleFields key={selected.id} rule={selected} onChange={changeRule} onOpenRegexGuide={guide?.show} />
          <Button
            variant="subtle"
            size="sm"
            icon="trash"
            disabled={disabled}
            onClick={() => remove(selected.id)}
          >
            {t('이 규칙 지우기')}
          </Button>
        </fieldset>
      )}
      {guide?.open && <RegexGuideDialog onClose={guide.close} onApply={applyExample} busy={disabled} atLimit={atLimit} />}
    </section>
  );
}
