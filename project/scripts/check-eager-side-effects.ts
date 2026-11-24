import assert from 'node:assert/strict';
import path from 'node:path';
import { build } from 'esbuild';

const REQUIRED: Record<string, string[]> = {
  'src/renderer/App.tsx': ['/lib/resource-activity.ts', '/lib/resource-notices.ts', '/lib/cli-names.ts'],
  'src/renderer/FloatingApp.tsx': ['/lib/cli-names.ts'],
};
const COLD = ['src/renderer/main.tsx', 'src/renderer/DesktopBootstrap.tsx'];
const NOT_COLD = ['/lib/resource-activity.ts', '/lib/resource-notices.ts'];

async function staticInputs(entries: string[]): Promise<string[]> {
  const result = await build({
    absWorkingDir: process.cwd(), entryPoints: entries, bundle: true, write: false, metafile: true,
    outdir: path.resolve(process.cwd(), 'unused-eager-side-effects-output'), format: 'esm', packages: 'external', logLevel: 'silent',
    loader: { '.png': 'dataurl', '.css': 'empty', '.svg': 'dataurl' },
    plugins: [{ name: 'dynamic-stays-lazy', setup(b) { b.onResolve({ filter: /.*/ }, a => a.kind === 'dynamic-import' ? { path: a.path, external: true } : undefined); } }],
  });
  return Object.keys(result.metafile!.inputs).map(name => name.replaceAll('\\', '/'));
}

async function main(): Promise<void> {
let checks = 0;
for (const [entry, modules] of Object.entries(REQUIRED)) {
  const inputs = await staticInputs([entry]);
  for (const mod of modules) {
    assert.ok(inputs.some(input => input.endsWith(mod)), `${mod} is no longer evaluated with ${entry}: its side effects would wait for a lazy view`);
    checks++;
  }
  console.log(`PASS ${entry} eagerly evaluates ${modules.join(', ')}`);
}
const cold = await staticInputs(COLD);
for (const mod of NOT_COLD) { assert.ok(!cold.some(input => input.endsWith(mod)), `${mod} reached the signed-out cold entry`); checks++; }
console.log(`PASS the signed-out cold entry does not evaluate ${NOT_COLD.join(', ')}`);
console.log(`Eager side effects: ${checks} checks passed.`);
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
