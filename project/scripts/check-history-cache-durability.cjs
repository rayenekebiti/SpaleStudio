const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const ts = require('typescript');
const { createStore } = require('zustand/vanilla');
const root = path.resolve(__dirname, '..');
const phase = process.argv[2];
const fixture = process.argv[3];

async function child() {
  const storage = new Map();
  const localStorage = { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) };
  const file = path.join(fixture, 'native-ipc-fixture.json');
  const read = () => fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { commands: [], swarms: {}, workspace: null, history: null };
  const write = value => fs.writeFileSync(file, JSON.stringify(value));
  let swarmModule;
  const api = {
    addHistory: async entry => { const disk = read(); disk.commands.push({ ...entry, id: disk.commands.length + 1 }); write(disk); },
    getHistory: async limit => read().commands.slice(-limit).reverse(),
    getHistoryForTerminal: async key => read().commands.filter(entry => entry.terminalId === key),
    terminalContinuation: async key => { assert.equal(key, read().history.historyKey); return read().history; },
    swarmHistory: async (operation, input) => {
      const disk = read();
      if (operation === 'put') { disk.swarms[input.projectId + '/' + input.workspaceId] = input.record; write(disk); return { ok: true }; }
      if (operation === 'list') return { ok: true, more: false, records: Object.values(disk.swarms).filter(s => s.projectId === input.projectId).map(s => swarmModule.coldSwarm(s)) };
      const record = disk.swarms[input.projectId + '/' + input.workspaceId];
      assert(record, 'fixture native record exists');
      if (operation === 'load') return { ok: true, record };
      if (operation === 'messages') return { ok: true, messages: record.messages, count: record.messages.length, more: false };
      throw new Error('Unexpected native fixture operation ' + operation);
    },
  };
  function load(relative, deps = {}) {
    const exports = {};
    const code = ts.transpileModule(fs.readFileSync(path.join(root, relative), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    vm.runInNewContext(code, { exports, require: name => {
      assert(name in deps, 'Unexpected dependency ' + name); return deps[name];
    }, window: { spalestudio: api }, localStorage, sessionStorage: localStorage, console, Date, Map, Set, Promise }, { filename: relative });
    return exports;
  }
  const command = load('src/renderer/stores/history-store.ts', { zustand: { create: createStore } }).useHistoryStore;
  const unused = name => () => { throw new Error(name + ' is not part of cache durability'); };
  swarmModule = load('src/renderer/lib/swarm/history.ts', { './plan-fold': { currentGoal: goals => goals[0] },
    './types': load('src/renderer/lib/swarm/types.ts'),
    './workflow-receipts': { mergeWorkflowReceipts: unused('mergeWorkflowReceipts'), workflowBinding: unused('workflowBinding') } });
  const saved = load('src/renderer/lib/saved-terminal-continuation.ts', { './resume-agent-history': { canResumeAgentHistory: () => false } });
  assert.equal(storage.size, 0);
  if (phase === 'write') {
    localStorage.setItem('obsolete-render-cache', 'this must not be needed');
    await command.getState().addEntry({ command: 'echo first persisted command', cwd: 'D:/fixture', terminalId: 'stable-key', timestamp: 1, pinned: false, source: 'terminal' });
    await command.getState().addEntry({ command: 'echo second persisted command', cwd: 'D:/fixture', terminalId: 'stable-key', timestamp: 2, pinned: false, source: 'terminal' });
    await command.getState().addEntry({ command: 'another terminal input', cwd: 'D:/fixture', terminalId: 'other-key', timestamp: 3, pinned: false, source: 'terminal' });
    await swarmModule.saveSwarm({ workspaceId: 'swarm', projectId: 'project', name: 'Saved team', goal: 'Keep work', createdAt: 10, rootPath: 'D:/fixture', status: 'idle',
      goals: [], tasks: [{ id: 'task', status: 'building' }], messages: [{ id: 'message', workspaceId: 'swarm', content: 'Complete saved message' }],
      agents: [{ id: 'agent', workspaceId: 'swarm', label: 'Agent', agentType: 'codex', status: 'idle', historyKey: 'agent-key', historyOwner: 'owner', archiveId: 'agent-archive', sessionSuspended: { status: 'idle', at: 9 } },
        { id: 'stopped', workspaceId: 'swarm', label: 'Stopped', agentType: 'codex', status: 'done' }] });
    const disk = read();
    disk.workspace = { type: 'terminal', name: 'Saved shell', cwd: 'D:/fixture', historyKey: 'stable-key', archiveId: 'first-run' };
    disk.history = { historyKey: 'stable-key', archiveIds: ['first-run', 'second-run'], latestArchiveId: 'second-run', provider: 'terminal', cwd: 'D:/fixture' };
    write(disk);
    return;
  }
  assert.equal(phase, 'read');
  assert.equal(command.getState().entries.length, 0, 'no in-memory command cache was inherited');
  await command.getState().load();
  assert.equal(command.getState().entries.length, 3, 'History loads solely through native persistence');
  const index = await swarmModule.projectHistoryIndex('project', {});
  assert.equal(index.swarm.historyCold, true);
  assert.equal(index.swarm.agents[0].historyKey, 'agent-key');
  assert.equal(index.swarm.agents[0].sessionSuspended.status, 'idle');
  assert.equal(index.swarm.agents[1].status, 'done');
  assert.equal(index.swarm.agents[1].sessionSuspended, undefined);
  const full = await swarmModule.loadSwarm(index.swarm);
  assert.equal(full.tasks[0].status, 'building'); assert.equal(full.messages[0].content, 'Complete saved message');
  const config = read().workspace;
  const history = await saved.resolveSavedTerminal(config);
  const session = { id: 'new-native-process', type: 'terminal', name: 'New shell', archiveId: 'third-run' };
  saved.applySavedTerminalIdentity(session, config, history, 'workspace');
  assert.equal(session.historyKey, 'stable-key');
  assert.equal(session.historyArchiveIds.join(','), 'first-run,second-run');
  const transfer = load('src/renderer/lib/terminal-context-transfer.ts', {
    '../stores/terminal-store': { terminalInstances: new Map(), useTerminalStore: { getState: () => ({ sessions: [session] }) } },
    './swarm-chat-summary': { summaryTextFromResult: () => '' },
    './automation-terminal-insert-owner': load('src/renderer/lib/automation-terminal-insert-owner.ts'),
    './terminal-input': { writeTerminal: unused('writeTerminal') },
  });
  assert.equal(await transfer.gatherUserInputs('new-native-process'), 'echo first persisted command\necho second persisted command', 'new native ID still reads the prior logical shell input history only');
  assert.equal(storage.size, 0, 'restoration did not need or rebuild browser storage');
  console.log('PASS fresh renderer process: saved Space identity/ancestry, saved Swarm progress/suspension, and plain command history survive empty browser storage.');
}

if (phase) child().catch(error => { console.error(error); process.exitCode = 1; });
else {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'spale-history-cache-check-'));
  for (const step of ['write', 'read']) {
    const result = spawnSync(process.execPath, [__filename, step, directory], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    if (result.stdout) process.stdout.write(result.stdout);
  }
  console.log('Renderer durability IPC fixture: ' + directory + '; no user cache or profile was changed.');
}
