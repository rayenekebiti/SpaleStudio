import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import ts from 'typescript';

const root = resolve(__dirname, '..');
let checks = 0;
function check(name: string, condition: unknown) { assert.ok(condition, name); checks++; console.log(`PASS ${name}`); }
const calls: Array<{ op: string; input?: any }> = [];
let savedFolder = 'D:/saved', projectFolder: string | null = 'D:/project';
let front: string | null = null, destination: string | null = null, home = false, stage: unknown = null;
let failCreate = false, defer = false, creates = 0;
const releases: Array<() => void> = [];
const alerts: string[] = [];
const rows = [{ key: 'row-a', kind: 'terminal' }];
const pendingDrafts = new Map();
const draftPort = {
  pendingDrafts, chatDraftKey: (id: string) => `chat:${id}`, MAX_AGENT_DRAFT_BYTES: 16384,
  observeAgentDraftRevision() {}, draftByteLength: (text: string) => Buffer.byteLength(text),
  flushAllAgentDrafts: async () => {}, hasUnsavedAgentDrafts: () => false, setAgentDraftCloseLocked() {},
};
const states = {
  dock: { get homeOpen() { return home; }, activateTab(id: string) { front = id; }, model: { getNodeById: () => ({ getParent: () => ({ getId: () => 'set-chat' }) }), getMaximizedTabset: () => null } },
  rows: { entries: rows, openChatTab() { calls.push({ op: 'openChatTab' }); front = 'dock_spale_chat'; home = false; } },
  destination: { get open() { return destination; }, show(kind: string) { destination = kind; }, close() { destination = null; } },
  explorer: { get rootPath() { return projectFolder; } },
  stage: { get stage() { return stage; } },
};
const hook = (state: object) => ({ getState: () => state });
function evaluate(file: string, imports: Record<string, unknown>) {
  const source = readFileSync(resolve(root, file), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const module = { exports: {} as any };
  const localRequire = (name: string) => name in imports ? imports[name] : require(name);
  new Function('require', 'module', 'exports', code)(localRequire, module, module.exports);
  return module.exports;
}
const preferenceStorage = new Map<string, string>();
(globalThis as any).localStorage = { getItem: (key: string) => preferenceStorage.get(key) ?? null, setItem: (key: string, value: string) => preferenceStorage.set(key, value) };
const preferencesModule = evaluate('src/renderer/lib/chat-preferences.ts', {});
const storeModule = evaluate('src/renderer/stores/chat-store.ts', {
  '../lib/chat-preferences': preferencesModule,
  '../components/terminal/agent-session-gui-drafts': draftPort,
  './project-store': { useProjectStore: { getState: () => ({ currentProject: { metadata: { id: 'proj_fixture' } } }), subscribe: () => () => {} } },
});
const store = storeModule.useChatStore;
(globalThis as any).window = {
  dispatchEvent(event: Event) { calls.push({ op: event.type }); stage = null; return true; },
  spalestudio: { chatThreads: async (op: string, input: any) => {
    calls.push({ op, input });
    if (op === 'providers') return { ok: true, providers: [{ provider: 'codex', installed: true, modes: ['ask'], models: [], supportsPlan: false }] };
    if (op !== 'create') throw new Error(`Unexpected model/bridge call: ${op}`);
    if (defer) await new Promise<void>(resolve => releases.push(resolve));
    if (failCreate) return { ok: false, error: 'Fixture refused draft creation' };
    return { ok: true, thread: { ...input, id: `new-${++creates}`, title: 'New chat', status: 'idle', items: [], hasContent: false, draftRevision: 0, updatedAt: creates, createdAt: creates, nativeSessionId: null } };
  } },
};
const chat = evaluate('src/renderer/lib/open-spale-chat.ts', {
  './chat-preferences': preferencesModule,
  'flexlayout-react': { Actions: { maximizeToggle: () => ({}) } },
  '../stores/dock-store': { useDockStore: hook(states.dock) },
  '../stores/open-workspaces-store': { useOpenWorkspacesStore: hook(states.rows) },
  '../stores/destination-store': { useDestinationStore: hook(states.destination) },
  '../stores/toast-store': { useToastStore: hook({ addToast: (_kind: string, text: string) => alerts.push(text) }) },
  '../stores/chat-store': storeModule,
  '../stores/file-explorer-store': { useFileExplorerStore: hook(states.explorer) },
  './chat-folder': { chatFolder: () => savedFolder },
  '../components/layout/places': { dockFront: () => ({ front, visible: front ? [front] : [] }) },
  '../stores/space-stage-store': { PARK_SPACE_SETUP_EVENT: 'park-space', useSpaceStageStore: hook(states.stage) },
  '../components/terminal/agent-session-gui-drafts': draftPort,
});
const old = { id: 'old', cwd: 'D:/old', provider: 'codex', updatedAt: 1, createdAt: 1, title: 'Existing', hasContent: true };
store.setState({ threads: { old }, items: { old: [] }, drafts: { old: { value: 'keep this draft', loaded: true, error: '' } }, selectedId: 'old', providers: [] });
async function tick() { await new Promise(resolve => setTimeout(resolve, 0)); }
async function main() {
  chat.openSpaleChat('old');
  check('existing caller only fronts its chosen thread', store.getState().selectedId === 'old' && creates === 0);
  const first = await chat.openNewSpaleChat();
  const second = await chat.openNewSpaleChat();
  check('each header press makes a distinct persisted chat row', first !== second && !!store.getState().threads[first] && !!store.getState().threads[second]);
  check('new chat stays in Chats, never creates a workspace row', rows.length === 1 && rows[0].key === 'row-a');
  check('previous thread and unsent draft stay intact', store.getState().drafts.old.value === 'keep this draft' && store.getState().threads.old === old);
  check('new draft inherits configured folder but no old conversation identity', store.getState().threads[first].cwd === 'D:/saved' && store.getState().threads[first].nativeSessionId === null);
  check('a new chat is made in the open .spv project', calls.filter(c => c.op === 'create').every(c => c.input?.projectId === 'proj_fixture'));
  defer = true;
  const a = chat.openNewSpaleChat();
  check('header clears the previous selection synchronously before native creation', store.getState().selectedId === null && store.getState().pendingCreation !== null);
  const b = chat.openNewSpaleChat();
  await tick(); check('rapid presses serialize creation without dropping a press', releases.length === 1);
  releases.shift()!(); const aId = await a; await tick();
  check('first rapid acknowledgement cannot show an intermediate old or newly created chat', store.getState().selectedId===null && store.getState().pendingCreation!==null);
  releases.shift()!(); const bId = await b;
  check('last rapid press owns selected conversation', aId !== bId && store.getState().selectedId === bId);
  const stale = chat.openNewSpaleChat(); await tick(); chat.openSpaleChat('old'); releases.shift()!(); await stale;
  check('late creation cannot replace a later explicit old-thread selection', store.getState().selectedId === 'old');
  const left = chat.openNewSpaleChat(); await tick(); destination = 'dashboard'; releases.shift()!(); await left;
  check('late creation does not pull the user back from Home/destination', destination === 'dashboard' && store.getState().selectedId === null && store.getState().pendingCreation===null);
  defer = false; failCreate = true; const before = creates; const failed = await chat.openNewSpaleChat();
  check('native creation failure releases the empty loading view and reports failure', failed === null && creates === before && store.getState().selectedId === null && store.getState().pendingCreation===null && alerts.at(-1)?.includes('Fixture refused'));
  failCreate = false; savedFolder = ''; projectFolder = null;
  store.setState({ threads: {}, items: {}, drafts: {}, selectedId: null });
  const empty = await chat.openNewSpaleChat();
  check('no folder still creates a distinct persisted empty draft', !!empty && store.getState().threads[empty].cwd === '' && store.getState().selectedId === empty);
  check('New reads capabilities but never sends, resumes, or opens a dialog', calls.every(c => ['openChatTab', 'park-space', 'create', 'providers'].includes(c.op)));

  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE threads(id TEXT PRIMARY KEY,cwd TEXT,native_id TEXT,status TEXT,deleted INTEGER DEFAULT 0); CREATE TABLE items(thread TEXT);');
  const native = readFileSync(resolve(root, 'src-tauri/src/chat_store.rs'), 'utf8');
  const sql = native.match(/"(UPDATE threads SET cwd=\?2 WHERE[^"\n]+)"/)?.[1];
  assert.ok(sql, 'actual native folder guard SQL found');
  db.prepare("INSERT INTO threads(id,cwd,native_id,status) VALUES (?, ?, ?, ?)").run('new', '', null, 'idle');
  const assign = db.prepare(sql!);
  check('native SQL assigns only an empty draft folder', assign.run('new', 'D:/trusted').changes === 1);
  check('native SQL replaces a preset folder while the draft remains unused', assign.run('new', 'D:/elsewhere').changes === 1);
  check('preset replacement preserves the same thread identity', db.prepare("SELECT id,cwd FROM threads WHERE id='new'").get().cwd === 'D:/elsewhere');
  for (const [id, nativeId, status, content] of [['history', null, 'idle', true], ['native', 'provider-id', 'idle', false], ['running', null, 'running', false], ['waiting', null, 'waiting', false]] as const) {
    db.prepare('INSERT INTO threads(id,cwd,native_id,status) VALUES (?, ?, ?, ?)').run(id, '', nativeId, status);
    if (content) db.prepare('INSERT INTO items VALUES (?)').run(id);
    check(`native SQL refuses ${id} rebinding`, assign.run(id, 'D:/trusted').changes === 0);
  }
  db.prepare("UPDATE threads SET deleted=1 WHERE id='new'").run();
  check('native SQL refuses a deleted draft even if it has no history', assign.run('new', 'D:/wrong').changes === 0);
  check('native SQL cannot create or bind an unknown thread', assign.run('absent', 'D:/wrong').changes === 0);
  db.close();
  const runtime = readFileSync(resolve(root, 'src-tauri/src/chat_runtime.rs'), 'utf8');
  check('native empty draft remains entitlement-gated', runtime.includes('if cfg.cwd.is_empty() { self.access.require_use()?; }'));
  check('native send checks trust before provider allocation', runtime.indexOf('self.access.require(&summary.config.cwd)?;', runtime.indexOf('fn send(')) < runtime.indexOf('self.live_for(id,', runtime.indexOf('fn send(')));
  console.log(`\n${checks} new Chat checks passed; native compiler/provider/runtime not exercised.`);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
