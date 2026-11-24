const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const skip = new Set(['node_modules', 'target', 'dist', '.git', 'release-notes', '.spalecontestmemory']);
const exts = new Set(['.ts', '.tsx', '.rs', '.css', '.cjs', '.mjs', '.md', '.html', '.json']);
const forbidden = /bridge[\s_-]*(?:mind|space|voice)/i;
const hits = [];
function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) { if (!skip.has(entry.name)) walk(path.join(dir, entry.name)); continue; }
    const file = path.join(dir, entry.name);
    if (!exts.has(path.extname(entry.name))) continue;
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
    lines.forEach((line, i) => {
      if (forbidden.test(line)) hits.push(`${path.relative(root, file)}:${i + 1}: ${line.trim().slice(0, 120)}`);
    });
  }
}
walk(root);
if (hits.length) {
  console.error(`${hits.length} line(s) still name another product:`);
  for (const h of hits) console.error('  ' + h);
  process.exit(1);
}
console.log('Names: nothing in the repository is called after another product.');
