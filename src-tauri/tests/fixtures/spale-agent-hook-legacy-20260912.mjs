#!/usr/bin/env node
// SpaleStudio agent hook shim. Posts one hook event to SpaleStudio on loopback.
// When SpaleStudio is not running there is nothing to tell and nobody to
// bother: it exits 0, prints nothing, and the turn carries on as if no hook
// existed. Its event name comes from --event, which is the whole reason it
// exists beside spale-agent.mjs: that script is shared with SpaleHub and can
// only say "a turn ended".

// Only a terminal SpaleStudio spawned carries the per-terminal id it stamps
// into the environment. No id means an ordinary terminal, and none of our
// business.
const AGENT = process.env.SPALE_AGENT_ID;
if (!AGENT) process.exit(0);

const argv = process.argv.slice(2);
const argOf = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
const CLI = argOf('--agent') ?? 'agent';
const EVENT = argOf('--event') ?? 'Stop';

import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { homedir } from 'node:os';

const PORT = 47615;
const PATHNAME = '/spale-notify/v1';

function sharedDir() {
  if (process.platform === 'win32') return join(process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), 'Spale');
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'Spale');
  return join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'Spale');
}

function token() {
  try { return String(JSON.parse(readFileSync(join(sharedDir(), 'notify.json'), 'utf8')).token ?? ''); }
  catch { return ''; }
}

const quit = () => process.exit(0);
// Whatever happens, a hook must never hang a turn.
setTimeout(quit, 4000);

let body = '';
// Codex's `notify` does not pipe its payload: it appends the JSON as the
// LAST argument. Taken from there when stdin brings nothing.
const lastArg = process.argv[process.argv.length - 1] ?? '';
const argBody = lastArg.trim().startsWith('{') ? lastArg.slice(0, 65536) : '';
process.stdin.setEncoding('utf8');
process.stdin.on('error', quit);
process.stdin.on('data', (c) => { body += c; if (body.length > 65536) body = body.slice(0, 65536); });
// ONE POST, WHICHEVER ARRIVES FIRST. An agent that pipes nothing leaves stdin
// open, so "nothing in 600 ms" counts as end-of-input and the event still goes
// out - but the timer used to fire unconditionally while the 4 s quit timer
// kept the process alive, so any request slower than 600 ms sent the event a
// second time and the journal grew two lines for one hook.
let sent = false;
const send = () => {
  if (sent) return;
  sent = true;
  let raw = {};
  try { raw = (body || argBody) ? JSON.parse(body || argBody) : {}; } catch { raw = {}; }
  if (typeof raw !== 'object' || raw === null) raw = {};
  const pick = (...keys) => {
    for (const k of keys) { const v = raw[k]; if (typeof v === 'string' && v) return v; }
    return undefined;
  };
  const payload = {
    hook_event_name: EVENT,
    // Codex's notify names its conversation `thread-id` (older builds
    // `session-id`); a real id here is what lets SpaleStudio resume it.
    session_id: pick('session_id', 'sessionId', 'conversation_id', 'conversationId', 'thread-id', 'thread_id', 'session-id') ?? (CLI + ':' + AGENT),
    cwd: pick('cwd', 'workspace', 'project_dir', 'projectDir') ?? process.cwd(),
    agent: CLI,
    prompt: pick('prompt', 'user_prompt', 'userPrompt', 'input', 'message'),
    reason: pick('reason', 'source'),
  };
  const req = request({
    host: '127.0.0.1', port: PORT, path: PATHNAME, method: 'POST',
    headers: { 'content-type': 'application/json', 'x-spale-token': token(), 'x-spale-agent': AGENT },
    timeout: 2000,
  }, (res) => { res.resume(); res.on('end', quit); res.on('error', quit); });
  req.on('timeout', () => { try { req.destroy(); } catch { /* gone */ } quit(); });
  req.on('error', quit);
  req.end(JSON.stringify(payload));
};
process.stdin.on('end', send);
setTimeout(send, 600);
