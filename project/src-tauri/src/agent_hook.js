#!/usr/bin/env node
import { readFileSync, writeFileSync, mkdirSync, lstatSync, readdirSync, unlinkSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { request } from 'node:http';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
const AGENT = process.env.SPALE_AGENT_ID;
if (!AGENT || !/^[A-Za-z0-9_-]{1,128}\.[a-f0-9]{64}$/.test(AGENT)) process.exit(0);
const argv = process.argv.slice(2);
const argOf = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
const CLI = argOf('--agent') ?? 'agent';
const NAMED = argOf('--event') ?? 'Stop';
const OVERFLOW = NAMED === 'StopOverflow';
const EVENT = OVERFLOW ? 'Stop' : NAMED;
const EVENTS = new Set(['SessionStart','UserPromptSubmit','PreToolUse','PostToolUse','PostToolUseFailure','Stop','StopFailure','SessionEnd','Interrupt','Notification','SubagentStart','SubagentStop']);
if (!EVENTS.has(EVENT) || !/^[a-z][a-z0-9-]{0,39}$/.test(CLI)) process.exit(0);
const PORT = 47655;
const PATHNAME = '/spale-notify/v1';
function sharedDir() {
  if (process.platform === 'win32') return join(process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), 'SpaleStudioContest');
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'SpaleStudioContest');
  return join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'SpaleStudioContest');
}
function token() {
  try { return String(JSON.parse(readFileSync(join(sharedDir(), 'notify.json'), 'utf8')).token ?? ''); }
  catch { return ''; }
}
function claimCompletion(thread, turn) {
  const fresh = { fresh:true, release:() => {} };
  try {
    const dir = join(sharedDir(), 'codex-notify-seen-v1');
    try { mkdirSync(dir); } catch (error) { if (error.code !== 'EEXIST') return fresh; }
    const directory = lstatSync(dir);
    if (!directory.isDirectory() || directory.isSymbolicLink()) return fresh;
    const hash = createHash('sha256').update(JSON.stringify([AGENT,thread,turn])).digest('hex');
    const path = join(dir, hash + '.claim');
    const nonce = randomUUID();
    try { writeFileSync(path, nonce, {flag:'wx'}); }
    catch (error) { return error.code === 'EEXIST' ? { fresh:false, release:() => {} } : fresh; }
    const release = () => { try { if (readFileSync(path,'utf8') === nonce) unlinkSync(path); } catch {} };
    try {
      const files = readdirSync(dir).filter(name => /^[a-f0-9]{64}\.claim$/.test(name))
        .map(name => { const file=join(dir,name), stat=lstatSync(file); return {file,stat}; })
        .filter(({file,stat}) => file !== path && stat.isFile() && !stat.isSymbolicLink())
        .sort((a,b) => a.stat.mtimeMs-b.stat.mtimeMs);
      const removable = files.filter(({stat}) => stat.mtimeMs < Date.now()-10000);
      for (const {file} of removable.slice(0, Math.max(0, files.length-255))) { try { unlinkSync(file); } catch {} }
    } catch { }
    return { fresh:true, release };
  } catch { return fresh; }
}
const quit = () => process.exit(0);
setTimeout(quit, 4000);
const RELAY_MAX = 65536;
const STDIN_MAX = EVENT === 'Stop' ? 8 * 1024 * 1024 : RELAY_MAX;
let body = '';
let bytes = 0;
let oversized = false;
const lastArg = process.argv[process.argv.length - 1] ?? '';
const argBody = lastArg.trim().startsWith('{') ? lastArg : '';
process.stdin.setEncoding('utf8');
process.stdin.on('error', quit);
process.stdin.on('data', (c) => {
  if (oversized) return;
  body += c;
  bytes += Buffer.byteLength(c, 'utf8');
  if (bytes > STDIN_MAX) { oversized = true; body = ''; }
});
const record = (v) => v && typeof v === 'object' && !Array.isArray(v) ? v : undefined;
const text = (v, max = 2048) => typeof v === 'string' && v.length > 0 && v.length <= max ? v : undefined;
const bounded = (v) => {
  try { return Buffer.byteLength(JSON.stringify(v) ?? '', 'utf8') <= 32768 ? v : undefined; } catch { return undefined; }
};
function observation(raw, cwd) {
  const input = record(raw.tool_input);
  const tool = raw.tool_name;
  if (!input) return {};
  let name, file, extra = {};
  if (CLI === 'opencode' && ['read','edit','write'].includes(tool)) {
    name = {read:'Read', edit:'Edit', write:'Write'}[tool]; file = text(input.filePath, 4096);
    if (tool === 'edit') extra.new_string = text(input.newString, 8192);
    if (tool === 'write') extra.content = text(input.content, 8192);
  } else if (CLI === 'codex' && tool === 'apply_patch') {
    const patch = text(input.command, 32768);
    if (!patch?.startsWith('*** Begin Patch\n') || !patch.trimEnd().endsWith('*** End Patch')) return {};
    const match = /^\*\*\* (Update|Add) File: (.+)$/m.exec(patch);
    if (!match) return {};
    file = text(match[2].trim(), 4096); name = 'Edit';
    const response = raw.tool_response;
    const output = typeof response === 'string' ? response : record(response)?.output;
    if (EVENT === 'PostToolUse' && !(typeof output === 'string' && /^Success\. Updated the following files:/m.test(output))) return {};
    const section = patch.slice(match.index + match[0].length).split(/\n\*\*\* (?:Update|Add|Delete) File:/)[0];
    const move = /^\*\*\* Move to: (.+)$/m.exec(section);
    if (move) file = text(move[1].trim(), 4096);
  }
  if (!name || !file || /[\x00-\x1f]/.test(file)) return {};
  return { observation_tool_name:name, observation_tool_input:{file_path:resolve(cwd,file), ...extra} };
}
let sent = false;
const send = () => {
  if (sent) return;
  sent = true;
  if (oversized || Buffer.byteLength(body || argBody, 'utf8') > STDIN_MAX) return quit();
  let raw;
  try { raw = record(JSON.parse(body || argBody || '{}')); } catch { return quit(); }
  if (!raw) return quit();
  const codexStop = CLI === 'codex' && EVENT === 'Stop';
  const completionId = value => typeof value === 'string' && value.trim().length > 0
    && value.length <= 256 && !/[\u0000-\u001f\u007f]/.test(value);
  if (codexStop && (raw.type !== 'agent-turn-complete'
    || !completionId(raw['thread-id']) || !completionId(raw['turn-id']))) return quit();
  const pick = (...keys) => { for (const k of keys) { const v = text(raw[k], 4096); if (v) return v; } };
  const session = codexStop ? raw['thread-id'] : pick('session_id','sessionId','conversation_id','conversationId','thread-id','thread_id','session-id');
  if (EVENT === 'Stop' && !session) return quit();
  const isTool = ['PreToolUse','PostToolUse','PostToolUseFailure'].includes(EVENT);
  if (isTool && (!session || !text(raw.tool_name,256) || !text(raw.tool_use_id,256))) return quit();
  const cwd = pick('cwd','workspace','project_dir','projectDir') ?? process.cwd();
  const finalText = raw.last_assistant_message ?? raw['last-assistant-message'] ?? (CLI === 'antigravity' && EVENT === 'Stop' ? raw.response : undefined);
  if (OVERFLOW && bytes <= RELAY_MAX) {
    const relayed = JSON.stringify({...raw,hook_event_name:EVENT,provider_event_name:text(raw.hook_event_name,128) ?? EVENT,
      session_id:session,agent:CLI,cli:CLI,cwd,turn_id:pick('turn_id','turnId','turn-id','generation_id'),
      parent_session_id:pick('parent_session_id','parentSessionId','parent_id','parentID'),prompt:pick('prompt','user_prompt','userPrompt'),
      last_assistant_message:typeof finalText === 'string' ? finalText.slice(0,8192) : undefined,
      notification_type:pick('notification_type','notificationType'),stop_reason:text(raw.stop_reason ?? raw.stopReason,128),
      is_interrupt:raw.is_interrupt === true});
    if (Buffer.byteLength(relayed,'utf8') <= RELAY_MAX) return quit();
  }
  const failed = EVENT === 'PostToolUseFailure' || raw.tool_response?.isError === true || raw.tool_response?.is_error === true || (typeof raw.tool_response?.metadata?.exit_code === 'number' && raw.tool_response.metadata.exit_code !== 0);
  const payload = {
    hook_event_name: failed ? 'PostToolUseFailure' : EVENT,
    provider_event_name: EVENT,
    session_id: session ?? (CLI + ':' + AGENT), cwd, agent:CLI, cli:CLI,
    parent_session_id: pick('parent_session_id','parentSessionId','parent_id','parentID'),
    prompt: pick('prompt','user_prompt','userPrompt','input','message'),
    reason: pick('reason','source'), tool_name:text(raw.tool_name,256),
    tool_use_id:text(raw.tool_use_id,256), turn_id:text(codexStop ? raw['turn-id'] : raw.turn_id ?? raw.turnId ?? raw.generation_id,256),
    last_assistant_message:typeof finalText === 'string' ? finalText.slice(0,8192) : undefined,
    status:text(raw.status,128), stop_reason:text(raw.stop_reason ?? raw.stopReason,128),
    notification_type:text(raw.notification_type ?? raw.notificationType,128), message:text(raw.message,4096),
    stop_hook_active:raw.stop_hook_active === true,
    agent_id:text(raw.agent_id,256), agent_type:text(raw.agent_type,256),
    tool_input:bounded(raw.tool_input),
    tool_input_omitted:raw.tool_input_omitted === true || (raw.tool_input !== undefined && bounded(raw.tool_input) === undefined) ? true : undefined,
    error:failed ? text(raw.error,2048) : undefined, is_interrupt:EVENT === 'Interrupt' || raw.is_interrupt === true,
    ...observation(raw,cwd),
  };
  const encoded = JSON.stringify(payload);
  if (Buffer.byteLength(encoded,'utf8') > RELAY_MAX) return quit();
  const auth = token(); if (!auth) return quit();
  const claim = codexStop ? claimCompletion(session, raw['turn-id']) : {fresh:true,release:() => {}};
  if (!claim.fresh) return quit();
  let accepted = false;
  const failedDelivery = () => { if (!accepted) claim.release(); quit(); };
  try {
    const req = request({host:'127.0.0.1',port:PORT,path:PATHNAME,method:'POST',
      headers:{'content-type':'application/json','x-spale-token':auth,'x-spale-agent':AGENT},timeout:2000},
      (res) => {accepted = res.statusCode >= 200 && res.statusCode < 300;if (!accepted) claim.release();res.resume();res.on('end',quit);res.on('error',failedDelivery);});
    req.on('timeout',() => {try {req.destroy();} catch {} failedDelivery();});
    req.on('error',failedDelivery); req.end(encoded);
  } catch { failedDelivery(); }
};
process.stdin.on('end', send);
if (argBody) setTimeout(send, 600);
