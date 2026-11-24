import { registerLanguages, registerMessages, registerStyleText, type LanguageInfo, type Messages } from './i18n-runtime';
import { watchLanguage } from './language';

type LocaleHead = { name: string; english: string };

const codeOf = (path: string): string => /([^/]+)\.json$/.exec(path)?.[1] ?? '';

const heads = import.meta.glob<LocaleHead>('../locales/*.json', { query: '?part=head', import: 'default', eager: true });
const cores = import.meta.glob<Messages>('../locales/*.json', { query: '?part=core', import: 'default' });

registerLanguages(Object.entries(heads).map(([path, head]): LanguageInfo => ({ code: codeOf(path), name: head.name, english: head.english })));

const coreByCode = new Map(Object.entries(cores).map(([path, read]) => [codeOf(path), read]));
void registerMessages(async (code) => coreByCode.get(code)?.());

registerStyleText({
  '--i18n-drop-skill': 'Drop to paste the skill',
  '--i18n-new-bud': 'New Bud',
  '--i18n-swarm-sets': 'The swarm sets this',
  '--i18n-own-tile': 'Let go: a tile of its own',
});

watchLanguage();
