import { useSyncExternalStore } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { LANGUAGE_PREFERENCES, type AppError, type Language } from './types';
import messages from './locales/messages.json';

export type Locale = Exclude<Language, 'system'>;
type Translation = [string, string, string]; // [en, zh-CN, ja]; Korean is the key.

const dictionary = messages as unknown as Record<string, Translation>;
const listeners = new Set<() => void>();
const CACHE_KEY = 'renamebox.language';

let preference: Language = 'system';
let systemLocale: string | undefined;
let locale: Locale = resolveLocale('system');

export function resolveLocale(
  value: Language,
  languages: readonly string[] = typeof navigator !== 'undefined' ? navigator.languages : ['ko'],
): Locale {
  if (value !== 'system') return value;
  const primary = (languages[0] ?? 'en').toLowerCase().split(/[-_]/)[0];
  return primary === 'ko' || primary === 'zh' || primary === 'ja' ? primary : 'en';
}

export function getLocale(): Locale {
  return locale;
}

export function getLanguagePreference(): Language {
  return preference;
}

export function useLocale(): Locale {
  return useSyncExternalStore(
    (notify) => {
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
    getLocale,
    getLocale,
  );
}

export function applyLanguage(value: Language): void {
  preference = LANGUAGE_PREFERENCES.includes(value) ? value : 'system';
  const next = resolveLocale(
    preference,
    systemLocale
      ? [systemLocale]
      : typeof navigator !== 'undefined'
        ? navigator.languages
        : ['ko'],
  );
  if (typeof document !== 'undefined') {
    document.documentElement.lang = next === 'zh' ? 'zh-CN' : next;
  }
  try {
    localStorage.setItem(CACHE_KEY, preference);
  } catch {
    /* Settings remain the source of truth. */
  }
  if (next !== locale) {
    locale = next;
    listeners.forEach((notify) => notify());
  }
  if (typeof document !== 'undefined') {
    document.title = t('리네임박스');
  }
}

export async function initializeLanguage(): Promise<void> {
  try {
    if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
      systemLocale = await invoke<string>('get_system_locale');
    }
  } catch {
    /* Fall back to browser locale. */
  }
  let cached: Language = 'system';
  try {
    const saved = localStorage.getItem(CACHE_KEY);
    if (LANGUAGE_PREFERENCES.includes(saved as Language)) {
      cached = saved as Language;
    }
  } catch {
    /* Storage optional. */
  }
  applyLanguage(cached);
  if (typeof window !== 'undefined') {
    window.addEventListener('languagechange', () => {
      void (async () => {
        if ('__TAURI_INTERNALS__' in window) {
          try {
            systemLocale = await invoke<string>('get_system_locale');
          } catch {
            /* Keep previous OS locale. */
          }
        }
        applyLanguage(preference);
      })();
    });
  }
}

/** Translate application-owned UI copy only; never pass user filenames or custom preset names. */
export function t(key: string, ...values: unknown[]): string {
  const entry = Object.prototype.hasOwnProperty.call(dictionary, key) ? dictionary[key] : undefined;
  const translated =
    locale === 'ko' || !entry ? key : entry[locale === 'en' ? 0 : locale === 'zh' ? 1 : 2];
  return translated.replace(/\{(\d+)\}/g, (token, index: string) => {
    const n = Number(index);
    return n < values.length ? String(values[n]) : token;
  });
}

export function translateAppError(err: AppError): string {
  switch (err.code) {
    case 'invalidCapture':
      return t('{0}번에 해당하는 묶음이 없습니다.', err.params.group ?? '?');
    case 'invalidRule':
      if (err.params.reason === 'emptyFind') {
        return t('찾을 말을 적어 주세요');
      }
      return t('정규식이 올바르지 않습니다. 괄호나 기호의 짝을 확인하세요.');
    case 'stalePlan':
      return t('목록이나 파일 상태가 바뀌었습니다. 미리보기를 다시 확인해 주세요.');
    case 'busy':
      return t('이미 이름 변경 작업이 진행 중입니다.');
    case 'conflict':
      return t('충돌이 남아 있어 실행할 수 없습니다.');
    case 'journalUnavailable':
      return t('되돌리기 기록을 저장할 수 없어 실행을 중단했습니다.');
    case 'recoveryRequired':
      return t('마무리되지 않은 이전 작업을 먼저 복구해 주세요.');
    case 'forbidden':
      return t('허용되지 않은 경로이거나 폴더 접근 권한이 없습니다.');
    case 'notFound':
      return t('파일을 찾을 수 없습니다.');
    case 'invalidInput':
      return t('입력값이 올바르지 않습니다.');
    case 'io':
    default:
      return t('파일 이름을 바꿀 수 없습니다. 파일을 닫거나 폴더 권한을 확인하세요.');
  }
}
