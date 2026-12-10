// A stand-in for SpaleStudio's web link (Contract 2 in the web-link work): it serves the built page the way the
// listener inside the app does and answers /link with the protocol, from a small scripted computer ("lab-pc"):
// two projects, agents with a conversation, a terminal, a Git repository and project files.
//
// Plain Node, no packages: the WebSocket side (RFC 6455) is written out here.
//
//   node scripts/web-link-mock.mjs [--dist dist/renderer] [--port 47657]
//
// prints the link to open. scripts/check-web-client-browser.cjs imports startWebLinkMock() and drives the page
// against it.

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MOCK_TOKEN = '6a1f0c3e9b2d4a5c8e7f6a1b2c3d4e5f60718293a4b5c6d7e8f9a0b1c2d3e4f5';
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const CSP = "default-src 'self'; connect-src 'self' ws://127.0.0.1:* ws://localhost:*; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; frame-ancestors 'none'";
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.map': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.wasm': 'application/wasm' };
const REFUSED = 4401;
const SILENT_MS = 60_000;
const MAX_MESSAGE = 4 * 1024 * 1024;
const LIST_MOST = 5000;

const PROJECT = 'C:\\work\\shop-app';
const TOOLS = 'C:\\work\\tools';
const now = () => new Date().toISOString();
const ATTACH_PART = 2_097_150;
const ATTACH_MOST = 20 * 1024 * 1024;

// agent.commands: the "/" rows the tile's composer has for each CLI (terminalSlashRows in lib/cli-slash-commands.ts:
// the CLI's own table, then what this computer adds, such as a project's own command). A few of them, in that shape.
const slashRow = (name, detail, rest = {}) => ({ id: `/${name}`, title: `/${name}`, name, detail, ...rest, insert: `/${name} ` });
const COMMAND_ROWS = {
  claude: [
    slashRow('clear', 'Start a new conversation with empty context', { hint: '[name]', aliases: ['reset', 'new'] }),
    slashRow('compact', 'Summarize the conversation to free up context', { hint: '[instructions]' }),
    slashRow('context', 'Show what is using the context window', { hint: '[all]', shows: 'terminal' }),
    slashRow('effort', 'Set the effort level, or show it', { hint: '[level|auto|status]', shows: 'picker' }),
    slashRow('model', 'Switch the model', { hint: '[model]', shows: 'picker' }),
    slashRow('deploy-shop', 'Deploy the shop to the test server'),
  ],
  codex: [
    slashRow('compact', 'Summarize the conversation to stay under the context limit'),
    slashRow('model', 'Choose the model and reasoning effort', { hint: '[model]', shows: 'picker' }),
    slashRow('review', 'Review my current changes and find issues', { shows: 'terminal' }),
  ],
};

// ---------------------------------------------------------------- the scripted computer

function scripted() {
  const at = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
  const levels = (ids, fallback) => ids.map((id) => ({ id, label: id[0].toUpperCase() + id.slice(1), ...(id === fallback ? { isDefault: true } : {}) }));
  const chatItem = (seq, id, kind, text, minutes) => ({ seq, id, turnId: null, kind, title: null, detail: null, status: null, text, exitCode: null, createdAt: Date.now() - minutes * 60_000, streaming: false, attachments: [] });
  const session = (id, name, cliId, kind, workspaceId, cwd, state, extra = {}) => ({
    id, historyKey: kind === 'agent' ? `hist-${id}` : null, name, cliId, kind, cwd, workspaceId, swarm: null, started: true,
    state, activity: null, question: null, questionDetail: null, choices: [], createdAt: at(40), ...extra,
  });
  const files = new Map();
  const file = (p, text, extra = {}) => files.set(p, { kind: 'file', text, size: Buffer.byteLength(text ?? ''), modifiedAt: Date.now() - 3_600_000, ...extra });
  const dir = (p) => files.set(p, { kind: 'dir', modifiedAt: Date.now() - 3_600_000 });
  dir('src'); dir('logs'); dir('docs'); dir('generated');
  for (let i = 0; i < 5002; i++) file(`generated/part-${String(i).padStart(4, '0')}.json`, '{}\n');
  file('src/cart.ts', 'export function total(items: number[]): number {\n  return items.reduce((sum, item) => sum + item, 0);\n}\n');
  file('src/app.ts', "import { total } from './cart';\n\nconsole.log(total([2, 3]));\n");
  file('README.md', '# shop-app\n\nA small shop.\n');
  file('package.json', '{\n  "name": "shop-app",\n  "private": true\n}\n');
  file('logo.png', null, { binary: true, size: 2048 });
  file('logs/build.log', null, { tooLarge: true, size: 3 * 1024 * 1024 });
  file('.gitignore', 'node_modules\n', { hidden: true });
  return {
    workspaces: [
      { id: 'ws-shop', name: 'shop-app', path: PROJECT },
      { id: 'ws-docs', name: 'docs-site', path: 'C:\\work\\docs-site' },
      { id: 'default', name: 'Other sessions', path: null },
    ],
    sessions: [
      session('s-max', 'Max', 'claude', 'agent', 'ws-shop', PROJECT, 'idle'),
      session('s-ivy', 'Ivy', 'codex', 'agent', 'ws-shop', PROJECT, 'asking', {
        question: 'Allow Bash: npm test?', questionDetail: 'npm test', choices: ['Yes', "Yes, and don't ask again for npm test", 'No'],
      }),
      session('s-term', 'PowerShell', null, 'terminal', 'default', TOOLS, 'idle'),
    ],
    transcripts: {
      's-max': [
        { id: 'u1', at: at(30), role: 'user', text: 'Add a total to the cart page.' },
        { id: 'a1', at: at(29), role: 'assistant', text: "I'll look at the cart first." },
        { id: 't1', at: at(29), role: 'tool', tool: { name: 'Read', title: 'Read src/cart.ts', detail: 'export function total(items) { … }', status: 'ok' } },
        { id: 't2', at: at(28), role: 'tool', tool: { name: 'Bash', title: 'npm test', detail: '12 passing', status: 'ok' } },
        { id: 'a2', at: at(28), role: 'assistant', text: 'The cart now shows a **total** under the list. All tests pass.\n\n```ts\nconst label = "Total";\n```' },
      ],
      's-ivy': [
        { id: 'u1', at: at(10), role: 'user', text: 'Run the tests and fix what fails.' },
        { id: 'a1', at: at(9), role: 'assistant', text: 'Running the tests first.' },
        { id: 't1', at: at(9), role: 'tool', tool: { name: 'Bash', title: 'npm test', detail: '', status: 'running' } },
      ],
      's-term': [],
    },
    screens: {
      's-max': { cols: 80, rows: 24, text: '\x1b[1m Claude Code\x1b[0m\r\n\r\n> Add a total to the cart page.\r\n\r\n The cart now shows a total under the list. All tests pass.\r\n\r\n> ' },
      's-ivy': { cols: 80, rows: 24, text: ' Codex\r\n\r\n Allow Bash: npm test?\r\n 1. Yes\r\n 2. Yes, and don\'t ask again for npm test\r\n 3. No\r\n' },
      's-term': { cols: 80, rows: 24, text: `PS ${TOOLS}> ` },
    },
    typed: {},
    conversations: {},
    // What app.info names: the part before the first dot of every method the window answers (remoteFeatures).
    features: ['agent', 'app', 'board', 'bridge', 'browser', 'chat', 'create', 'files', 'git', 'language', 'media', 'memory', 'programs', 'screen', 'sessions', 'swarm', 'terminal', 'workspaces'],
    // agent.chips, as lib/remote-agent.ts answers it for each agent: what its tile's chips show and offer.
    chips: {
      's-max': {
        cli: 'claude', supported: true, picker: false, queued: false, model: 'claude-sonnet-5', effort: 'high',
        models: [
          { id: 'claude-opus-5', label: 'Opus 5', detail: 'For the hardest work', efforts: levels(['low', 'medium', 'high', 'max'], 'high') },
          { id: 'claude-sonnet-5', label: 'Sonnet 5', isDefault: true, efforts: levels(['low', 'medium', 'high', 'max'], 'high') },
        ],
        efforts: levels(['low', 'medium', 'high', 'max'], 'high'),
        account: { chosen: 'own', accounts: [
          { id: 'own', name: 'Claude Code login', kind: 'login', isDefault: true },
          { id: 'acct-work', name: 'Work', kind: 'apiKey', isDefault: false },
        ] },
      },
      's-ivy': {
        cli: 'codex', supported: true, picker: false, queued: false, model: 'gpt-6-codex', effort: 'medium',
        models: [{ id: 'gpt-6-codex', label: 'GPT-6 Codex', isDefault: true, efforts: levels(['low', 'medium', 'high'], 'medium') }],
        efforts: levels(['low', 'medium', 'high'], 'medium'),
        account: { chosen: 'own', accounts: [{ id: 'own', name: 'Codex login', kind: 'login', isDefault: true }] },
      },
    },
    /** What the chips typed into each agent (`/model …`), in order. */
    chipCommands: {},
    /** Files that reached each agent's computer through agent.attach. */
    attached: [],
    uploads: new Map(),
    // SpaleChat, as `overview` lists it (the native ChatThreadSummary) and as its items are kept.
    chats: [{
      provider: 'claude', cwd: PROJECT, model: null, effort: null, mode: 'ask', plan: false, id: 'c-notes', title: 'Release notes', status: 'idle',
      nativeSessionId: null, createdAt: Date.now() - 3_600_000, updatedAt: Date.now() - 600_000, hasContent: true, lastError: null,
      usage: { inputTokens: 1200, outputTokens: 300, costUsd: null }, activeTurnId: null, pendingApprovals: 0,
    }],
    chatItems: {
      'c-notes': [
        chatItem(1, 'ci1', 'user', 'Draft the release notes for 2.0.', 50),
        chatItem(2, 'ci2', 'assistant', 'Here is a first draft:\n\n- A **total** on the cart page\n- Faster checkout', 49),
      ],
    },
    // Swarms, as safeSwarm (automation-contract.ts) gives them, with their messages (SwarmMessage) and each agent's session.
    swarms: [{
      workspaceId: 'sw-checkout', name: 'Checkout', rootPath: PROJECT, goal: 'Make checkout work end to end.', status: 'active', createdAt: Date.now() - 7_200_000,
      agents: [
        { id: 'ag-lead', label: 'Lead', role: 'coordinator', agentType: 'claude', model: 'claude-sonnet-5', effort: 'high', status: 'running', activityText: 'Planning', sessionId: 's-max' },
        { id: 'ag-build', label: 'Builder', role: 'builder', agentType: 'codex', model: 'gpt-6-codex', effort: 'medium', status: 'idle', sessionId: null },
      ],
      goals: [{ id: 'g1', title: 'Checkout works', status: 'active' }],
      tasks: [],
      messages: [
        // The app keeps who wrote and who it is for by label ('@operator', '@all', an agent's label), not by agent id.
        { id: 'sm1', fromAgentId: '@operator', toAgentId: '@all', content: 'Start with the payment form.', timestamp: Date.now() - 3_000_000, type: 'message' },
        { id: 'sm2', fromAgentId: 'Lead', toAgentId: 'Builder', content: 'Build the payment form in **src/pay.ts**.', timestamp: Date.now() - 2_900_000, type: 'message' },
        { id: 'sm3', fromAgentId: 'Builder', toAgentId: '@operator', content: 'The form is in; tests pass.', timestamp: Date.now() - 2_000_000, type: 'worker_done' },
      ],
    }],
    /** How long an agent works on a message before it answers. */
    replyMs: 500,
    files,
    repo: {
      branch: 'main',
      branches: ['main', 'feature/login'],
      ahead: 1,
      behind: 0,
      changes: [
        { path: 'README.md', status: 'modified', area: 'staged' },
        { path: 'src/cart.ts', status: 'modified', area: 'unstaged' },
        { path: 'notes/todo.md', status: 'untracked', area: 'untracked' },
        { path: 'src/merge.ts', status: 'conflicted', area: 'conflict' },
      ],
      commits: [
        { hash: 'c3f1a2b4d5e6f708192a3b4c5d6e7f8091a2b3c4', message: 'Show the cart total', author: 'me', minutes: 120 },
        { hash: 'b2e0f1a3c4d5e6f708192a3b4c5d6e7f8091a2b3', message: 'Add the cart page', author: 'me', minutes: 600 },
      ],
    },
    seq: 1,
  };
}

// ---------------------------------------------------------------- WebSocket frames (RFC 6455)

function encodeFrame(opcode, payload) {
  const length = payload.length;
  let head;
  if (length < 126) head = Buffer.from([0x80 | opcode, length]);
  else if (length < 65536) { head = Buffer.alloc(4); head[0] = 0x80 | opcode; head[1] = 126; head.writeUInt16BE(length, 2); }
  else { head = Buffer.alloc(10); head[0] = 0x80 | opcode; head[1] = 127; head.writeBigUInt64BE(BigInt(length), 2); }
  return Buffer.concat([head, payload]);
}

/** Reads whole frames from what arrived so far; client frames are always masked. Returns false on a broken frame. */
function readFrames(conn, chunk, onMessage) {
  conn.buffer = Buffer.concat([conn.buffer, chunk]);
  for (;;) {
    const b = conn.buffer;
    if (b.length < 2) return true;
    const fin = (b[0] & 0x80) !== 0;
    const opcode = b[0] & 0x0f;
    const masked = (b[1] & 0x80) !== 0;
    let length = b[1] & 0x7f;
    let at = 2;
    if (length === 126) { if (b.length < 4) return true; length = b.readUInt16BE(2); at = 4; }
    else if (length === 127) { if (b.length < 10) return true; length = Number(b.readBigUInt64BE(2)); at = 10; }
    if (!masked || length > MAX_MESSAGE) return false;
    if (b.length < at + 4 + length) return true;
    const mask = b.subarray(at, at + 4);
    const data = Buffer.from(b.subarray(at + 4, at + 4 + length));
    for (let i = 0; i < data.length; i++) data[i] ^= mask[i & 3];
    conn.buffer = b.subarray(at + 4 + length);
    if (opcode >= 8) onMessage(opcode, data);
    else if (opcode === 0) {
      conn.parts.push(data);
      if (fin) { onMessage(conn.partOpcode, Buffer.concat(conn.parts)); conn.parts = []; }
    } else if (fin) onMessage(opcode, data);
    else { conn.partOpcode = opcode; conn.parts = [data]; }
  }
}

// ---------------------------------------------------------------- the listener

export async function startWebLinkMock({ dist, port = 0, token = MOCK_TOKEN, pingMs = 25_000, log = () => undefined } = {}) {
  const root = path.resolve(dist);
  if (!fs.existsSync(path.join(root, 'web.html'))) throw new Error(`There is no web.html in ${root}. Build the page first.`);
  let state = scripted();
  const conns = new Set();
  const calls = [];
  let refusing = false;
  let wrong = [];
  let lockedUntil = 0;
  let nextConn = 1;
  let language = 'en';

  const server = http.createServer((req, res) => {
    const host = req.headers.host ?? '';
    const own = [`127.0.0.1:${server.address().port}`, `localhost:${server.address().port}`];
    if (!own.includes(host)) { res.writeHead(421, { 'Content-Type': 'text/plain' }); res.end('Wrong host.'); return; }
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); res.end(); return; }
    let wanted;
    try { wanted = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400); res.end(); return; }
    if (wanted === '/' || wanted === '/web.html') wanted = '/web.html';
    const file = path.resolve(root, `.${wanted}`);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain', 'X-Content-Type-Options': 'nosniff' });
      res.end('Not found.');
      return;
    }
    const headers = {
      'Content-Type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
      'Content-Security-Policy': CSP,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      ...(wanted === '/web.html' ? { 'Cache-Control': 'no-store' } : {}),
    };
    res.writeHead(200, headers);
    if (req.method === 'HEAD') res.end();
    else fs.createReadStream(file).pipe(res);
  });

  server.on('upgrade', (req, socket) => {
    const address = server.address().port;
    const host = req.headers.host ?? '';
    const origin = req.headers.origin ?? '';
    const ownHost = host === `127.0.0.1:${address}` || host === `localhost:${address}`;
    const refuse = (status, text) => { socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); };
    if (new URL(req.url, 'http://x').pathname !== '/link') return refuse(404, 'Not Found');
    if (!ownHost || origin !== `http://${host}`) return refuse(403, 'Forbidden');
    if (refusing || Date.now() < lockedUntil) return refuse(503, 'Service Unavailable');
    const key = req.headers['sec-websocket-key'];
    if (!key || String(req.headers.upgrade).toLowerCase() !== 'websocket') return refuse(400, 'Bad Request');
    const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.setNoDelay(true);
    const conn = { id: nextConn++, socket, buffer: Buffer.alloc(0), parts: [], partOpcode: 1, proved: false, heard: Date.now(), watchingSessions: false, terminals: new Set(), closed: false };
    conns.add(conn);
    log(`page ${conn.id} connected`);
    const proveBy = setTimeout(() => { if (!conn.proved) close(conn, REFUSED, 'No key in time.'); }, 10_000);
    const ping = setInterval(() => {
      if (Date.now() - conn.heard > SILENT_MS) { socket.destroy(); return; }
      write(conn, 9, Buffer.alloc(0));
    }, pingMs);
    socket.on('data', (chunk) => {
      conn.heard = Date.now();
      const whole = readFrames(conn, chunk, (opcode, data) => {
        if (opcode === 8) { close(conn, data.length >= 2 ? data.readUInt16BE(0) : 1000, ''); return; }
        if (opcode === 9) { write(conn, 10, data); return; }
        if (opcode === 10) return;
        if (opcode !== 1) { close(conn, 1003, 'Text only.'); return; }
        message(conn, data.toString('utf8'));
      });
      if (!whole) close(conn, 1009, 'Frame too large or not masked.');
    });
    const gone = () => {
      clearTimeout(proveBy); clearInterval(ping);
      conn.closed = true;
      conns.delete(conn);
      log(`page ${conn.id} gone`);
    };
    socket.on('close', gone);
    socket.on('error', () => socket.destroy());
  });

  function write(conn, opcode, payload) {
    if (!conn.closed && !conn.socket.destroyed) conn.socket.write(encodeFrame(opcode, payload));
  }
  function send(conn, value) { write(conn, 1, Buffer.from(JSON.stringify(value), 'utf8')); }
  function close(conn, code, reason) {
    if (conn.closed) return;
    const payload = Buffer.alloc(2 + Buffer.byteLength(reason));
    payload.writeUInt16BE(code, 0);
    payload.write(reason, 2);
    write(conn, 8, payload);
    conn.closed = true;
    conn.socket.end();
    setTimeout(() => conn.socket.destroy(), 200);
  }
  const push = (conn, event) => send(conn, { event });
  const toSessionWatchers = (event) => { for (const conn of conns) if (conn.proved && conn.watchingSessions) push(conn, event); };
  const toTerminalWatchers = (sessionId, event) => { for (const conn of conns) if (conn.proved && conn.terminals.has(sessionId)) push(conn, event); };

  function message(conn, text) {
    let value;
    try { value = JSON.parse(text); } catch { close(conn, 1007, 'Not JSON.'); return; }
    if (!conn.proved) {
      const given = typeof value?.token === 'string' ? value.token : '';
      const same = given.length === token.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(token));
      if (!same) {
        wrong = [...wrong.filter((t) => Date.now() - t < 60_000), Date.now()];
        if (wrong.length >= 5) lockedUntil = Date.now() + 60_000;
        send(conn, { ok: false, error: 'This link is not valid any more. Open the link from Settings in SpaleStudio again.' });
        close(conn, REFUSED, 'Refused.');
        return;
      }
      conn.proved = true;
      send(conn, { ok: true, computer: 'lab-pc', user: 'me', version: '1.8.83' });
      return;
    }
    const { id, method, params = {} } = value ?? {};
    calls.push({ method, params, at: Date.now() });
    Promise.resolve().then(() => answer(conn, String(method), params)).then(
      (result) => { if (id != null) send(conn, { id, result: result ?? null }); },
      (failure) => { if (id != null) send(conn, { id, error: failure instanceof Error ? failure.message : String(failure) }); },
    );
  }

  // ------------------------------------------------------------ the protocol

  const sessionNamed = (id) => {
    const session = state.sessions.find((s) => s.id === id);
    if (!session) throw new Error('There is no session with that id.');
    return session;
  };
  const workspacesOut = () => state.workspaces.map((w) => ({ ...w, sessionIds: state.sessions.filter((s) => s.workspaceId === w.id).map((s) => s.id) }));
  const changed = (session) => { toSessionWatchers({ kind: 'session', session: { ...session } }); sendWaitingPick(session); };
  const toEveryone = (event) => { for (const conn of conns) if (conn.proved) push(conn, event); };
  const agentNamed = (id) => {
    const session = sessionNamed(id);
    if (session.kind !== 'agent') throw new Error('That session is a terminal, not an agent.');
    return session;
  };
  const chipsOf = (session) => {
    const own = state.chips[session.id];
    if (!own) return { cli: session.cliId ?? '', supported: false, picker: false, queued: false, model: '', effort: '', models: [], efforts: [], account: null };
    const { waiting, ...chips } = own;
    return JSON.parse(JSON.stringify(chips));
  };
  const chatNamed = (id) => {
    const chat = state.chats.find((c) => c.id === id);
    if (!chat) throw new Error('That conversation is not here any more.');
    return chat;
  };
  const swarmNamed = (id) => {
    const swarm = state.swarms.find((s) => s.workspaceId === id);
    if (!swarm) throw new Error('That Swarm is not here any more.');
    return swarm;
  };
  const safeName = (name) => {
    const leaf = String(name).split(/[\\/]/).pop() ?? '';
    let clean = [...leaf].map((c) => (/[A-Za-z0-9._-]/.test(c) ? c : '-')).join('').replace(/-{2,}/g, '-').replace(/^[-.]+|[-.]+$/g, '');
    if (clean.length > 80) clean = clean.slice(clean.length - 80).replace(/^[-.]+/, '');
    if (!clean || /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(clean)) clean = `file${clean ? `-${clean}` : ''}`;
    return clean;
  };
  const transcriptChanged = (sessionId) => toSessionWatchers({ kind: 'transcript', sessionId, cursor: '' });
  const addItem = (sessionId, item) => { state.transcripts[sessionId] ??= []; state.transcripts[sessionId].push({ at: now(), ...item }); transcriptChanged(sessionId); };
  const later = (ms, run) => setTimeout(run, ms);

  function page(sessionId, request) {
    const items = state.transcripts[sessionId] ?? [];
    const conversation = state.conversations[sessionId] ?? `conv-${sessionId}`;
    const limit = Number.isInteger(request.limit) && request.limit > 0 ? Math.min(request.limit, 200) : 60;
    const encode = (itemId) => `${encodeURIComponent(conversation)}|${encodeURIComponent(itemId)}`;
    let previous = null;
    if (typeof request.after === 'string' && request.after.split('|').length === 2) {
      const [c, i] = request.after.split('|');
      previous = { conversation: decodeURIComponent(c), itemId: decodeURIComponent(i) };
    }
    let start = -1;
    let reset = !!request.after;
    if (previous && previous.conversation === conversation) {
      const found = previous.itemId ? items.findIndex((item) => item.id === previous.itemId) : -1;
      if (!previous.itemId || found >= 0) { start = found + 1; reset = false; }
    }
    const latest = start < 0;
    if (latest) start = Math.max(0, items.length - limit);
    const slice = items.slice(start, start + limit);
    const end = start + slice.length;
    const unsettled = (item) => item.id === 'screen' || item.tool?.status === 'running' || item.running === true;
    const open = items.findIndex((item, index) => index >= start && unsettled(item));
    const settled = open >= 0 && open < end ? open : end;
    return { items: slice, cursor: encode(settled > 0 ? items[settled - 1].id : ''), more: end < items.length, reset, truncated: latest && start > 0 };
  }

  const folderOk = (folder) => {
    const f = String(folder ?? '');
    // The folders the folder rule names: those of workspaces.list and create.options.
    const known = [...state.workspaces.map((w) => w.path), PROJECT, TOOLS].filter(Boolean);
    if (!known.some((k) => f === k || f.startsWith(`${k}\\`))) throw new Error('SpaleStudio has no project in that folder. workspaces.list and create.options name the folders it knows.');
    return f;
  };
  const pathOk = (p, empty = false) => {
    const value = String(p ?? '');
    if (!empty && !value) throw new Error('Say which file or folder: a path inside the folder.');
    if (/^[\\/]/.test(value) || value.includes(':')) throw new Error('A path is relative to the folder: no drive, no colon, no / at the start.');
    if (value.split(/[\\/]/).some((part) => part === '..')) throw new Error('A path may not leave the folder.');
    return value.replace(/\/+$/, '');
  };
  /** files.read and files.list may look inside .git; nothing changes it. */
  const notGit = (p) => { if (p.toLowerCase().split('/').includes('.git')) throw new Error('Git keeps its own files in .git; files.* does not change them.'); return p; };
  const entryOf = (p, node) => ({
    name: p.split('/').pop(), path: p, isDirectory: node.kind === 'dir', isFile: node.kind === 'file', size: node.size ?? 0,
    modifiedAt: node.modifiedAt, createdAt: node.modifiedAt, extension: node.kind === 'file' && p.includes('.') ? p.slice(p.lastIndexOf('.')) : '',
    isHidden: !!node.hidden, isSymlink: false,
  });
  const gitLetters = (c) => {
    if (c.area === 'conflict') return 'UU';
    if (c.status === 'untracked') return '??';
    const letter = { modified: 'M', added: 'A', deleted: 'D', renamed: 'R' }[c.status] ?? 'M';
    return c.area === 'staged' ? `${letter}.` : `.${letter}`;
  };
  const gitStatus = () => {
    const r = state.repo;
    return {
      root: PROJECT, name: 'shop-app', currentBranch: r.branch,
      // As the app sends them: Git's own two letters for `status`, and `conflict` for a conflict's area.
      files: r.changes.map((c) => ({ ...c, name: c.path.split('/').pop(), status: gitLetters(c) })),
      remotes: [{ name: 'origin', url: 'https://example.invalid/shop-app.git' }],
      ahead: r.ahead, behind: r.behind, isClean: r.changes.length === 0, hasConflicts: false,
    };
  };
  const commitInfo = (c) => ({ hash: c.hash, shortHash: c.hash.slice(0, 7), author: c.author, email: 'me@example.invalid', date: new Date(Date.now() - c.minutes * 60_000).toISOString(), message: c.message, refs: '' });

  const methods = {
    'app.info': () => ({ version: '1.8.83', computer: 'lab-pc', user: 'me', platform: 'windows', protocol: 1, features: state.features }),
    'language.get': () => ({ language, active: language, available: ['en', 'zh-CN'], system: 'en' }),
    'workspaces.list': () => ({ workspaces: workspacesOut() }),
    'sessions.list': () => ({ sessions: state.sessions.map((s) => ({ ...s })) }),
    'sessions.watch': (p, conn) => {
      const first = !conn.watchingSessions;
      conn.watchingSessions = true;
      if (first) setTimeout(() => state.sessions.forEach((s) => push(conn, { kind: 'session', session: { ...s } })), 50);
      return { ok: true };
    },
    'session.transcript': (p) => { sessionNamed(p.sessionId); return page(p.sessionId, p); },
    'session.send': (p) => {
      const session = sessionNamed(p.sessionId);
      const text = String(p.text ?? '').trim();
      if (!text) throw new Error('There is nothing to send.');
      if (session.state === 'ended') throw new Error('That session has ended.');
      if (session.state === 'asking') throw new Error('The agent is waiting for an answer. Answer it first (session.answer).');
      const n = state.seq++;
      addItem(session.id, { id: `wu${n}`, role: 'user', text });
      Object.assign(session, { state: 'working', activity: 'Thinking' });
      changed(session);
      later(state.replyMs, () => {
        if (session.state !== 'working') return;
        addItem(session.id, { id: `wa${n}`, role: 'assistant', text: `Done: ${text}` });
        Object.assign(session, { state: 'idle', activity: null });
        changed(session);
      });
      return { ok: true };
    },
    'session.answer': (p) => {
      const session = sessionNamed(p.sessionId);
      if (session.state !== 'asking' || !session.choices.length) throw new Error('The agent is not asking anything right now.');
      const given = String(p.answer ?? '').trim();
      const index = /^\d+$/.test(given) ? Number(given) - 1 : session.choices.findIndex((c) => c === given);
      if (index < 0 || index >= session.choices.length) throw new Error('That is not one of the answers on screen.');
      state.answered = { sessionId: session.id, choice: session.choices[index] };
      Object.assign(session, { state: 'working', activity: 'Running npm test', question: null, questionDetail: null, choices: [] });
      const running = state.transcripts[session.id].find((item) => item.tool?.status === 'running');
      if (running) { running.tool = { ...running.tool, status: 'ok', detail: '12 passing' }; transcriptChanged(session.id); }
      changed(session);
      later(400, () => {
        addItem(session.id, { id: `wa${state.seq++}`, role: 'assistant', text: 'All 12 tests pass.' });
        Object.assign(session, { state: 'idle', activity: null });
        changed(session);
      });
      return { ok: true };
    },
    'session.interrupt': (p) => { const session = sessionNamed(p.sessionId); Object.assign(session, { state: 'idle', activity: null }); changed(session); return { ok: true }; },
    'session.close': (p) => {
      sessionNamed(p.sessionId);
      state.sessions = state.sessions.filter((s) => s.id !== p.sessionId);
      toSessionWatchers({ kind: 'session-closed', sessionId: p.sessionId });
      return { ok: true };
    },
    'create.options': () => ({
      providers: [{ id: 'claude', name: 'Claude' }], folders: [PROJECT, TOOLS], roles: [],
      clis: [{ id: 'claude', name: 'Claude Code' }, { id: 'codex', name: 'Codex' }],
      shells: [{ id: 'pwsh', label: 'PowerShell', default: true }, { id: 'cmd', label: 'Command Prompt', default: false }],
    }),
    'session.create': (p) => {
      const kind = p.kind === 'terminal' ? 'terminal' : 'agent';
      if (p.workspaceId === 'ws-docs') throw new Error('New tabs open in the workspace on screen. Open that workspace in SpaleStudio first.');
      const cwd = folderOk(p.cwd || PROJECT);
      const id = `s-new${state.seq++}`;
      const cli = kind === 'agent' ? String(p.cli || 'claude') : null;
      const session = {
        id, historyKey: null, name: String(p.name || (kind === 'agent' ? 'Nova' : 'PowerShell')), cliId: cli, kind, cwd,
        workspaceId: p.workspaceId || (cwd.startsWith(PROJECT) ? 'ws-shop' : 'default'), swarm: null, started: true,
        state: 'idle', activity: null, question: null, questionDetail: null, choices: [], createdAt: now(),
      };
      state.sessions.push(session);
      state.transcripts[id] = [];
      state.screens[id] = { cols: 80, rows: 24, text: kind === 'agent' ? '> ' : `PS ${cwd}> ` };
      changed(session);
      if (kind === 'agent' && String(p.prompt ?? '').trim()) later(100, () => addItem(id, { id: `wu${state.seq++}`, role: 'user', text: String(p.prompt).trim() }));
      return { sessionId: id };
    },
    'terminal.list': () => state.sessions.map((s) => ({ id: s.id, name: s.name, type: s.kind, cliId: s.cliId, isActive: s.state !== 'ended' })),
    'terminal.watch': (p, conn) => {
      const session = sessionNamed(p.sessionId);
      if (!conn.terminals.has(session.id)) {
        conn.terminals.add(session.id);
        const screen = state.screens[session.id];
        setTimeout(() => push(conn, { kind: 'terminal', sessionId: session.id, screen: screen.text, cols: screen.cols, rows: screen.rows }), 30);
      }
      return { ok: true };
    },
    'terminal.unwatch': (p, conn) => { conn.terminals.delete(p.sessionId); return { ok: true }; },
    'terminal.write': (p) => {
      const session = sessionNamed(p.sessionId);
      if (session.state === 'ended') throw new Error('That session has ended.');
      const data = String(p.data ?? '');
      if (data.length > 8000) throw new Error('Send at most 8000 characters at a time.');
      state.typed[session.id] = (state.typed[session.id] ?? '') + data;
      const screen = state.screens[session.id];
      const shown = data.replace(/\x1b\[[0-9;]*[A-Za-z~]|\x1b./g, '').replace(/\r/g, `\r\n${session.kind === 'terminal' ? `PS ${session.cwd}> ` : '> '}`).replace(/[\x00-\x08\x0b-\x0c\x0e-\x1f\x7f]/g, '');
      if (shown) {
        screen.text += shown;
        toTerminalWatchers(session.id, { kind: 'terminal-data', sessionId: session.id, data: shown, cols: screen.cols, rows: screen.rows });
      }
      return { ok: true };
    },

    'git.status': (p) => { folderOk(p.folder); return { repo: PROJECT, status: gitStatus() }; },
    'git.diff': (p) => {
      folderOk(p.folder);
      const change = state.repo.changes.find((c) => c.path === p.path);
      if (!change) return { diff: null };
      return { diff: { path: p.path, additions: 1, deletions: 1, hunks: [{ oldStart: 1, oldCount: 3, newStart: 1, newCount: 3, lines: [
        { type: 'context', content: 'export function total(items: number[]): number {', oldLineNumber: 1, newLineNumber: 1 },
        { type: 'remove', content: '  return items.reduce((a, b) => a + b);', oldLineNumber: 2 },
        { type: 'add', content: '  return items.reduce((sum, item) => sum + item, 0);', newLineNumber: 2 },
        { type: 'context', content: '}', oldLineNumber: 3, newLineNumber: 3 },
      ] }] } };
    },
    'git.log': (p) => { folderOk(p.folder); return { commits: state.repo.commits.slice(0, p.limit || 50).map(commitInfo) }; },
    'git.commitDetail': (p) => {
      folderOk(p.folder);
      const c = state.repo.commits.find((x) => x.hash === p.oid);
      if (!c) throw new Error('There is no commit with that id.');
      return { oid: c.hash, shortOid: c.hash.slice(0, 7), authorName: c.author, authorEmail: 'me@example.invalid', timestamp: commitInfo(c).date, summary: c.message, body: '', parents: [], warnings: [],
        files: [{ path: 'src/cart.ts', oldPath: null, changeType: 'modified', isSensitive: false, risk: 'low' }] };
    },
    'git.branches': (p) => { folderOk(p.folder); return { branches: state.repo.branches.map((name) => ({ name, isRemote: false, isCurrent: name === state.repo.branch })) }; },
    'git.stage': (p) => {
      folderOk(p.folder);
      const all = p.paths === 'all';
      for (const c of state.repo.changes) if (all || (Array.isArray(p.paths) && p.paths.includes(c.path))) { c.area = 'staged'; if (c.status === 'untracked') c.status = 'added'; }
      return { success: true };
    },
    'git.unstage': (p) => {
      folderOk(p.folder);
      for (const c of state.repo.changes) if (p.paths.includes(c.path) && c.area === 'staged') { if (c.status === 'added') { c.status = 'untracked'; c.area = 'untracked'; } else c.area = 'unstaged'; }
      return { success: true };
    },
    'git.discard': (p) => { folderOk(p.folder); state.repo.changes = state.repo.changes.filter((c) => !(p.paths.includes(c.path) && c.area !== 'staged')); return { success: true }; },
    'git.commit': (p) => {
      folderOk(p.folder);
      if (!String(p.message ?? '').trim()) throw new Error('A commit needs a message.');
      if (!state.repo.changes.some((c) => c.area === 'staged')) return { success: false, error: 'Nothing is staged to commit.' };
      const hash = crypto.createHash('sha1').update(String(p.message) + state.seq++).digest('hex');
      state.repo.commits.unshift({ hash, message: String(p.message).trim(), author: 'me', minutes: 0 });
      state.repo.changes = state.repo.changes.filter((c) => c.area !== 'staged');
      state.repo.ahead += 1;
      return { success: true, hash };
    },
    'git.push': (p) => { folderOk(p.folder); if (p.force === true) throw new Error('A forced push is not done from another computer.'); state.repo.ahead = 0; return { success: true, output: 'To example.invalid:shop-app.git\n   b2e0f1a..c3f1a2b  main -> main' }; },
    'git.pull': (p) => { folderOk(p.folder); return { success: true, output: 'Already up to date.' }; },
    'git.fetch': (p) => { folderOk(p.folder); return { success: true }; },
    'git.switch': (p) => {
      folderOk(p.folder);
      if (!state.repo.branches.includes(p.branch)) return { success: false, error: `There is no branch named ${p.branch}.` };
      state.repo.branch = p.branch;
      return { success: true };
    },
    'git.createBranch': (p) => {
      folderOk(p.folder);
      if (state.repo.branches.includes(p.name)) return { success: false, error: `A branch named ${p.name} already exists.` };
      state.repo.branches.push(p.name);
      if (p.checkout) state.repo.branch = p.name;
      return { success: true };
    },

    'files.list': (p) => {
      folderOk(p.folder);
      const dir = pathOk(p.path, true);
      if (dir && state.files.get(dir)?.kind !== 'dir') throw new Error('That folder is not there.');
      const all = [...state.files.entries()].filter(([key]) => (dir ? key.startsWith(`${dir}/`) && !key.slice(dir.length + 1).includes('/') : !key.includes('/'))).map(([key, node]) => entryOf(key, node));
      all.sort((x, y) => Number(y.isDirectory) - Number(x.isDirectory) || x.name.localeCompare(y.name));
      const entries = all.slice(0, LIST_MOST);
      return { path: dir, entries, ...(all.length > entries.length ? { truncated: true, total: all.length } : {}) };
    },
    'files.read': (p) => {
      folderOk(p.folder);
      const file = pathOk(p.path);
      const node = state.files.get(file);
      if (!node || node.kind !== 'file') throw new Error('That file is not there.');
      return { path: file, size: node.size, modifiedAt: node.modifiedAt, ...(node.binary ? { binary: true } : node.tooLarge ? { tooLarge: true } : { text: node.text }) };
    },
    'files.write': (p) => {
      folderOk(p.folder);
      const file = notGit(pathOk(p.path));
      const node = state.files.get(file);
      if (!node || node.kind !== 'file') throw new Error('That file is not there.');
      if (p.modifiedAt != null && p.modifiedAt !== node.modifiedAt) throw new Error('The file changed since it was read. Read it again before writing.');
      Object.assign(node, { text: String(p.text ?? ''), size: Buffer.byteLength(String(p.text ?? '')), modifiedAt: Math.max(Date.now(), node.modifiedAt + 1) });
      return { ok: true, modifiedAt: node.modifiedAt };
    },
    'files.create': (p) => {
      folderOk(p.folder);
      const file = notGit(pathOk(p.path));
      if (state.files.has(file)) throw new Error('Something with that name is already here.');
      state.files.set(file, p.directory ? { kind: 'dir', modifiedAt: Date.now() } : { kind: 'file', text: '', size: 0, modifiedAt: Date.now() });
      return { ok: true };
    },
    'files.rename': (p) => {
      folderOk(p.folder);
      const from = notGit(pathOk(p.path));
      const to = notGit(pathOk(p.to));
      if (!state.files.has(from)) throw new Error('That file is not there.');
      if (state.files.has(to)) throw new Error('Something with that name is already here.');
      for (const [key, node] of [...state.files.entries()]) {
        if (key === from || key.startsWith(`${from}/`)) { state.files.delete(key); state.files.set(to + key.slice(from.length), node); }
      }
      return { ok: true };
    },
    'files.delete': (p) => {
      folderOk(p.folder);
      const file = notGit(pathOk(p.path));
      if (!state.files.has(file)) throw new Error('That file is not there.');
      for (const key of [...state.files.keys()]) if (key === file || key.startsWith(`${file}/`)) state.files.delete(key);
      return { ok: true };
    },

    // ---------------------------------------------------------- the agent's chat face (lib/remote-agent.ts)
    'agent.chips': (p) => chipsOf(agentNamed(p.sessionId)),
    'agent.pick': (p) => {
      const session = agentNamed(p.sessionId);
      const chips = chipsOf(session);
      const chip = String(p.chip ?? '');
      if (session.state === 'ended') throw new Error('That session has ended.');
      if (chip === 'account') {
        if (!chips.account) throw new Error(`${session.cliId === 'codex' ? 'Codex' : 'Claude Code'} has no accounts to choose from in SpaleStudio.`);
        if (!chips.account.accounts.some((one) => one.id === p.id)) throw new Error('That account is not in the list agent.chips gives.');
        state.chips[session.id].account.chosen = p.id;
        return { ...chipsOf(session), terminal: false };
      }
      if (chip !== 'model' && chip !== 'effort') throw new Error('chip is "model", "effort" or "account".');
      if (!chips.supported) throw new Error(`The model of ${session.cliId} is not chosen from SpaleStudio.`);
      const own = state.chips[session.id];
      let command;
      if (chips.picker) command = chip === 'model' ? '/models' : '/variants';
      else {
        const id = String(p.id ?? '').trim();
        const listed = chip === 'model' ? [chips.model, ...chips.models.map((one) => one.id)] : chips.efforts.map((one) => one.id);
        if (!id || !listed.includes(id)) throw new Error(chip === 'model' ? 'That model is not in the list agent.chips gives.' : 'That level is not in the list agent.chips gives.');
        if (chips[chip] === id) return { ...chipsOf(session), terminal: false };
        own[chip] = id;
        if (chip === 'model') own.efforts = own.models.find((one) => one.id === id)?.efforts ?? own.efforts;
        command = chip === 'model' ? `/model ${id}` : session.cliId === 'codex' ? `/model --reasoning=${id}` : `/effort ${id}`;
      }
      // Typed into the agent at once when it is free, else when its turn ends (sessions.watch tells that).
      const send = () => { (state.chipCommands[session.id] ??= []).push(command); own.queued = false; };
      if (session.state === 'idle') { send(); return { ...chipsOf(session), terminal: !!chips.picker }; }
      own.queued = true;
      own.waiting = send;
      return { ...chipsOf(session), terminal: false };
    },
    'agent.commands': (p) => {
      const session = agentNamed(p.sessionId);
      return { cli: session.cliId, rows: COMMAND_ROWS[session.cliId] ?? [] };
    },
    'agent.attach': (p, conn) => {
      if (typeof p.data !== 'string') throw new Error('data is the file in base64.');
      if (p.data.length > ATTACH_PART / 3 * 4) throw new Error('A part of a file is at most 2097150 bytes.');
      const data = p.data;
      if (data.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) throw new Error('data is the file in base64.');
      const parts = p.parts === undefined ? 1 : Number(p.parts);
      const part = p.part === undefined ? 0 : Number(p.part);
      const bytes = Buffer.from(data, 'base64').length;
      if (!Number.isInteger(parts) || parts < 1 || parts > Math.ceil(ATTACH_MOST / ATTACH_PART) || !Number.isInteger(part) || part < 0 || part >= parts) throw new Error('part and parts number the pieces of one file, from 0.');
      if (bytes > ATTACH_PART) throw new Error('A part of a file is at most 2097150 bytes.');
      if (part < parts - 1 && bytes !== ATTACH_PART) throw new Error('Every part of a file but its last is 2097150 bytes.');
      let upload;
      let uploadId = String(p.upload ?? '');
      if (part === 0) {
        const session = agentNamed(p.sessionId);
        if (session.state === 'ended') throw new Error('That session has ended.');
        const name = String(p.name ?? '').trim();
        if (!name) throw new Error('Give the file a name.');
        upload = { conn: conn.id, sessionId: session.id, name, parts, next: 0, data: [], bytes: 0 };
        uploadId = crypto.randomUUID();
        state.uploads.set(uploadId, upload);
      } else {
        upload = state.uploads.get(uploadId);
        if (!upload || upload.conn !== conn.id || upload.sessionId !== p.sessionId) throw new Error('That file is not on its way any more. Send it again.');
      }
      if (part !== upload.next || parts !== upload.parts) { state.uploads.delete(uploadId); throw new Error('The parts of that file came out of order. Send it again.'); }
      upload.data.push(data); upload.bytes += bytes; upload.next += 1;
      if (upload.bytes > ATTACH_MOST) { state.uploads.delete(uploadId); throw new Error('Each attachment must be 20 MiB or smaller.'); }
      if (upload.next < upload.parts) return { upload: uploadId, received: upload.next };
      state.uploads.delete(uploadId);
      const session = agentNamed(upload.sessionId);
      // Kept in the agent's project, in a folder Git leaves alone, under a name any computer takes.
      const at = `${session.cwd}\\.spale\\web-files\\${crypto.randomBytes(6).toString('hex')}\\${safeName(upload.name)}`;
      state.attached.push({ sessionId: session.id, path: at, size: upload.bytes, sha1: crypto.createHash('sha1').update(Buffer.from(upload.data.join(''), 'base64')).digest('hex') });
      return { path: at, insert: /[\s&()[\]{}^=;!'+,`~]/.test(at) ? `"${at}"` : at, there: false, name: upload.name, size: upload.bytes };
    },

    // ---------------------------------------------------------- SpaleChat and Swarm (remote-control.ts)
    overview: () => ({
      swarms: state.swarms.map(({ messages, ...swarm }) => ({ ...swarm, agents: swarm.agents.map(({ sessionId, ...agent }) => agent) })),
      chats: state.chats.map((chat) => ({ ...chat })),
    }),
    'chat.read': (p) => {
      const chat = chatNamed(p.id);
      return { id: chat.id, title: chat.title, provider: chat.provider, status: chat.status, items: (state.chatItems[chat.id] ?? []).slice(-100).map((item) => ({ id: item.id, kind: item.kind, text: item.text.slice(0, 8000), title: item.title ?? null, at: item.createdAt, streaming: !!item.streaming })) };
    },
    'chat.send': (p) => {
      const chat = chatNamed(p.id);
      const text = String(p.text ?? '');
      if (!text.trim()) throw new Error('Write something to send.');
      const items = (state.chatItems[chat.id] ??= []);
      const n = state.seq++;
      items.push({ seq: items.length + 1, id: `cu${n}`, turnId: `turn${n}`, kind: 'user', title: null, detail: null, status: null, text, exitCode: null, createdAt: Date.now(), streaming: false, attachments: [] });
      Object.assign(chat, { status: 'running', activeTurnId: `turn${n}`, updatedAt: Date.now() });
      toEveryone({ kind: 'chat' });
      later(state.replyMs, () => {
        items.push({ seq: items.length + 1, id: `ca${n}`, turnId: `turn${n}`, kind: 'assistant', title: null, detail: null, status: null, text: `Noted: ${text}`, exitCode: null, createdAt: Date.now(), streaming: false, attachments: [] });
        Object.assign(chat, { status: 'idle', activeTurnId: null, updatedAt: Date.now() });
        toEveryone({ kind: 'chat' });
      });
      return { ok: true, turnId: `turn${n}` };
    },
    'swarm.read': (p) => {
      const swarm = swarmNamed(p.id);
      return { ...swarm, agents: swarm.agents.map((agent) => ({ ...agent, sessionId: agent.sessionId ?? null })), messages: swarm.messages.slice(-100).map((m) => ({ ...m, content: m.content.slice(0, 8000) })) };
    },
    'swarm.send': (p) => {
      const swarm = swarmNamed(p.id);
      const wanted = String(p.target ?? '') || 'all';
      const target = wanted === 'all' ? '@all' : swarm.agents.find((a) => a.id === wanted || a.label === wanted)?.label;
      if (!target) throw new Error('No agent of that name in this Swarm.');
      const text = String(p.text ?? '');
      if (!text.trim()) throw new Error('Write something to send.');
      const to = target === '@all' ? swarm.agents : swarm.agents.filter((a) => a.label === target);
      swarm.messages.push({ id: `sm${state.seq++}`, fromAgentId: '@operator', toAgentId: target, content: text.trim(), timestamp: Date.now(), type: 'message' });
      toEveryone({ kind: 'swarm' });
      return { delivery: to.map((a) => ({ label: a.label, state: a.status === 'running' ? 'busy' : 'typed' })) };
    },
    'swarm.stop': (p) => {
      const swarm = swarmNamed(p.id);
      swarm.status = 'idle';
      for (const agent of swarm.agents) agent.status = 'done';
      toEveryone({ kind: 'swarm' });
      const { messages, ...safe } = swarm;
      return { ...safe, agents: safe.agents.map(({ sessionId, ...agent }) => agent) };
    },
    'swarm.resume': (p) => {
      const swarm = swarmNamed(p.id);
      swarm.status = 'active';
      for (const agent of swarm.agents) agent.status = 'running';
      toEveryone({ kind: 'swarm' });
      const { messages, ...safe } = swarm;
      return { ...safe, agents: safe.agents.map(({ sessionId, ...agent }) => agent) };
    },
  };

  /** A chip pick that waited for the agent's turn to end goes out once it is free, as the window's chips send it. */
  function sendWaitingPick(session) {
    const own = state.chips[session.id];
    if (session.state === 'idle' && own?.waiting) { const send = own.waiting; delete own.waiting; send(); }
  }

  function answer(conn, method, params) {
    const run = methods[method];
    if (!run) throw new Error('This SpaleStudio does not do that.');
    return run(params ?? {}, conn);
  }

  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  const actual = server.address().port;
  return {
    port: actual,
    token,
    origin: `http://127.0.0.1:${actual}`,
    link: `http://127.0.0.1:${actual}/#k=${token}`,
    calls,
    get state() { return state; },
    /** Calls made since `from` (an index into calls) with this method. */
    called: (method, from = 0) => calls.slice(from).filter((c) => c.method === method),
    /** Ends every page's connection as a dropped network would: no close frame. */
    dropAll() { for (const conn of conns) conn.socket.destroy(); },
    /** While on, /link refuses new pages, so a dropped page keeps trying. */
    refuseConnections(on) { refusing = !!on; },
    /** Changes a file "on that computer", as another program would. */
    changeFile(file, text) { const node = state.files.get(file); Object.assign(node, { text, size: Buffer.byteLength(text), modifiedAt: node.modifiedAt + 5_000 }); },
    /** The agent starts another conversation (a /clear, a resumed session): a cursor into the old one is reset. */
    newConversation(sessionId, items) {
      state.conversations[sessionId] = `conv-${sessionId}-${state.seq++}`;
      state.transcripts[sessionId] = items.map((item) => ({ at: now(), ...item }));
      transcriptChanged(sessionId);
    },
    connected: () => [...conns].filter((c) => c.proved).length,
    /** How many times a page has opened /link. */
    opened: () => nextConn - 1,
    /** Changes what an agent's chips show (agent.chips), as the window working it out again would. */
    setChips(sessionId, patch) { Object.assign(state.chips[sessionId], patch); },
    /** The language SpaleStudio on "that computer" speaks (language.get). */
    setLanguage(code) { language = code; },
    reset() { state = scripted(); wrong = []; lockedUntil = 0; language = 'en'; },
    close: () => new Promise((resolve) => { for (const conn of conns) conn.socket.destroy(); server.close(() => resolve()); }),
  };
}

// ---------------------------------------------------------------- by hand

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const flag = (name, fallback) => { const at = process.argv.indexOf(name); return at > 0 ? process.argv[at + 1] : fallback; };
  const dist = flag('--dist', path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist', 'renderer'));
  const mock = await startWebLinkMock({ dist, port: Number(flag('--port', '47657')), log: (line) => console.log(line) });
  console.log(`Serving ${dist}`);
  console.log(`Open ${mock.link}`);
  process.on('SIGINT', () => { void mock.close().then(() => process.exit(0)); });
}
