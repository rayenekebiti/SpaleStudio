import assert from 'node:assert/strict';
import { AGENT_CLIS } from '../src/shared/agent-clis';
import { setupCatalog, buildSetupPlan, hasVerifiedSetupCliInstaller, type SetupProgress } from '../src/shared/setup-plan';
import { runSetupToolSequence, waitForVerifiedSetupInstall, type SetupCliInstall } from '../src/shared/setup-runner';

async function main() {
  let checks = 0;
  const check = async (name: string, test: () => unknown) => { await test(); checks++; console.log('PASS ' + name); };
  const catalog = setupCatalog('win32');
  const item = (id: string) => catalog.find(row => row.id === id)!;
  const missing = catalog.map(row => ({ id: row.id, installed: row.id === 'node' }));
  const events: SetupProgress[] = [];
  const deps = { cancelled: () => false, progress: (p: SetupProgress) => events.push(p),
    installNative: async () => { throw new Error('CLI must never reach the Android installer'); },
    installCli: async () => {},
  };
  await check('OpenCode uses its existing CLI installer and keeps the product name', async () => {
    let cliId = '';
    const result = await runSetupToolSequence([item('cli:opencode')], { ...deps, installCli: async cli => { cliId = cli.id; } });
    assert.equal(cliId, 'opencode');
    assert.deepEqual(result.outcomes, [{ id: 'cli:opencode', name: 'OpenCode', ok: true }]);
  });
  await check('every automatically installable CLI bypasses the native Android dispatcher', async () => {
    const ids: string[] = [];
    const selected = catalog.filter(row => row.id.startsWith('cli:') && row.installable);
    const result = await runSetupToolSequence(selected, { ...deps, installCli: async cli => { ids.push(cli.id); } });
    assert.deepEqual(ids, AGENT_CLIS.filter(hasVerifiedSetupCliInstaller).map(cli => cli.id));
    assert.ok(result.outcomes.every(row => row.ok));
  });
  await check('an installer start is not success; stop waits for current verified completion', async () => {
    let finish!: () => void;
    let cancel = false;
    let settled = false;
    const calls: string[] = [];
    const pending = runSetupToolSequence([item('cli:opencode'), item('cli:gemini')], { ...deps,
      cancelled: () => cancel,
      installCli: cli => { calls.push(cli.id); return new Promise<void>(resolve => { finish = resolve; }); },
    }).then(result => { settled = true; return result; });
    await Promise.resolve();
    assert.equal(settled, false);
    cancel = true; finish();
    const result = await pending;
    assert.deepEqual(calls, ['opencode']);
    assert.equal(result.cancelled, true);
    assert.equal(result.outcomes[0].ok, true);
  });
  await check('native failure prevents dependent installs and progress retains sequence identity', async () => {
    const calls: string[] = [];
    events.length = 0;
    const result = await runSetupToolSequence([item('jdk'), item('android-sdk'), item('cli:opencode')], { ...deps,
      installNative: async (id, progress) => { calls.push(id); progress(25, 'Downloading'); return { success: false, error: 'fixture download failed' }; },
    });
    assert.deepEqual(calls, ['jdk']);
    assert.equal(result.outcomes[1].ok, false);
    assert.equal(result.outcomes[2].ok, true);
    assert.ok(events.some(event => event.id === 'cli:opencode' && event.name === 'OpenCode' && event.index === 3 && event.total === 3));
  });
  await check('manual-only selections never schedule downloads, with actionable Node prerequisite', () => {
    for (const id of ['node', 'git', 'android-studio', 'system-image', 'cli:kimi', 'cli:aider']) {
      assert.equal(item(id).installable, false, id);
      const absent = missing.map(row => ({ ...row, installed: false }));
      const plan = buildSetupPlan(catalog, absent, [id]);
      assert.equal(plan.steps.length, 0, id);
      assert.ok(plan.blocked[0].reason.length > 20, id);
    }
    const blocked = buildSetupPlan(catalog, missing.map(row => ({ ...row, installed: false })), ['cli:opencode']);
    assert.match(blocked.blocked[0].reason, /Node.*nodejs.org/);
    assert.equal(buildSetupPlan(catalog, missing, ['cli:opencode']).steps[0].item.id, 'cli:opencode');
  });
  function fixture(initial?: SetupCliInstall) {
    let current = initial;
    let listener: ((install: SetupCliInstall | undefined) => void) | undefined;
    let unsubscribed = false;
    return {
      current: () => current,
      subscribe: (next: typeof listener) => { listener = next; return () => { unsubscribed = true; listener = undefined; }; },
      emit: (next: SetupCliInstall) => { current = next; listener?.(next); },
      progress: () => {},
      unsubscribed: () => unsubscribed,
    };
  }
  await check('verified waiter ignores stale previous success and waits for the new session', async () => {
    const f = fixture({ sessionId: 'old', startedAt: 1, phase: 'done', completionToken: 'old-token' });
    let settled = false;
    const pending = waitForVerifiedSetupInstall({ ...f, start: async () => {
      f.emit({ sessionId: 'new', startedAt: 2, phase: 'starting', completionToken: 'new-token' });
    } }).then(() => { settled = true; });
    await Promise.resolve(); assert.equal(settled, false);
    f.emit({ sessionId: 'new', startedAt: 2, phase: 'done', completionToken: 'new-token' });
    await pending; assert.equal(f.unsubscribed(), true);
  });
  await check('unverified completion and failed starts cannot turn the Setup row green', async () => {
    const f = fixture();
    await assert.rejects(waitForVerifiedSetupInstall({ ...f, start: async () => {
      f.emit({ sessionId: 'quiet-shell', startedAt: 3, phase: 'done' });
    } }), /verified completion/);
    assert.equal(f.unsubscribed(), true);
    const absent = fixture();
    await assert.rejects(waitForVerifiedSetupInstall({ ...absent, start: async () => {} }), /could not start/);
    const rejected = fixture();
    await assert.rejects(waitForVerifiedSetupInstall({ ...rejected, start: async () => { throw new Error('fixture start failure'); } }), /fixture start failure/);
  });
  await check('synchronous verified completion is retained because subscription precedes start', async () => {
    const f = fixture();
    await waitForVerifiedSetupInstall({ ...f, start: async () => {
      f.emit({ sessionId: 'fast', startedAt: 4, phase: 'done', completionToken: 'token' });
    } });
    assert.equal(f.unsubscribed(), true);
  });
  console.log(`${checks} setup runner checks passed; no installers or network used.`);
}
void main().catch(error => { console.error(error); process.exitCode = 1; });
