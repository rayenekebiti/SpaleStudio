import assert from 'node:assert/strict';
import { parseAgentPrompt, pickOneTimeOption, isNegativeOption, type AgentPrompt } from '../src/shared/agent-prompt';
import { PermissionWitnesses } from '../src/renderer/lib/permission-witness';
import * as parser from '../src/shared/agent-prompt';
import { promptFingerprint } from '../src/renderer/lib/permission-witness';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import type { PermissionNotification } from '../src/renderer/lib/permission-consent';
const prompt = parseAgentPrompt(`Allow this command?\n1. No, cancel\n2. Yes, run it\n3. Yes, and don't ask again`)!;
assert.equal(pickOneTimeOption(prompt)?.keys, '2\r');
assert.equal(prompt.options.find(isNegativeOption)?.keys, '1\r');
for (const label of ['Yes, and always allow', 'Yes, I trust this folder', 'Yes, I accept', 'Yes, for this session', 'Yes, do not ask again', 'Yes, allow all', 'Yes, remember this choice']) {
  assert.equal(pickOneTimeOption({ ...prompt, options: [{index:1,keys:'1\r',label}] }), null, label);
}
assert.equal(pickOneTimeOption({ ...prompt, kind:'choice' }), null);
assert.equal(pickOneTimeOption({ ...prompt, options:[] }), null);
assert.equal(pickOneTimeOption(null), null);
const state = new PermissionWitnesses();
const id = state.observe('s1', 42, 'codex', prompt);
assert(state.matches('s1', id, 42, 'codex', prompt));
assert(!state.matches('s1', id, 43, 'codex', prompt));
assert(!state.matches('s1', id, 42, 'claude', prompt));
assert(!state.matches('s2', id, 42, 'codex', prompt));
assert(!state.matches('s1', undefined, 42, 'codex', prompt));
state.output('s1'); assert(!state.matches('s1', id, 42, 'codex', prompt));
assert.equal(state.observe('s1', 42, 'codex', prompt), id);
assert(state.matches('s1', id, 42, 'codex', prompt));
const changed: AgentPrompt = {...prompt, detail:'different command'};
const next = state.observe('s1',42,'codex',changed);assert.notEqual(next,id);
assert(!state.matches('s1', id, 42, 'codex', prompt));
state.forget('s1');assert(!state.matches('s1',next,42,'codex',changed));
const reused = state.observe('s1',42,'codex',prompt);assert.notEqual(reused,id);
state.clear(); assert(!state.matches('s1',reused,42,'codex',prompt));
console.log('PASS permission primitives: one-time options, refusal order, unknown/choice exclusion, output invalidation, PID/provider/session replacement, consumed and reused identities. No terminal actions or processes used.');

async function checkActions() {
  const witness = new PermissionWitnesses();
  let screen = '';
  let provider = 'codex';
  let session = { id: 'choice-test', isActive: true, pid: 42 };
  let history: PermissionNotification[] = [];
  let notifications: PermissionNotification[] = [];
  const writes: string[] = [];
  let resolveWrite!: () => void;
  let rejectWrite!: (e: Error) => void;
  const notificationStore = {
    getState: () => ({ history, notifications, clearPrompts: (sid: string, id: string) => {
      const keep = (n: PermissionNotification) => n.sessionId !== sid || n.promptId !== id;
      history = history.filter(keep); notifications = notifications.filter(keep);
    } }),
    setState: (fn: (value: { history: PermissionNotification[]; notifications: PermissionNotification[] }) => { history: PermissionNotification[]; notifications: PermissionNotification[] }) => {
      const next = fn({ history, notifications }); history = next.history; notifications = next.notifications;
    },
  };
  const imports: Record<string, unknown> = {
    '../../shared/agent-prompt': parser,
    '../stores/terminal-store': { useTerminalStore: { getState: () => ({ sessions: [session] }) } },
    '../stores/swarm-store': {},
    '../stores/notification-store': { useNotificationStore: notificationStore },
    './permission-witness': { permissionWitnesses: witness, promptFingerprint },
    './permission-context': { permissionScreen: () => screen, providerForSession: () => provider },
    './notify/centre': {},
    './terminal-input': { writeTerminal: (sid: string, keys: string) => bridge.terminalWrite(sid, keys) },
  };
  const bridge = { terminalWrite: (sid: string, keys: string) => {
    assert.equal(sid, session.id); writes.push(keys);
    return new Promise<void>((resolve, reject) => { resolveWrite = resolve; rejectWrite = reject; });
  } };
  const source = readFileSync('src/renderer/lib/permission-consent.ts', 'utf8');
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const api = {} as typeof import('../src/renderer/lib/permission-consent');
  runInNewContext(compiled, { exports: api, require: (name: string) => {
    assert(name in imports, `Unexpected real dependency: ${name}`); return imports[name];
  }, window: { spalestudio: bridge } });
  let sequence = 0;
  const offer = (text = 'Choose a model?\n1. Small\n2. Medium\n3. Large') => {
    screen = text;
    const p = parser.promptForTail(screen, provider)!;
    const n: PermissionNotification = { id: `choice-${++sequence}`, sessionId: session.id, prompt: p,
      promptId: witness.observe(session.id, session.pid, provider, p) };
    history.push(n); notifications.push(n); return n;
  };
  let n = offer();
  for (const index of [-1, 1.1, NaN, 3]) assert.equal(await api.answerPromptOption(n, index), 'stale');
  assert.equal(writes.length, 0);
  let pending = api.answerPromptOption(n, 2);
  assert.equal(writes[0], '3\r', 'A neutral third choice uses its parsed keys');
  assert.equal(await api.answerPromptOption(n, 0), 'stale', 'Double click consumes only once');
  const newer = offer('Choose a project?\n1. A\n2. B');
  resolveWrite(); assert.equal(await pending, 'sent');
  assert(history.includes(newer), 'Acknowledgement preserves a later prompt');
  screen = 'Choose a project?\n1. Different\n2. B';
  assert.equal(await api.answerPromptOption(newer, 0), 'stale', 'Changed screen cannot receive old answer');
  n = offer(); witness.output(session.id);
  assert.equal(await api.answerPromptOption(n, 0), 'stale', 'Unsettled output invalidates witness');
  n = offer(); session = { ...session, pid: 99 };
  assert.equal(await api.answerPromptOption(n, 0), 'stale', 'Process replacement invalidates witness');
  session = { ...session, pid: 42 }; n = offer(); provider = 'claude';
  assert.equal(await api.answerPromptOption(n, 0), 'stale', 'Provider replacement invalidates witness');
  provider = 'codex'; n = offer(); session = { ...session, isActive: false };
  assert.equal(await api.answerPromptOption(n, 0), 'stale', 'Exited sessions cannot receive answers');
  session = { ...session, isActive: true }; n = offer();
  pending = api.answerPromptOption(n, 1); rejectWrite(new Error('Mock failure after uncertain write'));
  assert.equal(await pending, 'failed');
  assert(history.find((item) => item.id === n.id)?.promptError);
  assert.equal(await api.answerPromptOption(n, 1), 'stale', 'No retry after uncertain IPC');
  provider = 'gemini'; n = offer('Allow command?\n● 1. Allow once\n  2. Allow always\n  3. Deny');
  pending = api.answerPromptOption(n, 1);
  assert.equal(writes.at(-1), '2', 'Gemini persistent choice is explicit and has no extra Enter');
  resolveWrite(); assert.equal(await pending, 'sent');
  n = offer('Do you want to proceed');
  assert.equal(await api.answerPromptOption(n, 0), 'stale', 'An unreadable prompt cannot synthesize keys');
  n = offer('Allow this command?\n1. No\n2. Yes\n3. Always allow');
  pending = api.answerPermission(n, 'accept'); assert.equal(writes.at(-1), '2');
  resolveWrite(); assert.equal(await pending, 'sent', 'Existing one-time action shares the same checked path');
  console.log('PASS actual choice actions with isolated mock bridge: all options, Gemini keys, stale screen, output, PID/provider/exit, double click, failed write, later prompt, unreadable fallback and existing permission actions.');
}
void checkActions().catch((e) => { console.error(e); process.exitCode = 1; });
