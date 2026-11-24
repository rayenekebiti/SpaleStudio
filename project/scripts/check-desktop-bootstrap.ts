import assert from 'node:assert/strict';
import path from 'node:path';
import { build } from 'esbuild';
let checks = 0;
function check(name: string, run: () => void) { run(); checks++; console.log('PASS', name); }

async function main() {
  const bundle = await build({
    absWorkingDir: process.cwd(),
    entryPoints: ['src/renderer/main.tsx', 'src/renderer/DesktopBootstrap.tsx'],
    outdir: path.resolve(process.cwd(), 'unused-bootstrap-test-output'),
    bundle: true,
    write: false,
    metafile: true,
    format: 'esm',
    packages: 'external',
    logLevel: 'silent',
    loader: { '.png': 'dataurl', '.css': 'empty', '.svg': 'dataurl' },
    plugins: [{
      name: 'leave-lazy-branches-unloaded',
      setup(plugin) {
        plugin.onResolve({ filter: /.*/ }, args => args.kind === 'dynamic-import' ? { path: args.path, external: true } : undefined);
      },
    }],
  });
  const inputs = Object.keys(bundle.metafile!.inputs).map(name => name.replaceAll('\\', '/'));
  check('cold entry has no eager workspace modules or bundled extensions', () => {
    const forbidden = [
      '/App.tsx', '/FloatingApp.tsx', '/extensions/index.ts', '/components/dock/',
      '/components/files/CodeEditor', '/components/terminal/TerminalPanel',
      '/stores/resource-store', '/stores/swarm-store', '/lib/swarm/controller',
      '/lib/resource-activity', '/components/modals/SettingsModal',
      '/stores/project-store', '/stores/terminal-store', '/lib/terminal-io',
      '/components/browser/browser-store',
      '/stores/settings-store', '/shared/constants', '/shared/settings-migration',
    ];
    for (const input of inputs) {
      assert.ok(!forbidden.some(fragment => input.includes(fragment)), 'unexpected cold dependency: ' + input);
    }
    assert.ok(inputs.some(input => input.endsWith('/DesktopBootstrap.tsx')));
  });
  const coldImports = Object.values(bundle.metafile!.outputs).flatMap(output => output.imports);
  check('terminal and dock vendor JavaScript stay outside the cold entry', () => {
    for (const imported of coldImports) {
      if (imported.kind === 'dynamic-import' || imported.path.endsWith('.css')) continue;
      assert.ok(!imported.path.includes('@xterm') && !imported.path.includes('flexlayout-react'), imported.path);
    }
  });
  console.log('Desktop bootstrap: ' + checks + ' checks passed; no application or provider was launched.');
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
