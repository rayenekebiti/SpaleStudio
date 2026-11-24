const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const input = fs.readFileSync('src/renderer/lib/automation-teleport.ts', 'utf8');
const source = ts.transpileModule(input, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const fragment = JSON.parse(fs.readFileSync('src/shared/automation-additions-teleport.json', 'utf8'));
const plain = value => JSON.parse(JSON.stringify(value));
const fixtureResult = () => ({
  teleportLaunch: { id: 'one-use-native-ticket' }, historyKey: 'native-fresh-history',
  launch: { file: 'C:\\fixture\\claude.exe', args: ['--teleport', '--permission-mode', 'manual'] },
  publicReview: { path: 'C:\\fixture\\project', provider: 'claude', cloudSessionSelected: false },
});
function fixture(options = {}) {
  const calls = [], sessions = [];
  let checks = 0;
  const modules = {
    './create-terminal-session': { createQueuedTerminal: async (payload, context) => {
      calls.push(['create', plain(payload)]); assert.equal(context.signal, signal);
      if (options.createFails) throw Error('fixture queue refusal');
      return { id: 'fixture-terminal', historyKey: payload.historyKey };
    } },
    './resource-command': { startTerminalWithAdmission: async (...args) => { calls.push(['start', ...args.slice(0, 3)]); if (options.startFails) throw Error('fixture start refusal'); } },
    '../stores/terminal-store': { useTerminalStore: { getState: () => ({ addSession: value => sessions.push(plain(value)) }) } },
    '../stores/trust-store': { useTrustStore: { getState: () => ({ isInsideTrusted: () => options.trusted !== false, isReadOnly: () => options.readOnly === true }) } },
    '../stores/enhanced-workspace-store': { useEnhancedWorkspaceStore: { getState: () => ({ currentWorkspaceId: 'fixture-space' }) } },
    './automation-contract': { withinRoot: (path, root) => path === root },
  };
  const moduleFixture = { exports: {} };
  vm.runInNewContext(source, { module: moduleFixture, exports: moduleFixture.exports, require: name => { assert.ok(modules[name], name); return modules[name]; } });
  const signal = new AbortController().signal;
  const context = {
    job: { operation: 'claude_teleport_open', sessionId: 'approved-session', requestId: 'exact-receipt', rootPath: 'C:\\fixture\\project', input: { command: 'MUST NEVER FORWARD', env: { NODE_OPTIONS: 'never' }, cloudId: 'never' } },
    signal,
    active: async () => { calls.push(['active']); checks++; if (checks === options.revokeAt) throw Error('fixture revoked'); },
    call: async (...args) => { calls.push(args); return options.result ?? fixtureResult(); },
  };
  return { run: () => moduleFixture.exports.executeTeleport(context), context, calls, sessions };
}
(async () => {
  let passed = 0;
  assert.equal(fragment.operations.length, 2);
  for (const op of fragment.operations) {
    assert.equal(op.domain, 'history'); assert.equal(op.adapter, 'teleport'); assert.equal(op.inputSchema.additionalProperties, false);
    assert.deepEqual(op.inputSchema.required, op.effect === 'read' ? ['path'] : ['path', 'expectedRevision']);
    if (op.effect === 'mutate') assert.equal(op.confirmation, 'always');
  } passed++;
  {
    const f = fixture(); f.context.job.operation = 'claude_teleport_plan'; const result = await f.run();
    assert.deepEqual(f.calls, [['active'], ['automationNativeExecute', 'approved-session', 'exact-receipt']]); assert.deepEqual(result, fixtureResult()); assert.equal(f.sessions.length, 0); passed++;
  }
  {
    const f = fixture(); const result = await f.run();
    assert.deepEqual(f.calls[1], ['automationNativeExecute', 'approved-session', 'exact-receipt']);
    const payload = f.calls.find(c => c[0] === 'create')[1];
    assert.deepEqual(payload.launch, fixtureResult().launch); assert.deepEqual(payload.teleportLaunch, fixtureResult().teleportLaunch);
    assert.deepEqual(payload.env, {}); assert.deepEqual(payload.internalLaunchWitness, { grant: null, args: [] });
    assert.equal(payload.historyKey, 'native-fresh-history'); assert.equal(payload.autoConfirmTrust, false); assert.equal(payload.requireExistingCwd, true);
    for (const key of ['command', 'cloudId', 'shellArgs', 'extraPath', 'resumeNativeSessionId', 'historyArchiveId']) assert.equal(payload[key], undefined);
    assert.equal(f.sessions[0].autoAccept, false); assert.equal(f.sessions[0].type, 'agent'); assert.equal(f.sessions[0].workspaceId, 'fixture-space');
    assert.equal(result.launchAccepted, true); assert.equal(result.cloudSessionSelected, false); assert.equal(result.cloudTransferVerified, false); passed++;
  }
  for (const options of [{ revokeAt: 1 }, { revokeAt: 2 }, { readOnly: true }, { trusted: false }, { result: { ok: false } }, { result: { ...fixtureResult(), publicReview: { path: 'C:\\elsewhere', provider: 'claude' } } }, { result: { ...fixtureResult(), historyKey: null } }]) {
    const f = fixture(options); await assert.rejects(f.run); assert.equal(f.calls.some(c => c[0] === 'create' || c[0] === 'start'), false); passed++;
  }
  for (const options of [{ revokeAt: 3 }, { startFails: true }]) {
    const f = fixture(options); await assert.rejects(f.run, /created but start was not confirmed/); assert.equal(f.calls.filter(c => c[0] === 'create').length, 1); assert.equal(f.sessions.length, 1); assert.ok(f.calls.filter(c => c[0] === 'start').length <= 1); passed++;
  }
  { const f = fixture(); f.context.job.operation = 'terminalCreate'; await assert.rejects(f.run, /Unsupported/); assert.equal(f.calls.length, 0); passed++; }
  console.log(`${passed} isolated Teleport receipt/queue checks passed; no provider was started.`);
})().catch(error => { console.error(error); process.exitCode = 1; });
