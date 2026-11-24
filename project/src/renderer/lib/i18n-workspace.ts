import { registerMessages, type Messages } from './i18n-runtime';

const parts = import.meta.glob<Messages>('../locales/*.json', { query: '?part=workspace', import: 'default' });
const byCode = new Map(Object.entries(parts).map(([path, read]) => [/([^/]+)\.json$/.exec(path)?.[1] ?? '', read]));

const ready = registerMessages(async (code) => byCode.get(code)?.());

export const workspaceLanguageReady = (): Promise<void> => ready;
