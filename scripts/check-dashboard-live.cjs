const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const repo = process.env.SPALESTUDIO_TEST_REPO || path.resolve(__dirname, '..');
const req = createRequire(path.join(repo, 'package.json'));
const ts = req('typescript');
const { create } = req('zustand');
const terminalStore = create(() => ({ sessions: [] }));
const notificationStore = create(() => ({ notifications: [] }));
const dataListeners = new Set(), exitListeners = new Set(), timers = new Map();
let clock = 1_800_000_000_000, timerId = 0, checks = 0;
class Clock extends Date { static now() { return clock; } }
const context = vm.createContext({ console, Date: Clock, Map, Set, TextEncoder, TextDecoder,
  setTimeout(fn, ms) { const id = ++timerId; timers.set(id, { fn, at: clock + ms }); return id; },
  clearTimeout(id) { timers.delete(id); },
  window: { spalestudio: {
    onTerminalData(fn) { dataListeners.add(fn); return () => dataListeners.delete(fn); },
    onTerminalExit(fn) { exitListeners.add(fn); return () => exitListeners.delete(fn); },
  } },
});
const modules = new Map();
function load(file) {
  file = path.resolve(file);
  if (file.endsWith('.json')) return JSON.parse(fs.readFileSync(file, 'utf8'));
  if (file.endsWith(path.join('stores', 'terminal-store.ts'))) return { useTerminalStore: terminalStore };
  if (file.endsWith(path.join('stores', 'notification-store.ts'))) return { useNotificationStore: notificationStore };
  if (modules.has(file)) return modules.get(file).exports;
  const module = { exports: {} }; modules.set(file, module);
  const source = fs.readFileSync(file, 'utf8').replaceAll('import.meta.hot', 'undefined');
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  vm.runInContext('(function(require,module,exports){' + compiled + '\n})', context, { filename: file })(specifier => {
    if (!specifier.startsWith('.')) return req(specifier);
    const base = path.resolve(path.dirname(file), specifier);
    const target = [base, base + '.ts', base + '.tsx', path.join(base, 'index.ts')].find(p => fs.existsSync(p) && fs.statSync(p).isFile());
    if (!target) throw Error('Unresolved fixture module: ' + specifier);
    return load(target);
  }, module, module.exports);
  return module.exports;
}
const io = load(path.join(repo, 'src/renderer/lib/terminal-io.ts'));
const live = load(path.join(repo, 'src/renderer/components/dashboard/space-live.ts'));
const model = load(path.join(repo, 'src/renderer/components/dashboard/dashboard-model.ts'));
const feed = load(path.join(repo, 'src/renderer/lib/swarm/terminal-feed.ts'));
const emit = (id, data, metadata) => { for (const fn of dataListeners) fn(id, data, metadata); };
const check = (name, fn) => { fn(); checks++; console.log('PASS ' + name); };
const session = (id, extra = {}) => ({ id, type: 'agent', cliId: 'codex', name: id, workspaceId: 'space', ...extra });
const row = id => model.dashboardModel({ now: clock, currentWorkspaceId: 'space', workspaces: [],
  sessions: terminalStore.getState().sessions, sessionStatus: {},
  spaceLive: live.useSpaceLiveStore.getState().bySession, asks: live.useSpaceLiveStore.getState().asks,
  swarms: [], activeSessionId: null }).sections.flatMap(section => section.space).find(item => item.sessionId === id);
const tracked = ['running', 'quiet', 'echo', 'unknown', 'generation', 'replay', 'tool', 'chat', 'swarm', 'parked'];
terminalStore.setState({ sessions: tracked.map(id => session(id,
  id === 'tool' ? { type: 'terminal' } : id === 'chat' ? { chatOwned: true } : id === 'swarm' ? { background: true } : id === 'parked' ? { background: true, workspaceParked: true } : {})) });
for (const id of tracked) io.beginTerminalIO(id);

emit('quiet', 'Completed the older task.');
clock += model.SPACE_ACTIVE_MS + 1;
emit('running', 'Updating the application code.');
const observed = clock;
emit('echo', 'x'); emit('echo', '\r\n');
feed.emitTerminalInput('unknown', 'The operator wrote a long request\r');
for (const id of ['tool', 'chat', 'swarm', 'parked']) emit(id, 'Real background process output.');
let release = live.acquireSpaceLive();
check('opening Dashboard immediately uses output observed while it was closed', () => {
  assert.equal(row('running').state, 'running');
  assert.equal(live.useSpaceLiveStore.getState().bySession.running.at, observed);
  assert.equal(timers.size, 0, 'seeding must not wait for another burst or timer');
});
check('old output and unknown sessions stay Waiting instead of receiving a fresh timestamp', () => {
  assert.equal(row('quiet').state, 'waiting'); assert.equal(row('unknown').state, 'waiting');
  assert.equal(io.recentOutputAt('unknown'), undefined);
});
check('short echoes and operator input do not create evidence of output', () => {
  assert.equal(row('echo').state, 'waiting'); assert.equal(io.recentOutputAt('echo'), undefined);
  assert.equal(row('unknown').state, 'waiting');
});
check('tool terminals, Chat and swarm backgrounds are excluded while parked Space agents remain live', () => {
  assert.equal(row('tool'), undefined); assert.equal(row('chat'), undefined); assert.equal(row('swarm'), undefined);
  assert.equal(row('parked').state, 'running');
});
notificationStore.setState({ notifications: [{ sessionId: 'running', type: 'permission-request', title: 'Allow command?', timestamp: clock }] });
check('an existing permission question immediately outranks recent output', () => assert.equal(row('running').state, 'waiting'));
release();
check('Dashboard cleanup releases its listeners and store without erasing native-session evidence', () => {
  assert.equal(Object.keys(live.useSpaceLiveStore.getState().bySession).length, 0);
  assert.equal(io.recentOutputAt('running'), observed); assert.equal(timers.size, 0);
});
clock += 500;
emit('running', 'Still working while Dashboard is closed.');
const newer = clock;
release = live.acquireSpaceLive();
check('reopening hydrates both the newest real output and the standing permission question', () => {
  assert.equal(live.useSpaceLiveStore.getState().bySession.running.at, newer);
  assert.equal(row('running').state, 'waiting');
});
notificationStore.setState({ notifications: [] });
check('clearing the question reveals existing activity without another PTY burst', () => assert.equal(row('running').state, 'running'));
release();
clock += model.SPACE_ACTIVE_MS + 1;
release = live.acquireSpaceLive();
check('repeated Dashboard entry never renews stale activity', () => {
  assert.equal(row('running').state, 'waiting'); assert.equal(io.recentOutputAt('running'), newer);
});
release();

emit('generation', 'Previous agent is working.', { archiveId: 'old', seq: 1, cursor: 40 });
io.rebindTerminalArchive('generation', 'new');
release = live.acquireSpaceLive();
check('a replacement shell cannot inherit the previous native generation activity', () => {
  assert.equal(io.recentOutputAt('generation'), undefined); assert.equal(row('generation').state, 'waiting');
});
release();
const archive = { archiveId: 'history', seq: 10, cursor: 900 };
io.coverTerminalArchive('replay', archive);
emit('replay', 'Replayed archive text cannot establish live activity.', archive);
release = live.acquireSpaceLive();
check('covered archive replay can supply text but cannot make an agent Running', () => {
  assert.equal(io.recentOutputAt('replay'), undefined); assert.equal(row('replay').state, 'waiting');
});
release();
emit('generation', 'Output from the new native session.', { archiveId: 'new', seq: 1, cursor: 60 });
const epoch = io.beginTerminalIO('generation');
const replayed = [];
clock += 500;
io.attachTerminalSink('generation', { write: data => replayed.push(data) }, epoch);
check('mounting a terminal and flushing its queue do not renew activity', () => assert.equal(io.recentOutputAt('generation'), clock - 500));
io.endTerminalIO('generation'); io.beginTerminalIO('generation');
release = live.acquireSpaceLive();
check('a disposed or reused session ID has no cached activity', () => {
  assert.equal(io.recentOutputAt('generation'), undefined); assert.equal(row('generation').state, 'waiting');
});
release();
for (const id of tracked) io.endTerminalIO(id);
assert.equal(timers.size, 0);
console.log(checks + ' Dashboard live hydration checks passed.');
