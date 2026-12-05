import { useSyncExternalStore } from 'react';
import { DEFAULT_LANGUAGE, SYSTEM_LANGUAGE, activateLanguage, activeLanguage, availableLanguages, isLanguage, resolveLanguage, type LanguageInfo } from './i18n-runtime';

const HINT_KEY = 'spale_lang';
const PENDING_KEY = 'spale_lang_pending';

const read = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

const write = (key: string, value: string | null): void => {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    return;
  }
};

export const isLanguagePreference = (value: unknown): value is string => value === SYSTEM_LANGUAGE || isLanguage(value);

let preference: string = DEFAULT_LANGUAGE;
const listeners = new Set<() => void>();

export const languagePreference = (): string => preference;

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

export function useLanguagePreference(): string {
  return useSyncExternalStore(subscribe, languagePreference, languagePreference);
}

function prefer(next: string): Promise<boolean> {
  preference = next;
  for (const listener of [...listeners]) listener();
  return activateLanguage(resolveLanguage(next));
}

function settle(next: string): Promise<boolean> {
  write(HINT_KEY, next);
  return prefer(next);
}

export async function startLanguage(): Promise<void> {
  const hint = read(HINT_KEY);
  await prefer(isLanguagePreference(hint) ? hint : DEFAULT_LANGUAGE);
}

export async function chooseLanguage(next: string): Promise<boolean> {
  if (!isLanguagePreference(next)) return false;
  const applied = await settle(next);
  try {
    const saved: unknown = await window.spalestudio?.saveSettings?.({ language: next });
    write(PENDING_KEY, saved === true ? null : next);
  } catch {
    write(PENDING_KEY, next);
  }
  return applied;
}

export interface LanguageStatus {
  language: string;
  active: string;
  available: LanguageInfo[];
  system: string;
}

export const languageStatus = (): LanguageStatus => ({ language: preference, active: activeLanguage(), available: availableLanguages(), system: SYSTEM_LANGUAGE });

export async function requestLanguage(wanted: unknown): Promise<LanguageStatus> {
  if (!isLanguagePreference(wanted)) throw new Error(`That language is not available. Use one of: ${[SYSTEM_LANGUAGE, ...availableLanguages().map((l) => l.code)].join(', ')}.`);
  if (!await chooseLanguage(wanted)) throw new Error('The language could not be loaded.');
  return languageStatus();
}

export function hydrateLanguage(saved: unknown): void {
  const pending = read(PENDING_KEY);
  if (isLanguagePreference(pending)) {
    write(PENDING_KEY, null);
    if (pending !== saved) {
      void chooseLanguage(pending);
      return;
    }
  }
  if (isLanguagePreference(saved) && saved !== preference) void settle(saved);
}

export async function adoptLanguage(next: unknown): Promise<void> {
  if (!isLanguagePreference(next)) return;
  write(PENDING_KEY, null);
  if (next === preference) await activateLanguage(resolveLanguage(next));
  else await settle(next);
}

export function watchLanguage(): void {
  window.addEventListener('storage', (event) => {
    if (event.key !== HINT_KEY || event.storageArea !== window.localStorage || !isLanguagePreference(event.newValue)) return;
    if (event.newValue !== preference) void prefer(event.newValue);
  });
  window.spalestudio?.onLanguageChanged?.((change) => { void adoptLanguage(change?.language); });
}
