const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const compile = source => ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
const source = fs.readFileSync('src/renderer/lib/swarm/controller.ts', 'utf8');
const parsed = ts.createSourceFile('controller.ts', source, ts.ScriptTarget.Latest, true);
const controller = parsed.statements.find(node => ts.isClassDeclaration(node) && node.name.text === 'SwarmController');
function subject(names, globals = {}) {
  const methods = names.map(name => { const member = controller.members.find(member => member.name?.getText(parsed) === name); assert.ok(member, name); return member.getText(parsed); });
  const exports = {};
  vm.runInNewContext(compile(`export class Subject { ${methods.join('\n')} }`), { exports, console, Map, Set, Date, ...globals });
  return new exports.Subject();
}
const micro = async () => { for (let n = 0; n < 12; n++) await Promise.resolve(); };
function monitorFixture() {
  let now = 1000000, nextId = 0, probes = 0, probeResult = false;
  const timers = new Map(), feed = {}, agents = new Map(), events = [];
  const modules = {
    '../../../shared/agent-clis': { getAgentCli: () => ({ spawnGraceMs: 15000, inactivityIdleMs: 8000 }) },
    './terminal-feed': Object.fromEntries([['onTerminalData', 'data'], ['onTerminalExit', 'exit'], ['onTerminalInput', 'input']].map(([name, key]) => [name, fn => { feed[key] = fn; return () => { feed[key] = () => {}; }; }])),
    './activity-text': { createTerminalTextDecoder: () => { let text = ''; return { write(value) { text += value; }, read: () => text, takeLines: () => {} }; }, extractActivityText: value => value.trim() || null },
    './fs': { hasProcessProbe: () => true, processHasChildren: async () => { probes++; return typeof probeResult === 'function' ? probeResult() : probeResult; } },
    '../resource-provider': { detectProviderBlock: () => null },
  };
  const exports = {};
  vm.runInNewContext(compile(fs.readFileSync('src/renderer/lib/swarm/activity-monitor.ts', 'utf8')), {
    exports, require: key => { assert.ok(modules[key], key); return modules[key]; }, console,
    Date: class extends Date { static now() { return now; } },
    setTimeout: (run, delay) => { timers.set(++nextId, { at: now + delay, run }); return nextId; }, clearTimeout: id => timers.delete(id),
  });
  const update = (id, patch) => { Object.assign(agents.get(id), patch); monitor.updateAgentRef(agents.get(id).sessionId, { ...agents.get(id) }); };
  const monitor = exports.createActivityMonitor({
    onStatusChange: (_ws, id, status) => { events.push(['status', id, status]); update(id, { status }); },
    onBatchActivity: batch => { for (const row of batch) update(row.agentId, { activityText: row.activityText, lastActivityAt: row.timestamp }); },
    onHeartbeatStale: (_ws, id) => events.push(['stale', id]),
  });
  return { monitor, feed, events, agents, now: () => now, probes: () => probes, setProbe: value => { probeResult = value; }, update,
    add(patch = {}) { const agent = { id: 'agent', workspaceId: 'ws', sessionId: 'pty', pid: 4, agentType: 'codex', status: 'running', createdAt: now, lastActivityAt: now, wslPlanId: 'plan', ...patch }; agents.set(agent.id, agent); monitor.registerAgent(agent); return agent; },
    async advance(ms) { await micro(); const end = now + ms;
      for (let attempts = 0; attempts < 2000; attempts++) { const next = [...timers].filter(([, value]) => value.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) { now = end; await micro(); return; } now = next[1].at; timers.delete(next[0]); next[1].run(); await micro(); }
      throw Error('Unbounded fixture timers');
    },
  };
}
let passed = 0;
async function check(name, run) { await run(); passed++; console.log('PASS ' + name); }
async function main() {
  await check('explicit WSL roster enters admission while Windows lazy and warm worker choices remain unchanged', () => {
    let declaration;
    const visit=node=>{if(ts.isVariableDeclaration(node)&&node.name.getText(parsed)==='standby'&&node.initializer)declaration=node;ts.forEachChild(node,visit);};visit(controller);
    assert.ok(declaration);
    const context={opts:{lazy:true},idleCandidates:[{id:'linux',wslPlanId:'plan'},{id:'windows-lazy'},{id:'windows-warm'}],warmWorkers:new Set(['windows-warm'])};
    vm.runInNewContext(compile(`this.result=Array.from(${declaration.initializer.getText(parsed)});`),context);
    assert.deepEqual(Array.from(context.result),['windows-lazy']);context.opts.lazy=false;
    vm.runInNewContext(compile(`this.result=Array.from(${declaration.initializer.getText(parsed)});`),context);assert.deepEqual(Array.from(context.result),[]);
  });
  await check('silent WSL work never probes Windows children, becomes idle or accrues stale strikes', async () => {
    const f = monitorFixture(); f.add(); await f.advance(300000);
    assert.equal(f.probes(), 0); assert.deepEqual(f.events, []); assert.equal(f.agents.get('agent').status, 'running'); f.monitor.destroy();
  });
  await check('a WSL launch does not become idle merely because spawn grace elapsed', async () => {
    const f = monitorFixture(); f.add({ status: 'spawning' }); await f.advance(180000);
    assert.equal(f.agents.get('agent').status, 'spawning'); assert.equal(f.probes(), 0); assert.deepEqual(f.events, []); f.monitor.destroy();
  });
  await check('native PTY exit remains authoritative for successful and failed WSL processes', async () => {
    for (const [code, expected] of [[0, 'done'], [1, 'error']]) { const f = monitorFixture(); f.add(); f.feed.exit('pty', code); await f.advance(30000); assert.equal(f.agents.get('agent').status, expected); f.monitor.destroy(); }
  });
  await check('explicit WSL status and meaningful output still update presentation', async () => {
    const f = monitorFixture(); f.add({ status: 'spawning' }); f.feed.data('pty', 'Provider output\n'); await f.advance(600);
    assert.equal(f.agents.get('agent').status, 'running'); assert.equal(f.monitor.reportStatusBySession('pty', 'idle', f.now()), true);
    await f.advance(30000); assert.equal(f.agents.get('agent').status, 'idle');
    assert.equal(f.monitor.reportStatusBySession('pty', 'running', f.now() - 9000), true); assert.equal(f.agents.get('agent').status, 'running'); f.monitor.destroy();
  });
  await check('an already armed idle timer cannot cross a newly captured WSL identity', async () => {
    const f = monitorFixture(); f.setProbe(true); f.add({ wslPlanId: undefined }); await micro(); f.update('agent', { wslPlanId: 'plan' }); await f.advance(180000);
    assert.equal(f.agents.get('agent').status, 'running'); assert.equal(f.events.some(row => row[0] === 'stale'), false); f.monitor.destroy();
  });
  await check('an in-flight Windows probe cannot change a replacement WSL reference', async () => {
    const f = monitorFixture(); let resolve; f.setProbe(() => new Promise(done => { resolve = done; })); f.add({ wslPlanId: undefined });
    f.update('agent', { wslPlanId: 'plan' }); resolve(false); await f.advance(180000);
    assert.equal(f.agents.get('agent').status, 'running'); assert.equal(f.probes(), 1); f.monitor.destroy();
  });
  await check('ordinary Windows agents retain child probing and inactivity behavior', async () => {
    const f = monitorFixture(); f.add({ wslPlanId: undefined }); await f.advance(9000);
    assert.ok(f.probes() > 0); assert.equal(f.agents.get('agent').status, 'idle'); f.monitor.destroy();
  });
  await check('cliGone requires the exact ended WSL terminal, not missing children or stale ownership', async () => {
    const agent = { sessionId: 'pty', pid: 4, archiveId: 'archive', cwd: 'D:/fixture', workspaceId: 'ws', wslPlanId: 'plan', status: 'running' };
    let terminals = [], probes = 0;
    const s = subject(['cliGone'], { useTerminalStore: { getState: () => ({ sessions: terminals }) }, processHasChildren: async () => { probes++; return false; } });
    assert.equal(await s.cliGone(agent), false);
    terminals = [{ id: 'pty', ...agent, runtimeState: 'unknown' }]; assert.equal(await s.cliGone(agent), false);
    terminals[0].runtimeState = 'ended'; assert.equal(await s.cliGone(agent), true);
    for (const key of ['archiveId', 'cwd', 'workspaceId', 'pid']) { const old = terminals[0][key]; terminals[0][key] = 'other'; assert.equal(await s.cliGone(agent), false); terminals[0][key] = old; }
    assert.equal(probes, 0); assert.equal(await s.cliGone({ ...agent, wslPlanId: undefined }), true); assert.equal(probes, 1);
  });
  await check('WSL generated brief paths use the native Linux root without rewriting the user goal', () => {
    const s = subject(['buildPrompt'], { buildSwarmBoardPromptPrefix: value => value, swarmShapeOf: () => 'swarm', hookInjectsInbox: () => true });
    s.scopeOf = () => 'scope'; s.skillsOf = () => ({});
    const record = { rootPath: 'D:/fixture', goal: 'Keep user text D:\\something unchanged', agents: [], supportingKnowledge: [] };
    const result = s.buildPrompt(record, { label: 'Builder', role: 'builder', agentType: 'claude', wslPlanId: 'plan', wslLinuxPath: '/custom/d/fixture' });
    assert.equal(result.rootPath, '/custom/d/fixture'); assert.equal(result.goal, record.goal); assert.equal(result.inboxInjected, false);
    assert.throws(() => s.buildPrompt(record, { wslPlanId: 'plan' }), /reviewed WSL root/);
  });
  await check('unsigned files and Windows hooks cannot bind a WSL conversation or report completion', () => {
    const agent = { id: 'agent', label: 'Builder', agentType: 'claude', sessionId: 'pty', wslPlanId: 'plan' };
    const record = { agents: [agent] };
    const s = subject(['onSessionFile', 'onStatusFile', 'onHookEvent', 'onSubagentEvent'], {
      useSwarmStore: { getState: () => ({ swarms: { ws: record } }) }, useSubagentStore: { getState: () => { throw Error('Unexpected subagent mutation'); } },
    });
    s.swarm = () => record; s.nativeIds = new Map();
    s.onSessionFile('ws', 'Builder', 'claude', 'unverified-session'); s.onStatusFile('ws', 'Builder', 'idle', '', '', Date.now());
    s.onHookEvent('pty.stamp', { hook_event_name: 'Stop', session_id: 'unverified-session' }); s.onSubagentEvent('pty.stamp', 'SubagentStart', { agent_id: 'sub' });
    assert.equal(s.nativeIds.size, 0); assert.equal(agent.nativeSessionId, undefined);
  });
  await check('WSL idle and stale-heartbeat callbacks do not create terminal wakes or stops', async () => {
    const agent = { id: 'agent', workspaceId: 'ws', sessionId: 'pty', wslPlanId: 'plan', status: 'running' }, record = { agents: [agent] };
    const s = subject(['onMonitorStatus', 'onHeartbeatStale'], { useSwarmStore: { getState: () => ({ setAgentStatus: (_ws, _id, status) => { agent.status = status; } }) }, swarmDebug() {} });
    s.swarm = () => record; s.agent = () => agent; s.stopping = new Set(); s.onMonitorStatus('ws', 'agent', 'idle');
    await s.onHeartbeatStale('ws', 'agent'); assert.equal(agent.status, 'idle');
  });
  await check('automatic WSL attempts stop before history, tokens, terminal creation or agent mutation', async () => {
    const abort = new AbortController(), agent = { id: 'agent', wslPlanId: 'plan' };
    const s = subject(['spawnOne']); s.swarm = () => ({ agents: [agent] }); s.agent = () => agent;
    s.launchAborts = new Map([['agent', abort]]); s.halted = new Set(); s.stopping = new Set();
    for (const why of ['mail', 'task', 'review']) await s.spawnOne('ws', 'agent', abort, { automaticWhy: why });
    assert.deepEqual(agent, { id: 'agent', wslPlanId: 'plan' });
  });
  await check('an ended WSL terminal is recorded without stopping or scheduling another process', async () => {
    const agent = { id: 'agent', label: 'Builder', wslPlanId: 'plan', status: 'error' }, notes = [];
    const s = subject(['retireDeadCli'], { useSwarmStore: { getState: () => ({ updateAgent: (_ws, _id, patch) => Object.assign(agent, patch) }) } });
    s.stopping = new Set(); s.launching = new Set(); s.postLifecycleLine = (...args) => notes.push(args);
    s.cliGone = async () => false; await s.retireDeadCli('ws', agent); assert.equal(notes.length, 0);
    s.cliGone = async () => true; await s.retireDeadCli('ws', agent);
    assert.equal(agent.status, 'error'); assert.match(agent.activityText, /fresh reviewed launch/); assert.equal(notes.length, 1);
    await s.retireDeadCli('ws', agent); assert.equal(notes.length, 1);
  });
  await check('stale WSL task assignments do not request a standby start or a respawn', async () => {
    const s = subject(['resumeStaleAssignments', 'scopeOf'], { key: value => value.toLowerCase(), swarmScopeId: (ws) => 'scope-' + ws });
    s.halted = new Set(); s.policyFor = () => ({}); s.busyAgentIds = () => new Set();
    s.swarm = () => ({ status: 'active', agents: [{ id: 'agent', label: 'Builder', wslPlanId: 'plan', status: 'done' }], tasks: [{ id: 'task', ownerAgentLabel: 'Builder', status: 'in_progress' }] });
    await s.resumeStaleAssignments('ws');
  });
  await check('WSL signed mail retains the existing verified and unverified delivery distinction', async () => {
    const record = { mailSecret: 'fixture-only', agents: [{ label: 'Builder', wslPlanId: 'plan', signedMail: true }] }, delivered = [];
    let valid = true, checks = 0;
    const s = subject(['verifyThenHandleMail'], { OPERATOR_LABEL: '@operator', SYSTEM_LABEL: '@system', verifyMailSignature: async () => { checks++; return valid; } });
    s.swarm = () => record; s.ownsWatcher = value => value === record; s.handleMail = async (_ws, mail) => delivered.push(mail);
    const mail = { id: 'signed-fixture', fromAgentLabel: 'Builder', type: 'swarm_complete', content: 'Done', sig: 'fixture' };
    await s.verifyThenHandleMail('ws', mail); valid = false; await s.verifyThenHandleMail('ws', mail);
    assert.equal(checks, 2); assert.equal(delivered[0].unverified, undefined); assert.equal(delivered[1].unverified, true);
  });
  await check('saved WSL history refuses Windows lookup while an exact live terminal remains usable', async () => {
    const agent = { id: 'agent', wslPlanId: 'plan', agentType: 'codex' }, record = { createdAt: 1, projectId: null, rootPath: 'D:/fixture', agents: [agent] };
    let terminals = [];
    const s = subject(['reconnectTerminalHistory', 'resumeTerminalForOperator', 'resumableCount'], {
      useSwarmStore: { getState: () => ({ hydratedFor: null }) },
      useTerminalStore: { getState: () => ({ sessions: terminals }) },
      ownsSwarmTerminal: (_ws, owner, terminal) => terminal.owner === owner.id,
      getAgentCli: () => ({ resumeStrategy: 'native-id', resumeTemplate: 'fixture' }),
    });
    s.swarm = () => record; s.agent = () => agent; s.launchEpoch = new Map(); s.launching = new Set(); s.stopping = new Set();
    const context = { workspaceId: 'ws', agentId: 'agent', swarmCreatedAt: 1, projectId: null };
    await assert.rejects(s.reconnectTerminalHistory(context, { expectedArchiveId: 'archive', nativeSessionId: 'unverified' }), /Saved Linux provider conversations/);
    await assert.rejects(s.resumeTerminalForOperator(context), /no verified live terminal/);
    terminals = [{ id: 'live', owner: 'agent', isActive: true }]; assert.equal(await s.resumeTerminalForOperator(context), terminals[0]);
    agent.nativeSessionId = 'unverified'; assert.equal(s.resumableCount('ws', ['agent']), 0);
  });
  await check('mission resume and fresh restart refuse WSL before closing or mutating live terminals', async () => {
    const s = subject(['resumeMission', 'reengage']);
    s.swarm = () => ({ agents: [{ id: 'agent', wslPlanId: 'plan', sessionId: 'live', status: 'running' }] });
    await assert.rejects(s.resumeMission('ws', ['agent']), /fresh reviewed launch/);
    await assert.rejects(s.reengage('ws', ['agent']), /fresh reviewed launch/);
    await assert.rejects(s.reengage('ws', ['agent'], { newWork: true, resumeSessions: false }), /fresh reviewed launch/);
  });
  await check('mailbox preparation filters Windows hooks for WSL and cannot grant missing WSL trust', async () => {
    let request, refuse = false;
    const s = subject(['prepareMailbox'], { emitSwarmEvent() {}, swarmShapeOf: () => 'swarm', initSwarmMailbox: async value => { request = value; if (refuse) throw Error('not inside a folder you have trusted'); return []; } });
    s.automationLaunchScopes = new Set(); s.skillsOf = () => ({});
    const linux = { label: 'Linux', agentType: 'codex', wslPlanId: 'plan' }, windows = { label: 'Windows', agentType: 'claude' };
    await s.prepareMailbox('ws', { agents: [linux] }, 'scope', true);
    assert.equal(request.reviewedAutomation, true); assert.equal(request.agentTypes.length, 0);
    await s.prepareMailbox('ws', { agents: [linux, windows] }, 'scope', true);
    assert.equal(request.reviewedAutomation, false); assert.deepEqual(Array.from(request.agentTypes), ['claude']);
    refuse = true; await assert.rejects(s.prepareMailbox('ws', { agents: [linux] }, 'scope', true), /Execution trust is required/);
  });
  await check('WSL launch preparation omits provider trust, memory configuration and memory capture', async () => {
    for (const mixed of [false, true]) {
      const linux = { id: 'linux', label: 'Linux', agentType: 'codex', wslPlanId: 'plan' }, windows = { id: 'windows', label: 'Windows', agentType: 'claude' };
      const agents = mixed ? [linux, windows] : [linux], record = { agents, mailSecret: 'fixture-only', rootPath: 'D:/fixture' };
      const memory = [], trust = [], captures = [];
      const s = subject(['launchClaimed'], { useSwarmStore: { getState: () => ({ setSwarmStatus() {} }) }, emitSwarmEvent() {},
        newBudgetClock: () => ({}), getBudgetMinutes: () => 1, resolveMemoryMcpCli: value => value,
        ensureMemoryMcp: async (_root, cli) => memory.push(cli), window: { spalestudio: { cliTrustFolder: async cli => { trust.push(cli); return { ok: true }; } } },
        captureMemory: (...args) => captures.push(args), SPAWN_CONCURRENCY: 2, runWithConcurrency: async (items, _n, run) => { for (const item of items) await run(item); },
      });
      const claims = new Map(agents.map(agent => [agent.id, new AbortController()]));
      s.launchAborts = claims; s.launchEpoch = new Map(); s.halted = new Set(); s.attached = new Set(); s.watchOnly = new Set();
      s.clocks = new Map(); s.memoryStarted = new Set(); s.automationLaunchScopes = new Set();
      s.swarm = () => record; s.prepareMailbox = async () => true; s.ensureWatchers = () => {}; s.scopeOf = () => 'scope';
      s.launchOrder = () => 2; s.spawnOne = async () => {};
      await s.launchClaimed('ws', record, 'scope', agents, new Set(), 0, claims);
      assert.deepEqual(memory, mixed ? ['claude'] : []); assert.deepEqual(trust, mixed ? ['claude'] : []); assert.equal(captures.length, mixed ? 1 : 0);
    }
  });
  await check('mixed rosters cannot install a Claude hook for a WSL-only Claude provider', async () => {
    const mailbox = ts.createSourceFile('mailbox.ts', fs.readFileSync('src/renderer/lib/swarm/mailbox.ts', 'utf8'), ts.ScriptTarget.Latest, true);
    let gate;
    const visit = node => { if (ts.isCallExpression(node) && node.expression.getText(mailbox) === 'ensureClaudeHooks') {
      for (let parent = node.parent; parent; parent = parent.parent) if (ts.isIfStatement(parent)) { gate = parent.getText(mailbox); break; }
    } ts.forEachChild(node, visit); };
    visit(mailbox); assert.ok(gate);
    let calls = 0; const exports = {};
    vm.runInNewContext(compile(`export async function apply(input) { ${gate} }`), { exports, p: {}, ensureClaudeHooks: async () => { calls++; } });
    await exports.apply({ agentTypes: ['codex'] }); await exports.apply({ agentTypes: [] }); await exports.apply({ reviewedAutomation: true, agentTypes: ['claude'] });
    assert.equal(calls, 0); await exports.apply({ agentTypes: ['claude'] }); await exports.apply({}); assert.equal(calls, 2);
  });
  await check('Windows usage lookups omit WSL agents and reject WSL replacements after await', async () => {
    let reads = [], resolve;
    const linux = { id: 'linux', wslPlanId: 'plan', startedAt: 1 }, windows = { id: 'windows', startedAt: 1, agentType: 'codex', createdAt: 1 };
    const record = { rootPath: 'D:/fixture', createdAt: 1, agents: [linux, windows] };
    const updates = [];
    const s = subject(['refreshUsage'], { window: { spalestudio: { agentUsageBatch: async (_root, agents) => { reads.push(agents); return new Promise(done => { resolve = done; }); } } }, useSwarmStore: { getState: () => ({ updateAgent: (...args) => updates.push(args) }) } });
    s.activeView = new Set(['ws']); s.swarm = () => record; s.agent = (_ws, id) => record.agents.find(agent => agent.id === id); s.nativeIds = new Map();
    const pending = s.refreshUsage(); assert.equal(reads[0].length, 1); assert.equal(reads[0][0].agentId, 'windows');
    windows.wslPlanId = 'new-plan'; resolve({ ok: true, agents: [{ agentId: 'windows', nativeId: 'wrong', usage: { total: 2 } }] }); await pending;
    assert.deepEqual(updates, []); assert.equal(s.nativeIds.size, 0);
  });
  console.log(`PASS ${passed} WSL lifecycle checks; no WSL or provider executed.`);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
