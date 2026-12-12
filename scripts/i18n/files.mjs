import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const SOURCE_ROOTS = ['src/renderer', 'src/shared', 'src/web'].map((p) => path.join(REPO, p));
export const RUNTIME = path.join(REPO, 'src/renderer/lib/i18n-runtime.ts');
export const LOCALES = path.join(REPO, 'src/renderer/locales');
export const NATIVE_SOURCE = path.join(REPO, 'src-tauri/src');

const EXCLUDED = /(\.d\.m?ts$|\.test\.tsx?$|\/lib\/i18n(-runtime)?\.ts$|\/src\/renderer\/extensions\/)/;

const normal = (p) => p.replace(/\\/g, '/');

export function isTranslatedSource(id) {
  const file = normal(id).replace(/\?.*$/, '');
  if (!/\.tsx?$/.test(file) || EXCLUDED.test(file)) return false;
  return SOURCE_ROOTS.some((root) => file.startsWith(`${normal(root)}/`));
}

function walk(dir, accept, out) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, accept, out);
    else if (accept(full)) out.push(full);
  }
  return out;
}

export function sourceFiles() {
  return SOURCE_ROOTS.flatMap((root) => walk(root, isTranslatedSource, [])).sort();
}

export function nativeFiles() {
  return walk(NATIVE_SOURCE, (file) => file.endsWith('.rs'), []).sort();
}

export const relative = (file) => normal(path.relative(REPO, file));
