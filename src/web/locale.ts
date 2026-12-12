import { activateLanguage, isLanguage, registerLanguages, registerMessages, resolveLanguage, SYSTEM_LANGUAGE, type LanguageInfo, type Messages } from '../renderer/lib/i18n-runtime';

// The page speaks the language SpaleStudio speaks on that computer. Until it has said which, the page uses the one it
// used last time, else the browser's.

type LocaleHead = { name: string; english: string };
const LANGUAGE_STORE = 'spale.web.language';
const codeOf = (path: string): string => /([^/]+)\.json$/.exec(path)?.[1] ?? '';

const heads = import.meta.glob<LocaleHead>('../renderer/locales/*.json', { query: '?part=head', import: 'default', eager: true });
// Only the texts the page can show (see webLocale in vite.renderer.config.ts), not the whole app's.
const packs = import.meta.glob<Messages>('../renderer/locales/*.json', { query: '?part=web', import: 'default' });

registerLanguages(Object.entries(heads).map(([path, head]): LanguageInfo => ({ code: codeOf(path), name: head.name, english: head.english })));
const packByCode = new Map(Object.entries(packs).map(([path, read]) => [codeOf(path), read]));
void registerMessages(async (code) => packByCode.get(code)?.());

export function startLanguage(): Promise<boolean> {
  let kept: string | null = null;
  try { kept = localStorage.getItem(LANGUAGE_STORE); } catch { kept = null; }
  return activateLanguage(resolveLanguage(kept && isLanguage(kept) ? kept : SYSTEM_LANGUAGE));
}

export function followLanguage(active: unknown): void {
  if (typeof active !== 'string' || !isLanguage(active)) return;
  try { localStorage.setItem(LANGUAGE_STORE, active); } catch { /* the next visit starts from the browser's language */ }
  void activateLanguage(active);
}
