const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');
const esbuild = require('esbuild');

async function main() {
  const root = path.resolve(__dirname, '..');
  const fixture = { sessions: [], outputs: [], lookup: { file: 'fixture-opencode.cmd', args: [] }, start: null };
  const bundled = await esbuild.build({
    stdin: { contents: `export { runSetupTools } from './src/renderer/lib/run-setup-tools';
      export { useCliInstallStore } from './src/renderer/stores/cli-install-store';
      export { setupCatalog } from './src/shared/setup-plan';`, resolveDir: root, loader: 'ts' },
    bundle: true, platform: 'node', format: 'cjs', write: false, external: ['react'],
    plugins: [{ name: 'setup-fixture-only-boundaries', setup(build) {
      build.onResolve({ filter: /(?:install-agent-cli|resource-provider|terminal-store)$/ }, args => ({ path: args.path.split('/').pop(), namespace: 'fixture' }));
      build.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({ contents: args.path === 'install-agent-cli'
        ? 'export async function installAgentCli(cli) { await globalThis.__fixture.start(cli); }'
        : args.path === 'resource-provider'
          ? 'export async function resolveAgentCli() { return globalThis.__fixture.lookup; }'
          : `export const useTerminalStore = {
              getState: () => ({sessions: globalThis.__fixture.sessions}),
              setState: change => { const result = typeof change === 'function' ? change({sessions:globalThis.__fixture.sessions}) : change; if(result.sessions) globalThis.__fixture.sessions = result.sessions; },
              removeSession: id => { globalThis.__fixture.sessions = globalThis.__fixture.sessions.filter(row => row.id !== id); }
            };`, loader: 'js' }));
    } }],
  });
  const timers = new Map();
  let timerId = 0;
  const module = { exports: {} };
  const context = vm.createContext({ module, exports: module.exports, require, console,
    __fixture: fixture,
    setTimeout: callback => { const id = ++timerId; timers.set(id, callback); return id; },
    clearTimeout: id => timers.delete(id),
    setInterval: () => ++timerId, clearInterval: () => {},
    window: { spalestudio: {
      onTerminalData: callback => { fixture.outputs.push(callback); return () => {}; },
      terminalClose: () => {},
      setupRun: () => { throw new Error('An agent must never reach native setupRun'); },
    } },
  });
  vm.runInContext(bundled.outputFiles[0].text, context);
  const { runSetupTools, useCliInstallStore, setupCatalog } = module.exports;
  const opencode = setupCatalog('win32').find(item => item.id === 'cli:opencode');
  let checks = 0;
  async function check(name, test) { await test(); checks++; console.log('PASS ' + name); }
  let session = 0;
  function start(cli) {
    const id = `fixture-${++session}`;
    fixture.sessions.push({ id, background: true });
    useCliInstallStore.getState().beginInstall(cli.id, cli.name, id, `token-${session}`);
  }
  function complete(kind) {
    const install = useCliInstallStore.getState().getInstall('opencode');
    for (const callback of fixture.outputs) callback(install.sessionId, `[SpaleStudio:install:${install.completionToken}:${kind}]\r\n`);
  }
  const run = () => runSetupTools([opencode], { cancelled: () => false, progress: () => {} });
  await check('real install store keeps Setup pending until its verified completion marker', async () => {
    fixture.start = start;
    let settled = false;
    const pending = run().then(result => { settled = true; return result; });
    await Promise.resolve(); assert.equal(settled, false);
    complete('done');
    assert.equal((await pending).outcomes[0].ok, true);
  });
  await check('a previous completed store entry cannot satisfy a fresh installation', async () => {
    let settled = false;
    const previous = useCliInstallStore.getState().getInstall('opencode').sessionId;
    const pending = run().then(result => { settled = true; return result; });
    await Promise.resolve();
    assert.equal(settled, false);
    assert.notEqual(useCliInstallStore.getState().getInstall('opencode').sessionId, previous);
    complete('done');
    assert.equal((await pending).outcomes[0].ok, true);
  });
  await check('the real failed marker produces a failed Setup outcome', async () => {
    const pending = run();
    complete('failed');
    const result = await pending;
    assert.equal(result.outcomes[0].ok, false);
    assert.match(result.outcomes[0].error, /Installation failed/);
  });
  await check('verified output without a resolvable launcher is still failure', async () => {
    fixture.lookup = { error: 'not-found' };
    const pending = run();
    complete('done');
    const result = await pending;
    assert.equal(result.outcomes[0].ok, false);
    assert.match(result.outcomes[0].error, /launcher could not be found/);
  });
  await check('an installer that fails before creating its store entry cannot reuse stale success', async () => {
    fixture.start = async () => {};
    const result = await run();
    assert.equal(result.outcomes[0].ok, false);
    assert.match(result.outcomes[0].error, /could not start/);
  });
  console.log(`${checks} real-store setup adapter checks passed; no process, installer, or network started.`);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
