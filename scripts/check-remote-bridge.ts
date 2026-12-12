import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { BRIDGE_READS, bridgeArgs, bridgeName, outsideBridge, remoteBridgeMethods } from '../src/renderer/lib/remote-bridge';

// The window's calls as part of the one protocol (docs/protocol.md, "The window's calls"): the window and a client
// outside it come in through one `request`, and a client outside the window reaches only calls that read.

const root = join(__dirname, '..');
const groups: string[] = [];

/** Every name the native bridge answers (`bridge_sync` in main.rs). */
function nativeNames(): Set<string> {
  const source = readFileSync(join(root, 'src-tauri/src/main.rs'), 'utf8');
  const body = source.slice(source.indexOf('fn bridge_sync('));
  const names = new Set<string>();
  for (const arm of body.matchAll(/^\s*((?:"[A-Za-z][A-Za-z0-9]*"\s*\|\s*)*"[A-Za-z][A-Za-z0-9]*")\s*(?:if [^=]*)?=>/gm)) {
    for (const name of arm[1].matchAll(/"([A-Za-z][A-Za-z0-9]*)"/g)) names.add(name[1]);
  }
  return names;
}

{
  const native = nativeNames();
  assert.ok(native.size > 500, `the native names were read (${native.size})`);
  for (const name of BRIDGE_READS) assert.ok(native.has(name), `${name} is a call the native side answers`);
  // Nothing on the list holds a secret, hands out access, changes something or belongs to the window's frame.
  const never = /(Key|Secret|Password|Passphrase|Token|Credential|Account|Pair)|^(on[A-Z]|remote|web|window|float|overlay|popout|tray|show|select|picker|clipboard|shortcut|setup|crash|desk|fs|git|ssh|mcp|automation|owner|phone|external|cli|claude)/;
  const changes = /(Set|Save|Write|Create|Delete|Remove|Add|Update|Rename|Move|Install|Uninstall|Start|Stop|Kill|Launch|Open|Close|Send|Run|Clear|Sync|Import|Insert|Push|Pull|Commit|Mark|Forget|Answer|Trust|Toggle|Enable|Disable)(?![a-z])/;
  for (const name of BRIDGE_READS) {
    assert.ok(!never.test(name), `${name} is not a call for outside the window`);
    assert.ok(!changes.test(name), `${name} only reads`);
  }
  groups.push('the calls open to a client outside the window');
}

{
  assert.deepEqual(bridgeArgs(undefined), []);
  assert.deepEqual(bridgeArgs(null), []);
  assert.deepEqual(bridgeArgs(['proj 1', 20, true, null]), ['proj 1', 20, true, null]);
  for (const bad of [['C:/Users/me'], ['a\\b'], ['../up'], ['http://example.invalid'], ['~/x'], [{ path: 'x' }], [['x']],
    [Number.NaN], [Number.POSITIVE_INFINITY], ['x'.repeat(201)], ['a\nb'], [1, 2, 3, 4, 5], 'abc', { 0: 'a' }, [undefined], [() => 1]]) {
    assert.throws(() => bridgeArgs(bad), `${JSON.stringify(bad)} is refused`);
  }
  assert.equal(bridgeName('bridge.boardSummary'), 'boardSummary');
  for (const not of ['boardSummary', 'bridge.', 'bridge.board.summary', 'bridge.board Summary', 'bridge.9x', `bridge.${'x'.repeat(81)}`, 7, null, undefined]) {
    assert.equal(bridgeName(not), null, `${String(not)} is not one of the window's calls`);
  }
  groups.push('what an outside call may carry');
}

/** Runs the real bridge script of the window against a stand-in for the native side. */
function windowBridge() {
  const invoked: Array<{ command: string; payload: any }> = [];
  // What the script makes is made in its own realm: compared as plain data.
  const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value));
  class Channel { onmessage: ((message: unknown) => void) | null = null; }
  const listeners: Record<string, Array<(event: unknown) => void>> = {};
  const windowLike: any = {
    __TAURI__: { core: { Channel, invoke: async (command: string, payload: any) => { invoked.push({ command, payload: plain(payload ?? null) }); return command === 'bridge' ? { answered: payload.method, with: plain(payload.args) } : null; } } },
    addEventListener: (name: string, run: (event: unknown) => void) => { (listeners[name] ??= []).push(run); },
    location: { search: '?floating=1' },
    getSelection: () => null,
  };
  const context = vm.createContext({
    window: windowLike, document: { addEventListener: () => undefined }, URLSearchParams, TextDecoder, atob, setTimeout, clearTimeout,
    crypto: { randomUUID: () => 'id' }, File: class {}, Promise, console,
  });
  vm.runInContext(readFileSync(join(root, 'src-tauri/src/window_init.js'), 'utf8'), context);
  return { api: windowLike.spalestudio as any, invoked };
}

async function main() {
  {
    const { api, invoked } = windowBridge();
    const calls = () => invoked.filter((one) => one.command === 'bridge').map((one) => one.payload);

    // The window's own call and the same call as a request are one thing.
    assert.deepEqual(await api.boardTasksGet('p1', 5), { answered: 'boardTasksGet', with: ['p1', 5] });
    assert.deepEqual(await api.request('bridge.boardTasksGet', { args: ['p1', 5] }), { answered: 'boardTasksGet', with: ['p1', 5] });
    assert.deepEqual(calls().slice(-2), [{ method: 'boardTasksGet', args: ['p1', 5] }, { method: 'boardTasksGet', args: ['p1', 5] }]);
    assert.deepEqual(await api.request('bridge.boardSummary'), { answered: 'boardSummary', with: [] }, 'no arguments is an empty list');

    // What the bridge answered in the page itself, it still does, and at once.
    assert.equal(api.isFloatingWindow(), true);
    assert.equal(api.request('bridge.isFloatingWindow', { args: [] }), true);
    assert.equal(api.clipboardReadText(), '');
    assert.equal(api.then, undefined, 'the bridge is not mistaken for a promise');
    assert.equal(api.toJSON, undefined);
    assert.equal(typeof api.onRemoteRequest, 'function');
    const off = api.onTrayAction(() => undefined);
    assert.equal(typeof off, 'function', 'a subscription gives back its own end');
    off();
    assert.equal(typeof api.onTerminalData(() => undefined), 'function');
    assert.equal(typeof api.onTrayAction('not a function'), 'function');

    // A call the native side answers later is given its own id as the last argument.
    const before = calls().length;
    void api.terminalDetectShells();
    await new Promise((resolve) => setTimeout(resolve, 5));
    const slow = calls().slice(before).find((one) => one.method === 'terminalDetectShells');
    assert.ok(slow && /^terminalDetectShells:\d+$/.test(slow.args.at(-1)), 'the id the answer will carry');

    // The page's own methods: refused until the page is up, then answered by it.
    await assert.rejects(Promise.resolve().then(() => api.request('sessions.list', {})), /still starting/);
    const asked: unknown[] = [];
    api.answerRequests((method: string, params: unknown, conn?: number) => { asked.push(conn === undefined ? [method, params] : [method, params, conn]); return Promise.resolve({ from: 'page' }); }, ['sessions.list', 'bridge.calls']);
    assert.deepEqual(await api.request('sessions.list'), { from: 'page' });
    // A method of the page whose name begins like a call is still the page's: the same order a client outside meets.
    assert.deepEqual(await api.request('bridge.calls', {}), { from: 'page' });
    // A client outside the window comes through the same request, with the number of its connection.
    assert.deepEqual(await api.request('sessions.list', { a: 1 }, 7), { from: 'page' });
    assert.deepEqual(JSON.parse(JSON.stringify(asked)), [['sessions.list', {}], ['bridge.calls', {}], ['sessions.list', { a: 1 }, 7]]);
    assert.ok(!calls().some((one) => one.method === 'sessions.list' || one.method === 'calls'), 'a method of the page never reaches the native bridge');
    assert.deepEqual(await api.request('bridge.boardSummary'), { answered: 'boardSummary', with: [] }, 'the calls go on as before');
    await assert.rejects(Promise.resolve().then(() => api.request('sessions.nope', {})), /does not do that/);
    await assert.rejects(Promise.resolve().then(() => api.request(7 as never, {})), /does not do that/);
    api.answerRequests(null);
    await assert.rejects(Promise.resolve().then(() => api.request('sessions.list', {})), /still starting/);
    groups.push('one way in for the window');
  }

  {
    // A client outside the window: a call on the list goes through the same request; any other is refused before it.
    const requested: unknown[] = [];
    (globalThis as any).window = { spalestudio: { request: (method: string, params: unknown) => { requested.push([method, params]); return { ok: true }; } } };
    assert.equal(outsideBridge('sessions.list'), null);
    assert.equal(outsideBridge('bridge.a.b'), null);
    assert.deepEqual(outsideBridge('bridge.boardTasksGet')!({ args: ['p1'] }), { ok: true });
    assert.deepEqual(outsideBridge('bridge.boardSummary')!({}), { ok: true });
    assert.deepEqual(requested, [['bridge.boardTasksGet', { args: ['p1'] }], ['bridge.boardSummary', { args: [] }]]);
    for (const closed of ['gitCommit', 'fsReadFile', 'sshKeyPrivate', 'webLinkNewKey', 'remoteControlReply', 'terminalCreate', 'windowClose',
      'saveSettings', 'onTerminalData', 'request', 'answerRequests', 'toString', 'constructor', 'calls']) {
      assert.throws(() => outsideBridge(`bridge.${closed}`)!({ args: [] }), /own window/, `${closed} stays with the window`);
    }
    assert.throws(() => outsideBridge('bridge.boardTasksGet')!({ args: ['C:/Users/me/proj'] }), /never a path/);
    assert.equal(requested.length, 2, 'a refused call never reaches the request');
    const told = remoteBridgeMethods()['bridge.calls']({}) as { calls: string[] };
    assert.deepEqual(told.calls, [...BRIDGE_READS].sort());
    delete (globalThis as any).window;
    groups.push('a client outside the window');
  }

  console.log(`remote bridge: ${groups.length} groups passed (${groups.join('; ')})`);
}

main().catch((error) => { console.error(error); process.exit(1); });
