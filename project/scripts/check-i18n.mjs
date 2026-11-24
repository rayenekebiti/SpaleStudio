import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import MagicString from 'magic-string';
import { analyse, applyEdits, candidateStrings, cookJsxText, parse, translatable } from './i18n/messages.mjs';
import { formatToMessage, nativeCandidates } from './i18n/native.mjs';
import { sourceFiles, relative } from './i18n/files.mjs';
import { coldStartFiles, i18nPlugin } from './i18n/vite-plugin.mjs';
import { localeFiles, readLocale } from './i18n/catalog.mjs';

const FILE = 'D:/x/src/renderer/components/demo/Demo.tsx';
const run = (code, file = FILE) => {
  const result = analyse(file, code);
  const out = applyEdits(code, result.edits, MagicString).toString();
  assert.deepEqual(parse(file, out).parseDiagnostics, [], out);
  return { out, texts: result.messages.map((m) => m.text), used: [...result.used], result };
};
const component = (jsx) => `export function Demo(p: any) { return ${jsx}; }`;

test('plain text becomes one message and keeps the spaces around it', () => {
  const { out, texts } = run(component('<button><Icon /> Save all</button>'));
  assert.deepEqual(texts, ['Save all']);
  assert.match(out, /<Icon \/>\{" "\}\{__i18nText\("Save all"\)\}<\/button>/);
});

test('text mixed with values is one message with numbered places', () => {
  const { texts, out } = run(component('<p>Delete {p.name} from {p.count} device{p.count === 1 ? "" : "s"}?</p>'));
  assert.deepEqual(texts, ['Delete {0} from {1} device{2}?']);
  assert.match(out, /__i18nNode\("Delete \{0\} from \{1\} device\{2\}\?", p\.name, p\.count, p\.count === 1 \? "" : "s"\)/);
});

test('an inline element is a place in the sentence and keeps its own message', () => {
  const { texts } = run(component('<p>Press <b>the button</b> to begin.</p>'));
  assert.deepEqual(texts, ['Press {0} to begin.', 'the button']);
});

test('a block element splits the text around it', () => {
  const { texts } = run(component('<div>Before it<div>Inside it</div>After it</div>'));
  assert.deepEqual(texts, ['Before it', 'After it', 'Inside it']);
});

test('code, style and key names are left alone', () => {
  const { texts } = run(component('<p><code>npm install</code><kbd>Ctrl+K</kbd><style>{`.a { color: red }`}</style></p>'));
  assert.deepEqual(texts, []);
});

test('attributes a person reads are messages, the others are not', () => {
  const { texts } = run(component('<input className="big box" title="Close it" placeholder={p.on ? "Type here" : "Not now"} aria-label={`Remove ${p.name}`} />'));
  assert.deepEqual(texts, ['Close it', 'Type here', 'Not now', 'Remove {0}']);
});

test('choices, fallbacks and joined strings are followed to their texts', () => {
  const { texts } = run(component('<b>{p.a ? "Open it" : p.b || "Nothing yet"}{"Found " + p.n + " files"}</b>'));
  assert.ok(['Open it', 'Nothing yet', 'Found {0} files'].every((t) => texts.join('|').includes(t)), texts.join('|'));
});

test('a value on screen is looked up, a person\'s own words are not', () => {
  const { out } = run(component('<b>{p.item.label}</b>'));
  assert.match(out, /__i18nPattern\(p\.item\.label\)/);
  assert.match(run(component('<b>{p.file.name}</b>')).out, /<b>\{p\.file\.name\}<\/b>/);
  assert.match(run(component('<b>{p.children}</b>')).out, /<b>\{p\.children\}<\/b>/);
});

test('toasts and dialogs translate their words, not their kinds or their defaults', () => {
  const { out, texts } = run('export function f(a: any, ok: boolean) { addToast(ok ? "success" : "error", `Could not save ${a.path}`); w.showInputDialog("Rename", "New name", a.current); }');
  assert.deepEqual(texts, ['Could not save {0}', 'Rename', 'New name']);
  assert.match(out, /ok \? "success" : "error"/);
  assert.match(out, /, a\.current\)/);
});

test('comparisons, switch labels and plain data keep their English', () => {
  const { out, texts } = run('export const LABELS = { open: "Open it" }; export function f(x: string) { if (x === "Open it") return 1; switch (x) { case "Close it": return 2; } return 3; }');
  assert.deepEqual(texts, []);
  assert.doesNotMatch(out, /__i18n/);
});

test('a label composed inside a component file is translated where it is made', () => {
  assert.deepEqual(run('export function f(n: string) { const title = `Open ${n} here`; return { label: `Close ${n} now`, title }; }').texts, ['Open {0} here', 'Close {0} now']);
  assert.deepEqual(run('export function f(n: string) { return { label: `Close ${n} now` }; }', 'D:/x/src/renderer/lib/demo.ts').texts, []);
});

test('a component with text follows the language, a helper does not', () => {
  assert.match(run(component('<b>Hello there</b>')).out, /function Demo\(p: any\) \{__i18nUse\(\);/);
  assert.match(run('export const Demo = memo(({ a }: any) => <b title="Hello there">{a.label}</b>);').out, /=> \{__i18nUse\(\);return \(<b/);
  assert.doesNotMatch(run('export function demo() { addToast("error", "Hello there"); }').out, /__i18nUse/);
});

test('a memo that makes text is made again when the language changes', () => {
  assert.match(run('export function Demo(p: any) { const x = useMemo(() => <b>Hello there</b>, [p.a]); return x; }').out, /\[p\.a, __i18nVersion\(\)\]/);
  assert.match(run('export function Demo() { const x = useMemo(() => <b>Hello there</b>, []); return x; }').out, /\[__i18nVersion\(\)\]/);
  assert.match(run('export function Demo(p: any) { const go = useCallback(() => { addToast("error", "Hello there"); }, [p.a]); return <b onClick={go} />; }').out, /, \[p\.a\]\)/);
});

test('dates and numbers follow the language', () => {
  const { out } = run('export function f(d: Date) { return [d.toLocaleString(), d.toLocaleDateString(undefined, {}), d.toLocaleTimeString("en-US"), new Intl.NumberFormat().format(1)]; }');
  assert.equal(out.match(/__i18nLocale\(/g).length, 4);
  assert.match(out, /__i18nLocale\("en-US"\)/);
});

test('a word with two meanings is kept apart by its file', () => {
  const code = component('<option>Block</option>');
  assert.deepEqual(run(code, 'D:/x/src/renderer/components/modals/SettingsModal.tsx').texts, ['Block##cursor']);
  assert.deepEqual(run(code).texts, ['Block']);
});

test('JSX whitespace and entities read as they do on screen', () => {
  assert.equal(cookJsxText('\n   One &amp; two\n   three\n  '), 'One & two three');
  assert.equal(cookJsxText(' a '), ' a ');
  assert.throws(() => cookJsxText('&nosuchthing;'));
});

test('what is not a sentence is not a message', () => {
  for (const no of ['', '42', 's', 'Ctrl+Shift+K', 'https://example.com', 'a_b', 'var(--x)', '--flag', '{0} / {1}']) assert.equal(translatable(no), false, no);
  for (const yes of ['Save', 'agents running', '{0} files', 'GitHub']) assert.equal(translatable(yes), true, yes);
});

test('native formats become numbered places', () => {
  assert.deepEqual(formatToMessage('Could not open {path}: {e:?} {{x}}'), { text: 'Could not open {0}: {1} {x}', args: 2 });
  const found = nativeCandidates('fn f() -> Result<(), String> { logline("Not shown to anybody here"); let c = \'"\'; Err(format!("Could not open {p} now.")) }\n#[cfg(test)]\nmod tests { fn x() { let s = "Only in a test here."; } }');
  assert.deepEqual(found.map((f) => f.text), ['Could not open {0} now.']);
});

test('every source file still parses after the change and nothing is said twice', () => {
  let edited = 0;
  for (const file of sourceFiles()) {
    const code = fs.readFileSync(file, 'utf8');
    const result = analyse(file, code);
    candidateStrings(result, file);
    if (!result.edits.length) continue;
    const out = applyEdits(code, result.edits, MagicString).toString();
    const broken = parse(file, out).parseDiagnostics;
    assert.equal(broken.length, 0, `${relative(file)}: ${broken[0]?.messageText}`);
    assert.doesNotMatch(out, /__i18n(Text|Node)\(__i18n/, relative(file));
    edited += 1;
  }
  assert.ok(edited > 300, String(edited));
});

test('the cold start and the workspace split the locale between them', () => {
  const cold = [...coldStartFiles()].map((f) => relative(f));
  assert.ok(cold.includes('src/renderer/DesktopBootstrap.tsx'));
  assert.ok(!cold.includes('src/renderer/App.tsx'));
  const plugin = i18nPlugin();
  for (const { file } of localeFiles()) {
    const load = (part) => JSON.parse(plugin.load.call({}, `${file}?part=${part}`));
    const whole = readLocale(file);
    assert.deepEqual(load('head'), { name: whole.name, english: whole.english });
    const core = Object.keys(load('core'));
    const workspace = Object.keys(load('workspace'));
    assert.equal(core.length + workspace.length, Object.keys(whole.messages).length);
    assert.ok(core.length > 50 && workspace.length > core.length);
    assert.ok(!core.some((text) => workspace.includes(text)));
  }
});
