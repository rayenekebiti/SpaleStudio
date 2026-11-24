import fs from 'node:fs';
import path from 'node:path';
import { analyse, candidateStrings } from './messages.mjs';
import { nativeCandidates } from './native.mjs';
import { LOCALES, REPO, nativeFiles, relative, sourceFiles } from './files.mjs';

const AGENT_FACING_SOURCE = /(lib\/automation|automation-contract|lib\/launch-metrics|lib\/swarm\/(prompts|skills|helper-raw|helper-text|debug-log|memory-keeper)|shared\/agent-prompt\.ts|files\/code-assist\.ts|file-icons|sanitize-html|XmlLayoutRenderer|lifecycle-journal|ipc-channels|PowerPointViewer|routines\/worlds\/marks|SwarmMarks|launch-trace|lib\/terminal-diagnostics|stall-log|sentry|startup-metrics|chat-highlight|terminal-themes)/;
const AGENT_FACING_NATIVE = /\/(automation[a-z_]*|i18n|agent_bridge|memmcp|relay_[a-z_]+|agentbus|prompt_guard|telemetry[a-z_]*|diagnostic_[a-z_]+|sentry_transport|machine_profile|terminal_diagnostics|external_agents)\.rs$/;
const TEXT_CONTEXT = /^(prop (label|title|text|hint|detail|description|desc|tooltip|message|body|note|blurb|tagline|word|what|means|reason|heading|summary|placeholder|caption|confirmLabel|actionLabel|shortLabel|short|doing|done|failed|starting|running|waiting|stopped|review|empty|help|sub|subtitle|line|role|brief|risk|action|instructions|installNote|state|status|category|group|scope|tip|why|says|name)|attr .*|return|const .*|array in .*|toggle\(\)|row\(\)|setError\(\)|flashStatus\(\)|fail\(\)|text\(\)|push\(\)|ArrowFunction|JsxExpression|ConditionalExpression|BinaryExpression)$/;
const CODE_PROPERTY = /^(import|prop (id|color|icon|cursor|background|border|padding|margin|selectionBackground|shortcut|gridTemplate.*|transform.*|box.*|font.*|command|cmd|args|install.*Template|.*Template|installCmd|lang|errorType|content|animation|filter|transition))/;
const CODE_CALL = /^(import|joinPath|getElementsByTagNameNS|command|attr|swarmDebug|t|isolationLog)\(\)$/;
const CODE_TEXT = /px\b|rgba?\(|var\(--|#[0-9a-f]{6}|=>|\bfunction\b|<\/?[a-z]+|;\s*$|\$\{|cubic-bezier|\bease\b|monospace|sans-serif/;
const COMMAND_TEXT = /^(git|npm|npx|node|cargo|adb|winget|powershell|cmd|bash|echo|cd|wsl|ssh|brew|curl|pip|sudo)\s/;

export function isVisibleCandidate(candidate, file) {
  const text = candidate.text.trim();
  if (AGENT_FACING_SOURCE.test(file)) return false;
  if (!/[A-Za-z]{3}/.test(text.replace(/\{\d+\}/g, '')) || text.length > 1200) return false;
  if (CODE_TEXT.test(text) || COMMAND_TEXT.test(text)) return false;
  if (CODE_PROPERTY.test(candidate.context) || CODE_CALL.test(candidate.context)) return false;
  const words = text.split(/\s+/);
  if (words.length === 1) {
    if (/^[A-Z][a-z]+(…|\.{3}|[.!?])?$/.test(text)) return TEXT_CONTEXT.test(candidate.context) || /^prop /.test(candidate.context);
    return /^[a-z]{3,}(…)?$/.test(text) && /^prop (label|title|text|word|doing|done|state|status|hint|short)$/.test(candidate.context);
  }
  if (/^[a-z0-9_.:/-]+(\s+[a-z0-9_.:/-]+)?$/.test(text) && words.length <= 2 && !TEXT_CONTEXT.test(candidate.context)) return false;
  return !/^(--|-[a-z]|\.|\/|@)/.test(text);
}

function styleMessages() {
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.css')) {
        const css = fs.readFileSync(full, 'utf8');
        for (const m of css.matchAll(/content:\s*var\(--i18n-[a-z0-9-]+,\s*(['"])(.+?)\1\s*\)/g)) out.push({ text: m[2], file: relative(full) });
      }
    }
  };
  walk(path.join(REPO, 'src/renderer'));
  return out;
}

const DATA_FILES = [
  ['src/shared/swarm-permissions.json', new Set(['label', 'group', 'description'])],
  ['src/renderer/components/plugins/catalogue.json', new Set(['summary', 'note', 'title', 'label', 'hint', 'description', 'placeholder', 'help', 'requires', 'setup', 'steps', 'detail', 'category'])],
];

function dataMessages() {
  const out = [];
  for (const [file, keys] of DATA_FILES) {
    const walk = (value, key) => {
      if (typeof value === 'string') { if (keys.has(key) && /[A-Za-z]{3}/.test(value) && !/^https?:/.test(value)) out.push({ text: value.trim(), file, key }); }
      else if (Array.isArray(value)) value.forEach((v) => walk(v, key));
      else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) walk(v, k);
    };
    walk(JSON.parse(fs.readFileSync(path.join(REPO, file), 'utf8')), '');
  }
  const automation = JSON.parse(fs.readFileSync(path.join(REPO, 'src/shared/automation-catalog.json'), 'utf8'));
  for (const operation of automation.operations) if (operation.effect === 'mutate') out.push({ text: operation.description.trim(), file: 'src/shared/automation-catalog.json', key: 'description' });
  return out;
}

export function collect() {
  const entries = new Map();
  const add = (text, kind, file, context, line) => {
    const entry = entries.get(text);
    if (!entry) entries.set(text, { text, kind, files: [file], context, line, nativeText: context === 'native' });
    else {
      if (entry.kind !== 'ui' && kind === 'ui') entry.kind = 'ui';
      if (context === 'native') entry.nativeText = true;
      if (!entry.files.includes(file)) entry.files.push(file);
    }
  };
  for (const file of sourceFiles()) {
    const code = fs.readFileSync(file, 'utf8');
    const result = analyse(file, code);
    const name = relative(file);
    for (const m of result.messages) add(m.text, 'ui', name, m.context, m.line);
    for (const c of candidateStrings(result, file)) {
      if (isVisibleCandidate(c, name)) add(c.text.trim(), 'data', name, `${c.context}${c.fn ? ` in ${c.fn}` : ''}`, c.line);
    }
  }
  for (const text of JSON.parse(fs.readFileSync(path.join(REPO, 'scripts/i18n/composed.json'), 'utf8'))) add(text, 'ui', 'scripts/i18n/composed.json', 'composed at run time', 0);
  for (const text of JSON.parse(fs.readFileSync(path.join(REPO, 'scripts/i18n/composed-native.json'), 'utf8'))) add(text, 'ui', 'scripts/i18n/composed-native.json', 'native', 0);
  const dictionary = fs.readFileSync(path.join(REPO, 'src/renderer/lib/i18n.ts'), 'utf8');
  for (const m of dictionary.matchAll(/'([\w.]+)':\s*\{\s*en:\s*(['"])((?:\\.|(?!\2).)*)\2/g)) add(m[3].replace(/\\(['"])/g, '$1'), 'ui', 'src/renderer/lib/i18n.ts', m[1], 0);
  for (const m of dataMessages()) add(m.text, 'ui', m.file, m.key, 0);
  for (const m of styleMessages()) add(m.text, 'ui', m.file, 'css content', 0);
  for (const file of nativeFiles()) {
    const name = relative(file);
    const source = fs.readFileSync(file, 'utf8');
    for (const m of source.matchAll(/i18n::(?:text|fill)\(\s*"((?:\\.|[^"\\])*)"/g)) add(m[1].replace(/\\(["\\])/g, '$1'), 'ui', name, 'native', 0);
    if (AGENT_FACING_NATIVE.test(file.replace(/\\/g, '/'))) continue;
    for (const c of nativeCandidates(source)) add(c.text, 'native', name, c.context, c.line);
  }
  return entries;
}

export function localeFiles() {
  if (!fs.existsSync(LOCALES)) return [];
  return fs.readdirSync(LOCALES).filter((f) => /^[a-z]{2,3}(-[A-Za-z0-9]+)*\.json$/.test(f)).map((f) => ({ code: f.slice(0, -5), file: path.join(LOCALES, f) }));
}

export function readLocale(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function notVisible() {
  const file = path.join(LOCALES, 'not-visible', 'list.json');
  return new Set(fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : []);
}

export function placeholders(text) {
  return [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]);
}
