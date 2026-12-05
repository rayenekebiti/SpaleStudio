import fs from 'node:fs';
import path from 'node:path';
import MagicString from 'magic-string';
import ts from 'typescript';
import { analyse, applyEdits, candidateStrings, parse } from './messages.mjs';
import { isVisibleCandidate, collect } from './catalog.mjs';
import { REPO, RUNTIME, isTranslatedSource, relative } from './files.mjs';

const normal = (p) => p.replace(/\\/g, '/');
const bare = (id) => normal(id).replace(/\?.*$/, '');

const COLD_START = ['src/renderer/main.tsx'].map((p) => path.join(REPO, p));
const WORKSPACE = new Set(['src/renderer/App.tsx', 'src/renderer/FloatingApp.tsx'].map((p) => normal(path.join(REPO, p))));

function resolveImport(from, specifier) {
  let base;
  if (specifier.startsWith('@shared/')) base = path.join(REPO, 'src/shared', specifier.slice(8));
  else if (specifier.startsWith('.')) base = path.resolve(path.dirname(from), specifier);
  else return null;
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts'), path.join(base, 'index.tsx')]) {
    if (/\.tsx?$/.test(candidate) && fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function importsOf(file) {
  const sf = parse(file, fs.readFileSync(file, 'utf8'));
  const out = [];
  (function visit(node) {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      if (!(ts.isImportDeclaration(node) && node.importClause?.isTypeOnly)) out.push(node.moduleSpecifier.text);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0] && ts.isStringLiteralLike(node.arguments[0])) out.push(node.arguments[0].text);
    ts.forEachChild(node, visit);
  })(sf);
  return out;
}

export function coldStartFiles() {
  const seen = new Set();
  const stack = [...COLD_START];
  while (stack.length) {
    const file = stack.pop();
    const key = normal(file);
    if (seen.has(key) || WORKSPACE.has(key)) continue;
    seen.add(key);
    for (const specifier of importsOf(file)) {
      const target = resolveImport(file, specifier);
      if (target) stack.push(target);
    }
  }
  return seen;
}

function coldStartMessages() {
  const out = new Set();
  for (const file of coldStartFiles()) {
    if (!isTranslatedSource(file)) continue;
    const name = relative(file);
    const result = analyse(file, fs.readFileSync(file, 'utf8'));
    for (const m of result.messages) out.add(m.text);
    for (const c of candidateStrings(result, file)) if (isVisibleCandidate(c, name)) out.add(c.text.trim());
  }
  for (const entry of collect().values()) if (entry.kind === 'native' || entry.files.every((f) => f.endsWith('.rs'))) out.add(entry.text);
  return out;
}

export function i18nPlugin() {
  let core = null;
  const coreMessages = () => (core ??= coldStartMessages());
  return {
    name: 'spale-i18n',
    enforce: 'pre',
    load(id) {
      const part = /\.json\?(?:.*&)?part=(head|core|workspace)\b/.exec(normal(id))?.[1];
      if (!part || !bare(id).includes('/src/renderer/locales/')) return null;
      this.addWatchFile?.(bare(id));
      const { name, english, messages } = JSON.parse(fs.readFileSync(bare(id), 'utf8'));
      if (part === 'head') return JSON.stringify({ name, english });
      const wanted = coreMessages();
      return JSON.stringify(Object.fromEntries(Object.entries(messages).filter(([source]) => wanted.has(source) === (part === 'core'))));
    },
    transform(code, id) {
      if (id.includes('?') && !/\?(t|v)=/.test(id)) return null;
      const file = bare(id);
      if (!isTranslatedSource(file)) return null;
      const result = analyse(file, code);
      if (!result.edits.length) return null;
      const s = applyEdits(code, result.edits, MagicString);
      if (result.used.size) s.prepend(`import { ${[...result.used].sort().join(', ')} } from ${JSON.stringify(normal(RUNTIME))};\n`);
      return { code: s.toString(), map: s.generateMap({ source: id, includeContent: true, hires: true }) };
    },
  };
}
