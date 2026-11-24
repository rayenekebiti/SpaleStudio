const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const repo = path.resolve(__dirname, '..');
const ts = require(path.join(repo, 'node_modules/typescript'));
const controllerPath = process.env.SPALE_PERMISSION_CONTROLLER || path.join(repo, 'src/renderer/lib/swarm/controller.ts');
const dialogPath = process.env.SPALE_PERMISSION_DIALOG || path.join(repo, 'src/renderer/components/swarm/SwarmChoiceDialog.tsx');
const noop = () => {};
function compile(file, deps) {
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8').replaceAll('import.meta', '__meta'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React }
  }).outputText;
  const result = {};
  new Function('require', 'exports', '__meta', code)(name => deps[name] || new Proxy({}, { get: (_, key) => deps[key] ?? noop }), result, { env: {} });
  return result;
}
function fixture() {
  const agent = { id: 'a', workspaceId: 'w', label: 'Builder', agentType: 'claude', sessionId: 'synthetic-pty', nativeSessionId: 'synthetic-conversation', resourceNonce: 'a'.repeat(32), autoApprove: true, launchMode: 'normal', status: 'idle' };
  const record = { workspaceId: 'w', projectId: 'p', rootPath: '/synthetic', mailSecret: 'synthetic-secret', status: 'active', agents: [agent] };
  const request = { id: 'choice-1-aaaaaaaaaaaaaaaa', agent: 'Builder', kind: 'permission', nativeSessionId: agent.nativeSessionId, nonce: agent.resourceNonce, expiresAt: Date.now() + 120000, body: 'synthetic body', sig: 'synthetic signature' };
  const writes = [], state = { swarms: { w: record }, choices: [],
    updateAgent(ws, id, patch) { record.agents = record.agents.map(a => a.id === id ? { ...a, ...patch } : a); },
    setChoiceRequests(ws, choices) { state.choices = choices; },
    removeChoiceRequest(ws, id) { state.choices = state.choices.filter(r => r.id !== id); }
  };
  let gate = null, started = null, valid = true, failWrite = false;
  const store = Object.assign(selector => selector(state), { getState: () => state, subscribe: noop });
  const deps = { effectiveSwarmMode: config => config, useSwarmStore: store, usePairStore: { getState: () => ({ pairs: {} }) },
    createMenuTailKeeper: () => ({}), createWitnessProbe: () => ({}),
    registerAgentSessionSource: () => noop, swarmScopeId: () => 'synthetic-scope',
    swarmPaths: () => ({ swarm: '/synthetic' }), joinPath: (...parts) => parts.join('/'),
    readJson: async () => request, parseChoiceRequest: x => x, verifyChoiceRequest: async () => valid,
    signedChoiceAnswer: async (secret, current, answer) => { started?.(); if (gate) await gate; return { id: current.id, body: JSON.stringify(answer) }; },
    writeFile: async (file, body) => { if (failWrite) throw Error('synthetic failed write'); writes.push({ file, body }); }
  };
  const controller = compile(controllerPath, deps).swarmController;
  return { controller, state, request, writes, record, store,
    agent: () => record.agents[0],
    invalidSignature() { valid = false; }, failWrite() { failWrite = true; },
    holdSigning() { let release, entered; gate = new Promise(r => { release = r; }); const reached = new Promise(r => { entered = r; }); started = entered; return { reached, release }; }
  };
}
let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); console.log('PASS ' + name); passed++; }
  catch (error) { console.error('FAIL ' + name + ': ' + error.message); failed++; }
}
global.window = { spalestudio: {} };
(async () => {
  await test('Ask to Skip approves an existing hook on its next poll without changing conversation', async () => {
    const f = fixture(); f.controller.updateAgent('w', 'a', { autoApprove: false });
    await f.controller.onChoiceRequests('w', [f.request]); assert.equal(f.writes.length, 0);
    f.controller.updateAgent('w', 'a', { autoApprove: true });
    await f.controller.onChoiceRequests('w', [f.request]); assert.equal(f.writes.length, 1);
    assert.equal(f.agent().sessionId, 'synthetic-pty'); assert.equal(f.agent().nativeSessionId, 'synthetic-conversation');
  });
  for (const [name, change] of [
    ['Ask mode', f => f.controller.updateAgent('w', 'a', { autoApprove: false })],
    ['Plan mode', f => f.controller.updateAgent('w', 'a', { launchMode: 'plan' })],
    ['watch-only ownership', f => f.controller.watchOnly.add('w')],
    ['provider conversation replacement', f => f.state.updateAgent('w', 'a', { nativeSessionId: 'different-conversation' })],
    ['terminal replacement', f => f.state.updateAgent('w', 'a', { sessionId: 'different-pty' })],
    ['expired request', f => { f.state.choices[0].expiresAt = Date.now() - 1; }],
  ]) await test(name + ' while signing prevents a stale automatic allow', async () => {
    const f = fixture(), held = f.holdSigning(); const pending = f.controller.onChoiceRequests('w', [f.request]);
    await held.reached; change(f); held.release(); await pending; assert.equal(f.writes.length, 0);
    assert.equal(f.state.choices.length, 1, 'unanswered request remains visible');
  });
  await test('manual consent still works in Ask mode', async () => {
    const f = fixture(); f.controller.updateAgent('w', 'a', { autoApprove: false });
    await f.controller.onChoiceRequests('w', [f.request]);
    await f.controller.answerChoice('w', f.request.id, { action: 'allow' }); assert.equal(f.writes.length, 1);
  });
  await test('duplicate concurrent automatic callbacks write only one answer', async () => {
    const f = fixture(), held = f.holdSigning(), first = f.controller.onChoiceRequests('w', [f.request]);
    await held.reached; await f.controller.onChoiceRequests('w', [f.request]); held.release(); await first;
    assert.equal(f.writes.length, 1);
  });
  for (const kind of ['question', 'wrong-conversation', 'bad-signature']) await test(kind + ' is never automatically approved', async () => {
    const f = fixture(); if (kind === 'question') f.request.kind = 'question';
    if (kind === 'wrong-conversation') f.request.nativeSessionId = 'wrong';
    if (kind === 'bad-signature') f.invalidSignature();
    await f.controller.onChoiceRequests('w', [f.request]); assert.equal(f.writes.length, 0);
  });
  await test('failed automatic answer retains the pending request', async () => {
    const f = fixture(); f.failWrite(); await f.controller.onChoiceRequests('w', [f.request]); assert.equal(f.state.choices.length, 1);
  });
  for (const kind of ['hook', 'fallback']) await test('unresolved ' + kind + ' stays pending without an empty modal in Skip mode', () => {
    const f = fixture(); const request = { ...f.request, workspaceId: 'w', agentId: 'a', sessionId: f.agent().sessionId };
    f.state.choices = kind === 'hook' ? [request] : [];
    const notifications = kind === 'fallback' ? [{ id: 'n', sessionId: f.agent().sessionId, promptId: 'prompt-1', prompt: { kind: 'permission', question: 'Codex is waiting on a permission menu', options: [] } }] : [];
    const React = { createElement: (type, props) => ({ type, props }), useEffect: noop, useRef: () => ({ current: null }), useState: init => [typeof init === 'function' ? init() : init, noop] };
    const deps = { react: { ...React, default: React }, useSwarmStore: f.store, swarmController: { isWatchOnly: () => false },
      useNotificationStore: selector => selector({ history: notifications }),
      useTerminalStore: selector => selector({ sessions: [{ id: f.agent().sessionId, isActive: true }] }),
    };
    const component = compile(dialogPath, deps).SwarmChoiceDialog;
    const rendered = component({ swarm: f.record, active: true });
    assert.equal(rendered?.type.name, kind === 'hook' ? 'HookChoiceCard' : undefined);
    if (kind === 'fallback') assert.equal(notifications.length, 1, 'Unreadable request remains available for terminal review');
  });
  console.log(`${passed} passed, ${failed} failed`); process.exitCode = failed ? 1 : 0;
})().catch(error => { console.error(error); process.exitCode = 1; });
