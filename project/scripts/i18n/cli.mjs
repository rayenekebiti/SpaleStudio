import fs from 'node:fs';
import path from 'node:path';
import { collect, localeFiles, notVisible, placeholders, readLocale } from './catalog.mjs';
import { LOCALES, REPO, relative } from './files.mjs';

const NATIVE_LOCALES = path.join(REPO, 'src-tauri/locales');
const NATIVE_DRAWN = /^src-tauri\/src\/lapse\.rs$/;
const [command, ...args] = process.argv.slice(2);
const flag = (name) => { const at = args.indexOf(name); return at >= 0 ? args[at + 1] : undefined; };

function missingFor(messages, entries, hidden) {
  return [...entries.values()].filter((e) => !Object.hasOwn(messages, e.text) && (e.kind === 'ui' || !hidden.has(e.text)));
}

function nativeSources(entries) {
  return [...entries.values()].filter((e) => e.context === 'native' || e.nativeText || (e.kind === 'native' && e.files.some((f) => NATIVE_DRAWN.test(f)))).map((e) => e.text);
}

function nativePack(locale, entries) {
  const { name, english, danger = [], messages } = readLocale(locale.file);
  const wanted = nativeSources(entries).filter((text) => Object.hasOwn(messages, text)).sort();
  return `${JSON.stringify({ name, english, danger, messages: Object.fromEntries(wanted.map((text) => [text, messages[text]])) }, null, 1)}\n`;
}

function extract() {
  const entries = collect();
  const hidden = notVisible();
  const out = flag('--out') ?? path.join(REPO, 'dist/i18n');
  fs.mkdirSync(out, { recursive: true });
  for (const locale of localeFiles()) {
    const { messages } = readLocale(locale.file);
    const missing = missingFor(messages, entries, hidden).map((e) => ({ text: e.text, kind: e.kind, context: e.context, file: e.files[0] }));
    const file = path.join(out, `${locale.code}.missing.json`);
    fs.writeFileSync(file, `${JSON.stringify(missing, null, 1)}\n`);
    console.log(`${locale.code}: ${missing.length} text(s) to translate, written to ${file}`);
  }
}

function writeNative() {
  const entries = collect();
  fs.mkdirSync(NATIVE_LOCALES, { recursive: true });
  for (const locale of localeFiles()) {
    const file = path.join(NATIVE_LOCALES, `${locale.code}.json`);
    fs.writeFileSync(file, nativePack(locale, entries));
    console.log(`${locale.code}: ${relative(file)}`);
  }
}

function prune() {
  const entries = collect();
  for (const locale of localeFiles()) {
    const pack = readLocale(locale.file);
    const kept = Object.entries(pack.messages).filter(([text]) => entries.has(text));
    const removed = Object.keys(pack.messages).length - kept.length;
    if (removed) fs.writeFileSync(locale.file, `${JSON.stringify({ ...pack, messages: Object.fromEntries(kept) }, null, 1)}\n`);
    console.log(`${locale.code}: ${removed} unused text(s) removed`);
  }
}

function check() {
  const entries = collect();
  const hidden = notVisible();
  const problems = [];
  const notes = [];
  const locales = localeFiles();
  if (!locales.length) problems.push(`no locale in ${relative(LOCALES)}`);
  for (const locale of locales) {
    const pack = readLocale(locale.file);
    if (!pack.name || !pack.english) problems.push(`${locale.code}: name and english are required`);
    const missing = missingFor(pack.messages, entries, hidden);
    const ui = missing.filter((e) => e.kind === 'ui');
    for (const e of ui.slice(0, 25)) problems.push(`${locale.code}: not translated: ${JSON.stringify(e.text)} (${e.files[0]})`);
    if (ui.length > 25) problems.push(`${locale.code}: and ${ui.length - 25} more`);
    if (missing.length > ui.length) notes.push(`${locale.code}: ${missing.length - ui.length} other candidate text(s) not looked at yet (npm run i18n:extract)`);
    for (const [source, shown] of Object.entries(pack.messages)) {
      if (typeof shown !== 'string' || !shown.trim()) { problems.push(`${locale.code}: empty translation of ${JSON.stringify(source)}`); continue; }
      const have = new Set(placeholders(source));
      for (const p of placeholders(shown)) if (!have.has(p)) problems.push(`${locale.code}: {${p}} is not in ${JSON.stringify(source)}`);
    }
    const unused = Object.keys(pack.messages).filter((text) => !entries.has(text)).length;
    if (unused) notes.push(`${locale.code}: ${unused} unused text(s) (npm run i18n:prune)`);
    const native = path.join(NATIVE_LOCALES, `${locale.code}.json`);
    if (!fs.existsSync(native) || fs.readFileSync(native, 'utf8').replace(/\r\n/g, '\n') !== nativePack(locale, entries)) problems.push(`${locale.code}: ${relative(native)} is out of date (npm run i18n:native)`);
  }
  notes.forEach((n) => console.log(n));
  if (problems.length) {
    console.error(problems.join('\n'));
    process.exit(1);
  }
  console.log(`i18n: ${locales.length} language(s) beside English, ${entries.size} text(s), nothing missing`);
}

const commands = { extract, native: writeNative, prune, check };
if (!commands[command]) {
  console.error(`Usage: node scripts/i18n/cli.mjs ${Object.keys(commands).join(' | ')}`);
  process.exit(1);
}
commands[command]();
