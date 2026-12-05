const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');
function declaration(file, name) {
  const source = file === 'src/renderer/App.tsx' && process.env.SPALE_TEST_APP_SOURCE ? fs.readFileSync(process.env.SPALE_TEST_APP_SOURCE, 'utf8') : fs.readFileSync(path.join(root, file), 'utf8');
  const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith('tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  let found;
  const visit = node => { if ((ts.isVariableDeclaration(node) || ts.isFunctionDeclaration(node)) && node.name?.getText(ast) === name) found = node; ts.forEachChild(node, visit); };
  visit(ast); assert(found, `Actual ${name} declaration exists`);
  return ts.isFunctionDeclaration(found) ? found.getText(ast).replace(/^export /, '') : `const ${name} = ${found.initializer.getText(ast)};`;
}
const managed = { file: 'cmd.exe', args: ['/d', '/s', '/c', 'C:\\Users\\Other User\\Studio\\tools\\versions\\0.155.1\\codex.cmd'], resolvedFrom: 'C:\\Users\\Other User\\Studio\\tools\\versions\\0.155.1\\codex.cmd', managedUpdates: true, version: '0.157.0' };
const broken = { file: 'cmd.exe', args: ['/c', 'C:\\Users\\Other User\\AppData\\Roaming\\npm\\codex.cmd'] };
const source = fs.readFileSync(path.join(root, 'src/renderer/lib/codex-terminal-launch.ts'), 'utf8').replace(/^export /gm, '') + '\n' + ['resolveAgentCli', 'prepareAgentCli', 'resolvedTerminalLaunch'].map(name => declaration('src/renderer/lib/resource-provider.ts', name)).join('\n') + '\n' + declaration('src/renderer/App.tsx', 'restoreTerminals') + '\n' + declaration('src/renderer/App.tsx', 'applyWorkspaceSnapshot') + '\nthis.restore = restoreTerminals; this.apply = applyWorkspaceSnapshot;';
const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
const copy = value => JSON.parse(JSON.stringify(value));
const adoptionJs = ts.transpileModule(fs.readFileSync(path.join(root, 'src/renderer/lib/session-adoption.ts'), 'utf8').replace(/^export /gm, '')
  + '\nthis.adoption = { ownedSessionToRestore, sessionToAdopt, buildAdoptedSession, AmbiguousWorkspaceTerminalError, WorkspaceTerminalVerificationError };',
{ compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText.replace(/^export \{\};?$/m, '');
const adoptionContext = {}; vm.runInNewContext(adoptionJs, adoptionContext, { filename: 'session-adoption.ts' });
const adoption = adoptionContext.adoption;
function fixture(prepare = async () => managed, held = [], options = {}) {
  const events = [], payloads = [], diagnostics = [], launches = [], sessions = [...(options.sessions || [])];
  const api = {
    cliResolve: async id => { events.push(`resolve:${id}`); return broken; },
    cliPrepareLaunch: async id => { events.push(`prepare:${id}`); return prepare(); },
    terminalList: async () => options.live || [], getHomePath: async () => 'C:/fixture',
    terminalClose: async id => events.push(`close:${id}`),
  };
  const context = { console, Map, Set, Promise, AbortController, DOMException, Error, setTimeout, clearTimeout,
    preparations: new Map(), lastPreparationWarning: '', publishCliPreparation: () => {},
    window: { spalestudio: api }, providerBin: id => id, providerId: id => id,
    sweepOrphanSessionsAtBoot: async () => {}, awaitPendingTerminalCloses: async () => {},
    useSwarmStore: { getState: () => ({ hydrate() {}, swarms: {} }) },
    useTerminalStore: { getState: () => ({ sessions, setActive: id => events.push(`active:${id}`) }),
      setState: update => { const next = update({ sessions }); if (next.sessions) sessions.splice(0, sessions.length, ...next.sessions); } },
    useEnhancedWorkspaceStore: { getState: () => ({ currentWorkspaceId: 'workspace-a', currentWorkspace: { name: 'spalestudio' } }) },
    useOpenWorkspacesStore: { getState: () => ({ entries: [{ kind: 'terminals', key: 'row-a', workspaceId: 'workspace-a' }] }) },
    useProjectStore: { getState: () => ({ currentProject: { metadata: { id: 'project' } } }) },
    restoreMediaWorkspaceState() {}, toolWindowRestoreFilter: () => () => true, remapToolWindowConfig() {},
    beginSpaceLaunch: input => { launches.push({ ...input, token: launches.length + 1 }); return launches.length; },
    updateSpaceLaunchRow: (token, key, patch) => { const row = launches[token - 1]?.rows.find(row => row.key === key); if (row) Object.assign(row, patch); },
    bindSpaceTerminal: (token, key, session) => { const row = launches[token - 1]?.rows.find(row => row.key === key); if (row) Object.assign(row, { sessionId: session.id, phase: 'starting' }); },
    updateSpaceCliPreparation() {}, finishSpaceLaunch: token => events.push('finished:' + token), dismissSpaceLaunch: token => events.push('dismissed:' + token),
    settings: { terminal: { defaultShell: 'cmd' }, agentLog: { enabled: false } },
    ownedSessionToRestore: options.real ? adoption.ownedSessionToRestore : () => null,
    sessionToAdopt: options.real ? adoption.sessionToAdopt : () => null,
    liveSessionsHoldingHistory: () => held,
    resolveSavedTerminal: async () => null,
    savedAgentContinuation: () => (held.length ? { provider: 'codex' } : null),
    savedAgentFallbackNeedsWarning: () => false,
    createQueuedTerminal: async payload => { events.push('create'); payloads.push(copy(payload)); return { id: 'new-cli', pid: 123, cwd: payload.cwd }; },
    buildResourceProfile: (_id, resolution) => ({ executable: resolution.file, args: resolution.args }),
    beginTerminalIO: () => events.push('io'), applySavedTerminalIdentity: () => {},
    pendingScrollback: new Map(), addSession: session => { events.push('publish'); sessions.push(session); },
    agentDisplayName: id => id, setLayout: () => {},
    useToastStore: { getState: () => ({ addToast: (...a) => events.push(`toast:${a[0]}`) }) },
    AmbiguousWorkspaceTerminalError: options.real ? adoption.AmbiguousWorkspaceTerminalError : class extends Error {},
    WorkspaceTerminalVerificationError: options.real ? adoption.WorkspaceTerminalVerificationError : class extends Error {},
    reportDiagnostic: (...args) => diagnostics.push(args), technicalDetails: error => ({ message: error.message }),
  };
  vm.runInNewContext(compiled, context, { filename: 'App.tsx:actual-saved-terminal-restore' });
  const saved = options.saved || { type: 'agent', cliId: 'codex', name: 'Saved Codex', cwd: 'C:/fixture', historyKey: 'kept-history', scrollback: 'prior conversation' };
  return { context, events, payloads, diagnostics, launches, sessions, saved,
    restore: (signal, savedIds) => context.restore([saved], null, 0, savedIds, signal) };
}
let count = 0;
async function check(name, action) { await action(); count++; console.log('PASS ' + name); }
async function main() {
  await check('saved Codex fallback prepares the managed CLI before any terminal despite a broken global shim', async () => {
    const f = fixture(); const result = await f.restore();
    assert.deepEqual(copy(result), ['new-cli']);
    assert.deepEqual(f.events.slice(0, 2), ['prepare:codex', 'create']);
    assert(!f.events.some(event => event.startsWith('resolve:')));
    assert.equal(f.payloads[0].launch.file, managed.file);
    assert.deepEqual(f.payloads[0].launch.args, [...managed.args, '-c', 'check_for_update_on_startup=false', '--no-alt-screen', '--no-daemon']);
    assert.equal(f.context.pendingScrollback.get('new-cli'), 'prior conversation');
    assert.equal(f.sessions[0].cliId, 'codex'); assert.equal(f.sessions[0].type, 'agent');
  });
  for (const response of ['throw', 'error']) await check(`failed Codex preparation (${response}) creates no terminal or shell and keeps saved history`, async () => {
    const f = fixture(async () => { if (response === 'throw') throw Error('native repair failed'); return { error: 'native repair failed' }; });
    const before = copy(f.saved); const result = await f.restore();
    assert.deepEqual(copy(result), [null]); assert.equal(f.payloads.length, 0); assert.equal(f.sessions.length, 0);
    assert.deepEqual(f.saved, before); assert.equal(f.diagnostics.length, 1);
    assert.equal(f.diagnostics[0][0], 'history-restore-failed');
    assert.match(f.diagnostics[0].at(-1).message, /native repair failed/);
  });
  await check('cancellation while preparation is pending never creates or publishes a terminal', async () => {
    let resolve; const pending = new Promise(done => { resolve = done; }); const f = fixture(() => pending);
    const controller = new AbortController(); const restoring = f.restore(controller.signal);
    while (!f.events.includes('prepare:codex')) await Promise.resolve();
    controller.abort(); resolve(managed); await restoring;
    assert.equal(f.payloads.length, 0); assert.equal(f.sessions.length, 0);
  });
  await check('other saved providers retain ordinary read-only resolution without Codex update flags', async () => {
    const f = fixture(); f.saved.cliId = 'claude'; await f.restore();
    assert.deepEqual(f.events.slice(0, 2), ['resolve:claude', 'create']);
    assert.deepEqual(f.payloads[0].launch.args, broken.args);
  });
  await check('a conversation a live CLI already holds is reattached, never resumed into a second process', async () => {
    const owner = { id: 'live-codex', pid: 42, type: 'agent', cliId: 'codex',
      historyKey: 'kept-history', workspaceId: 'workspace-b', background: true, workspaceParked: true, isActive: true };
    const f = fixture(undefined, [owner]);
    const result = await f.restore();
    assert.deepEqual(copy(result), ['live-codex']);
    assert.equal(f.payloads.length, 0, 'no second process was created');
    assert(!f.events.includes('create'));
    assert.equal(f.diagnostics.length, 1);
    assert.equal(f.diagnostics[0].at(-1).errorCode, 'workspace-restore-duplicate');
    assert.equal(f.diagnostics[0].at(-1).facts.restoreHeldCount, 1);
  });
  await check('two live CLIs on one conversation refuse the restore instead of picking one', async () => {
    const owner = { id: 'a', pid: 1, type: 'agent', cliId: 'codex', historyKey: 'kept-history', isActive: true };
    const f = fixture(undefined, [owner, { ...owner, id: 'b', pid: 2 }]);
    const result = await f.restore();
    assert.deepEqual(copy(result), [null]);
    assert.equal(f.payloads.length, 0);
    assert.equal(f.diagnostics[0].at(-1).facts.restoreHeldCount, 2);
  });
  for (const [label, saved, parked] of [
    ['an unprompted agent', { type: 'agent', cliId: 'codex', name: 'Elle', cwd: 'C:/fixture', shell: 'cmd', historyKey: 'unprompted-history' },
      { id: 't2', type: 'agent', cliId: 'codex', name: 'Elle', cwd: 'C:/fixture', shell: 'cmd', historyKey: 'unprompted-history' }],
    ['a plain shell', { type: 'terminal', name: 'Terminal', cwd: 'C:/fixture', shell: 'cmd', historyKey: 'shell-history' },
      { id: 't3', type: 'terminal', name: 'Terminal', cwd: 'C:/fixture', shell: 'cmd', historyKey: 'shell-history' }],
  ]) await check(`re-entering a parked Space brings back ${label} whose store pid is still null instead of spawning another`, async () => {
    const store = { ...parked, pid: null, workspaceId: 'workspace-a', background: true, workspaceParked: true, isActive: true };
    const native = { ...parked, pid: 54056, isActive: true, resourceProvider: parked.cliId || null };
    const f = fixture(undefined, [], { real: true, saved, sessions: [store], live: [native] });
    const result = await f.restore(undefined, [parked.id]);
    assert.deepEqual(copy(result), [parked.id]);
    assert.equal(f.payloads.length, 0, 'no second process was created');
    assert(!f.events.includes('create') && !f.events.some(event => event.startsWith('prepare:')));
    assert.equal(f.sessions.length, 1);
    assert.equal(f.sessions[0].workspaceParked, false); assert.equal(f.sessions[0].background, false);
  });

  await check('switching back to three live terminals in a same-named Space never starts restore progress or a process', async () => {
    const saved = ['Ava', 'Kai', 'Dara'].map((name, i) => ({ type: 'agent', cliId: i === 1 ? 'codex' : 'claude', name, cwd: 'C:/fixture', historyKey: 'live-' + i }));
    const sessions = saved.map((config, i) => ({ ...config, id: 'live-' + i, pid: null, workspaceId: 'workspace-a', background: true, workspaceParked: true, isActive: true }));
    const live = sessions.map((session, i) => ({ ...session, pid: 900 + i, resourceProvider: session.cliId }));
    const f = fixture(undefined, [], { real: true, saved: saved[0], sessions, live });
    await f.context.apply({ terminals: saved, terminalSessionIds: sessions.map(s => s.id) }, () => true, undefined, false);
    assert.equal(f.launches.length, 0, 'the live switch must never publish a launch overlay, even without mounted Ready views');
    assert.equal(f.payloads.length, 0); assert.equal(f.sessions.length, 3);
    assert(f.sessions.every(s => !s.background && !s.workspaceParked));
    assert(!f.events.some(event => /^(create|close:|prepare:|resolve:|finished:)/.test(event)));
  });
  await check('a cold saved terminal still starts and finishes real restore progress', async () => {
    const f = fixture();
    await f.context.apply({ terminals: [f.saved], terminalSessionIds: ['gone'] }, () => true, undefined, false);
    assert.equal(f.launches.length, 1); assert.equal(f.payloads.length, 1);
    assert.equal(f.launches[0].rows[0].sessionId, 'new-cli');
    assert(f.events.includes('finished:1'));
  });
  await check('mixed restore waits for the missing terminal but treats retained sessions as ready', async () => {
    const retained = { type: 'agent', cliId: 'codex', name: 'Kai', cwd: 'C:/fixture', historyKey: 'kept-history', id: 'kept', pid: 42, workspaceId: 'workspace-a', background: true, workspaceParked: true, isActive: true };
    const f = fixture(undefined, [], { real: true, sessions: [retained], live: [{ ...retained, resourceProvider: 'codex' }] });
    const missing = { ...f.saved, name: 'Missing', historyKey: 'missing' };
    await f.context.apply({ terminals: [missing, f.saved], terminalSessionIds: ['gone', 'kept'] }, () => true, undefined, false);
    assert.equal(f.launches.length, 1); assert.equal(f.payloads.length, 1);
    assert.equal(f.launches[0].rows[1].phase, 'ready');
    assert.equal(f.launches[0].rows[1].sessionId, 'kept');
  });
  await check('a live CLI brought back from another Space is ready, not left waiting for a fresh prompt', async () => {
    const owner = { id: 'live-codex', pid: 42, type: 'agent', cliId: 'codex', name: 'Kai',
      historyKey: 'kept-history', workspaceId: 'workspace-b', background: true, workspaceParked: true, isActive: true };
    const f = fixture(undefined, [owner], { sessions: [owner] });
    await f.context.apply({ terminals: [f.saved], terminalSessionIds: ['gone'] }, () => true, undefined, false);
    assert.equal(f.payloads.length, 0, 'no second process was created');
    assert.equal(f.launches.length, 1);
    assert.equal(f.launches[0].rows[0].sessionId, 'live-codex');
    assert.equal(f.launches[0].rows[0].phase, 'ready');
    assert(f.events.includes('finished:1'));
  });
  await check('failed cold preparation keeps its visible failure instead of hiding restore progress', async () => {
    const f = fixture(async () => { throw Error('fixture preparation failed'); });
    await f.context.apply({ terminals: [f.saved], terminalSessionIds: ['gone'] }, () => true, undefined, false);
    assert.equal(f.launches.length, 1); assert.equal(f.launches[0].rows[0].phase, 'failed');
    assert.equal(f.payloads.length, 0); assert(f.events.includes('finished:1'));
  });

  const handoff = declaration('src/renderer/components/terminal/menu/handoff-engine.ts', 'generateHandoff');
  const handoffJs = ts.transpileModule(handoff + '\nthis.handoff = generateHandoff;', { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  await check('handoff preparation failure happens before prompt-file writes or a hidden terminal', async () => {
    let prepares = 0, writes = 0, creates = 0;
    const context = { normaliseAgentId: id => id, HANDOFF_AGENTS: [{ id: 'codex', name: 'Codex' }], agentLabel: id => id,
      captureHandoffContext: async () => ({ cwd: 'C:/fixture' }), isEmptyContext: () => false,
      prepareAgentCli: async () => { prepares++; return { error: 'repair failed' }; },
      AGENT_CLI_BY_ID: { codex: { installHint: 'fixture' } }, HandoffError: class extends Error {},
      window: { spalestudio: { fsWriteFile: async () => { writes++; } } },
      prepareGovernedCommand: async () => { creates++; },
    };
    vm.runInNewContext(handoffJs, context);
    await assert.rejects(context.handoff({ id: 'prior' }, 'codex', { onStatus() {} }), /repair failed/);
    assert.equal(prepares, 1); assert.equal(writes, 0); assert.equal(creates, 0);
  });
  console.log(`${count} saved Codex launch and handoff checks passed; no provider or native process launched.`);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
