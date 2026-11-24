import fs from 'node:fs';
import { transformSync } from 'esbuild';

const [source, target] = process.argv.slice(2);
if (!source || !target) {
  console.error('usage: node scripts/emit-root-inbox.mjs <source.ts> <target.js>');
  process.exit(1);
}
const code = fs.readFileSync(source, 'utf8').replace(/\r\n/g, '\n');
fs.writeFileSync(target, transformSync(code, { loader: 'ts', format: 'esm', target: 'es2022', legalComments: 'none' }).code);
