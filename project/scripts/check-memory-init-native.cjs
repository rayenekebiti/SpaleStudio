const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');

async function main() {
  const repo = path.resolve(__dirname, '..');
  const binary = path.resolve(process.argv[2] || path.join(repo, 'src-tauri/target/release/SpaleStudio.exe'));
  assert(fs.statSync(binary).isFile(), 'Build the Studio executable first');
  fs.mkdirSync(path.join(repo, '.spale_build'), { recursive: true });
  const root = fs.mkdtempSync(path.join(repo, '.spale_build/memory-init-native-'));
  const project = path.join(root, 'project');
  const profile = path.join(root, 'profile');
  fs.mkdirSync(project); fs.mkdirSync(profile);
  const child = spawn(binary, ['--mcp-memory', '--cwd', project, '--agent', 'fixture'], {
    cwd: project, env: { ...process.env, APPDATA: profile }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
  });
  const pending = new Map();
  let id = 0, buffer = '', stderr = '';
  child.stderr.on('data', data => { stderr = (stderr + data).slice(-8192); });
  const rejectPending = error => { for (const waiter of pending.values()) waiter.reject(error); pending.clear(); };
  child.on('error', rejectPending);
  child.on('exit', code => { rejectPending(new Error(`MCP exited ${code}: ${stderr}`)); });
  child.stdout.on('data', data => {
    buffer += data;
    for (;;) {
      const end = buffer.indexOf('\n'); if (end < 0) break;
      const line = buffer.slice(0, end).trim(); buffer = buffer.slice(end + 1);
      if (!line) continue;
      try {
        const response = JSON.parse(line), waiter = pending.get(response.id);
        if (waiter) { pending.delete(response.id); waiter.resolve(response); }
      } catch { rejectPending(new Error(`Non-JSON MCP stdout: ${line.slice(0, 200)}`)); }
    }
  });
  function rpc(method, params = {}) {
    const requestId = ++id;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => { pending.delete(requestId); reject(new Error(`MCP timeout: ${method}`)); }, 15000);
      pending.set(requestId, { resolve: result => { clearTimeout(timeout); resolve(result); }, reject: error => { clearTimeout(timeout); reject(error); } });
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: requestId, method, params }) + '\n');
    });
  }
  const tool = (name, args = {}) => rpc('tools/call', { name, arguments: args });
  const value = response => { assert.equal(response.result?.isError, false, JSON.stringify(response)); return JSON.parse(response.result.content[0].text); };
  let db;
  try {
    assert.equal((await rpc('initialize', { protocolVersion: '2025-06-18' })).result.serverInfo.name, 'spalecontest-memory');
    const tools = (await rpc('tools/list')).result.tools;
    assert.equal(tools.filter(tool => tool.name === 'memory_init').length, 1);
    const missing = await tool('memory_recent');
    assert.equal(missing.result.isError, true); assert.match(missing.result.content[0].text, /memory_init/);
    const denied = await tool('memory_init');
    assert.equal(denied.result.isError, true); assert.match(denied.result.content[0].text, /trust/);
    assert(!fs.existsSync(path.join(project, '.spalecontestmemory')));
    const database = path.join(profile, 'spalestudio/spalestudio.db');
    db = new DatabaseSync(database); db.exec('PRAGMA foreign_keys = OFF');
    db.prepare('INSERT INTO trusted_folders (user_id,folder_path,trust_level) VALUES (0,?,?)').run(project, 'trusted');
    const init = value(await tool('memory_init'));
    assert.equal(init.created, true); assert.equal(init.hub.toLowerCase(), project.toLowerCase());
    assert.deepEqual(init.areas, ['Raw', 'Wiki', 'Output']);
    value(await tool('memory_write', { title: 'Fixture convention', body: 'Only this disposable fixture owns these notes.' }));
    const note = value(await tool('memory_read', { title: 'Fixture convention' }));
    assert.match(note.body, /Only this disposable fixture/);
    assert.equal(value(await tool('memory_init')).created, false);
    assert.equal(value(await tool('memory_read', { title: 'Fixture convention' })).body, note.body);
    assert.equal((await tool('memory_init', { hub: root })).result.isError, true);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM trusted_folders').get().n, 1, 'The tool grants no extra trust');
    const hubs = JSON.parse(fs.readFileSync(path.join(profile, 'spalestudio/memory-hubs.json'), 'utf8'));
    assert.deepEqual(hubs.map(p => p.toLowerCase()), [project.toLowerCase()]);
    assert(!fs.existsSync(path.join(root, '.spalecontestmemory')));
    fs.writeFileSync(path.join(root, 'result.json'), JSON.stringify({ passed: true, binary, project, tools: tools.map(t => t.name), checks: ['missing-hub recovery hint', 'untrusted refusal', 'trusted init', 'write/read', 'idempotency', 'target override refusal', 'no trust expansion'] }, null, 2));
    console.log('PASS real native MCP: missing hub → trust refusal → init → write/read → repeat init; no path override or trust expansion.');
    console.log(`Evidence: ${root}`);
  } finally {
    db?.close();
    child.stdin.end();
    if (child.exitCode === null) await new Promise(resolve => {
      const timeout = setTimeout(() => { child.kill(); resolve(); }, 3000);
      child.once('exit', () => { clearTimeout(timeout); resolve(); });
    });
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
