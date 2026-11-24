#!/usr/bin/env tsx

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import ts from 'typescript';
import { addedAgentConfig } from '../src/renderer/lib/swarm/prompts';
import { CLAIM_LEASE_MS, appClaimName, restoreStaleClaims } from '../src/renderer/lib/swarm/mail-claims';
import { mailSignature, mailToken, verifyMailSignature } from '../src/renderer/lib/swarm/mail-sign';
import { ensureClaudeHooks, initSwarmMailbox, removeClaudeHooks, retractSwarmMail, teardownSwarmMailbox } from '../src/renderer/lib/swarm/mailbox';
import { applyPlanEvents, parsePlanEvent } from '../src/renderer/lib/swarm/plan-fold';
import { parseChoiceRequest, signedChoiceAnswer } from '../src/renderer/lib/swarm/choice-requests';
import { parseYieldBody } from '../src/renderer/lib/swarm/resource-scheduling';
import { swarmPaths } from '../src/renderer/lib/swarm/scope';
import { claudeHookScript, mailScript, notifyScript, swarmScript } from '../src/renderer/lib/swarm/scripts';
import { ROLE_LABEL } from '../src/renderer/lib/swarm/types';
import { createMailWatcher, parseMailFile } from '../src/renderer/lib/swarm/watchers';


let passed = 0;
let failed = 0;
const check = (name: string, ok: unknown, detail?: unknown) => {
  if (ok) { passed += 1; console.log('ok   ' + name); return; }
  failed += 1;
  const text = detail === undefined ? '' : ' :: ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 400);
  console.log('FAIL ' + name + text);
};

const temps: string[] = [];
const tempDir = (tag: string) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'spale-helpers-' + tag + '-')); temps.push(d); return d; };
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const cleanEnv = (extra: Record<string, string> = {}) => {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && !/^(SWARM|SPALE|SPALESTUDIO)/.test(k)) env[k] = v;
  return { ...env, ...extra };
};
const SCOPE_A = 'aaaaaaaaaaaaa1';
const SCOPE_B = 'bbbbbbbbbbbbb2';
const DEFAULT_ROSTER = [{ label: 'Coordinator 1', role: 'coordinator', status: 'ready' }, { label: 'Builder 1', role: 'builder', status: 'ready' }];

function makeScope(root: string, id: string, roster: unknown = DEFAULT_ROSTER) {
  const dir = path.join(root, '.spalecontest', 'swarms', id);
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'sp-mail.cjs'), mailScript());
  fs.writeFileSync(path.join(bin, 'sp-swarm.cjs'), swarmScript());
  fs.writeFileSync(path.join(bin, 'sp-notify.cjs'), notifyScript());
  fs.writeFileSync(path.join(bin, 'sp-claude-hook.cjs'), claudeHookScript());
  if (roster !== null) fs.writeFileSync(path.join(dir, 'agents.json'), typeof roster === 'string' ? roster : JSON.stringify(roster, null, 2));
  return { root, id, dir, bin };
}
type Scope = ReturnType<typeof makeScope>;
const marker = (root: string, id: string, binDir = `swarms/${id}/bin`) => {
  const dir = path.join(root, '.spalecontest', 'claude-hooks', 'scopes');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, id + '.json'), JSON.stringify({ scopeId: id, binDir, registeredAt: new Date().toISOString() }));
};
const run = (s: Scope, program: string, args: string[], env: Record<string, string> = {}, input?: string) =>
  spawnSync(process.execPath, [path.join(s.bin, program), ...args], { env: cleanEnv(env), encoding: 'utf8', input, windowsHide: true });
const mail = (s: Scope, args: string[], env: Record<string, string> = { SWARM_AGENT_NAME: 'Coordinator 1' }, input?: string) => run(s, 'sp-mail.cjs', args, env, input);
const swarm = (s: Scope, args: string[], env: Record<string, string> = { SWARM_AGENT_NAME: 'Coordinator 1' }) => run(s, 'sp-swarm.cjs', args, env);
const names = (dir: string) => (fs.existsSync(dir) ? fs.readdirSync(dir) : []);
const jsonNames = (dir: string) => names(dir).filter((n) => n.endsWith('.json'));
const readJson = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'));
const every = (dir: string): string[] => names(dir).flatMap((n) => { const p = path.join(dir, n); return fs.statSync(p).isDirectory() ? [p, ...every(p)] : [p]; });
const letter = (id: string, body: string, extra: object = {}) => JSON.stringify({ id, from: 'Coordinator 1', to: 'Builder 1', type: 'message', timestamp: '1789390000', body, ...extra }) + '\n';
const finishedPid = () => spawnSync(process.execPath, ['-p', 'process.pid'], { encoding: 'utf8' }).stdout.trim();

function asyncRun(cmd: string[], env: Record<string, string>, input?: string) {
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, cmd, { env: cleanEnv(env), windowsHide: true });
    let stdout = ''; let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(input ?? '');
  });
}

const shimDir = tempDir('shim');
const killShim = path.join(shimDir, 'kill-at.cjs');
fs.writeFileSync(killShim, "const fs=require('fs');const [op,n]=process.env.KILL_AT.split(':');let count=0;const real=fs[op];fs[op]=function(...a){count+=1;if(count===Number(n))process.kill(process.pid,'SIGKILL');return real.apply(this,a);};");
const holdShim = path.join(shimDir, 'hold-claim.cjs');
fs.writeFileSync(holdShim, "const fs=require('fs');const real=fs.renameSync;fs.renameSync=function(a,b){const r=real.apply(this,[a,b]);if(String(b).includes('.claim-')){fs.writeFileSync(process.env.HOLD_FLAG,'held');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,1500);}return r;};");
const barrierShim = path.join(shimDir, 'barrier.cjs');
fs.writeFileSync(barrierShim, "const fs=require('fs');const real=fs.writeFileSync;let held=false;fs.writeFileSync=function(...a){if(!held){held=true;const d=process.env.BARRIER_DIR;real.call(fs,d+'/ready-'+process.pid,'x');while(!fs.existsSync(d+'/go'))Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,5);}return real.apply(this,a);};");
const signalShim = path.join(shimDir, 'emit-signal.cjs');
fs.writeFileSync(signalShim, 'setTimeout(()=>process.emit(process.env.EMIT_SIGNAL),Number(process.env.EMIT_AFTER||300));');

function installBridge() {
  const ok = { success: true };
  (globalThis as any).window = { spalestudio: {
    swarmMkdirAll: async (p: string) => { fs.mkdirSync(p, { recursive: true }); return ok; },
    swarmWriteFile: async (p: string, c: string) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, c); return ok; },
    swarmReadFiles: async (ps: string[]) => ps.map((p) => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } }),
    swarmListDir: async (p: string) => { try { return fs.readdirSync(p, { withFileTypes: true }).map((e) => ({ name: e.name, isDirectory: e.isDirectory(), size: 0, modifiedAt: 1 })); } catch { return []; } },
    swarmRemove: async (p: string) => { fs.rmSync(p, { recursive: true, force: true }); return ok; },
    swarmHistory: async (op: string, input: any) => (op === 'unseen' ? { ok: true, keys: input.keys } : { ok: true }),
    fsStat: async (p: string) => ({ exists: fs.existsSync(p) }),
    fsRename: async (oldPath: string, newName: string) => {
      const target = path.join(path.dirname(oldPath), newName);
      if (fs.existsSync(target)) return { success: false, error: 'exists' };
      try { fs.renameSync(oldPath, target); return { success: true, path: target }; } catch (e) { return { success: false, error: String(e) }; }
    },
  } };
}

function hostileRecipients() {
  console.log('--- sp-mail send');
  const root = tempDir('send');
  const s = makeScope(root, SCOPE_A);
  const before = every(root).length;
  for (const bad of ['../../x', '../../../x', '..\\x', 'a/b', '.', '..', 'x:y', 'a\u0007b', 'trailing.', 'y'.repeat(161)]) {
    const r = mail(s, ['send', '--to', bad, '--body', 'hello']);
    check('refuses recipient ' + JSON.stringify(bad.slice(0, 20)), r.status === 1 && r.stdout === '', { status: r.status, out: r.stdout });
  }
  check('a refused recipient writes nothing anywhere', every(root).length === before, every(root).length - before);
  const escaped = every(path.join(root, '.spalecontest')).filter((p) => !p.startsWith(s.dir) && p !== path.join(root, '.spalecontest', 'swarms'));
  check('no file left the scope after hostile recipients', escaped.length === 0, escaped);
  const trimmed = mail(s, ['send', '--to', ' Builder 1 ', '--body', 'spaced']);
  check('a spaced recipient is trimmed', trimmed.status === 0 && trimmed.stdout.startsWith('Sent to Builder 1'), trimmed);
  return s;
}

async function sendCases(s: Scope) {
  const secret = 'check-secret';
  const token = await mailToken(secret, 'Coordinator 1');
  const box = path.join(s.dir, 'inbox', 'Builder 1');
  for (const f of names(box)) fs.rmSync(path.join(box, f), { recursive: true, force: true });
  mail(s, ['send', '--to', ' Builder 1 ', '--body', 'signed spaced'], { SWARM_AGENT_NAME: 'Coordinator 1', SWARM_AGENT_TOKEN: token });
  const stored = readJson(path.join(box, jsonNames(box)[0]));
  const parsed: any = parseMailFile(stored, 'w');
  check('the trimmed recipient verifies through the app parser', stored.to === 'Builder 1' && await verifyMailSignature(secret, { id: parsed.id, from: parsed.fromAgentLabel, to: parsed.toAgentLabel, type: parsed.type, body: parsed.content }, parsed.sig), stored);

  const beforeBox = jsonNames(box).length;
  const cased = mail(s, ['send', '--to', 'builder 1', '--body', 'cased']);
  check('a roster label matched case-insensitively uses the roster spelling', cased.stdout.startsWith('Sent to Builder 1') && jsonNames(box).length === beforeBox + 1, cased);
  const stranger = mail(s, ['send', '--to', 'Nobody Yet', '--body', 'hi']);
  check('a label not on the roster still delivers', stranger.status === 0 && jsonNames(path.join(s.dir, 'inbox', 'Nobody Yet')).length === 1, stranger);

  const partial = mail(s, ['send', '--to', 'Partial Box', '--type', 'escalation', '--body', 'Storage is blocked here', '--reason', 'no lock']);
  const partialBox = path.join(s.dir, 'inbox', 'Partial Box');
  const partialBody = readJson(path.join(partialBox, jsonNames(partialBox)[0])).body;
  check('partial escalation flags warn and still deliver', partial.status === 0 && /Delivery warning/.test(partial.stderr) && partialBody.includes('[Delivery warning:') && partialBody.includes('truncated') && partialBody.includes('--body-file') && partialBody.includes('Reason: no lock'), partialBody);

  const dashBox = path.join(s.dir, 'inbox', 'Dash Box');
  const dashed = mail(s, ['send', '--to', 'Dash Box', '--body=--starts-with-dashes']);
  check('--body=<text> delivers a body starting with --', dashed.status === 0 && readJson(path.join(dashBox, jsonNames(dashBox)[0])).body === '--starts-with-dashes', dashed);
  check('--body followed by a dashed word fails rather than mangling', mail(s, ['send', '--to', 'Dash Box', '--body', '--x']).status === 1);

  const killRoot = tempDir('kill');
  const k = makeScope(killRoot, SCOPE_A);
  const killed = spawnSync(process.execPath, ['-r', killShim, path.join(k.bin, 'sp-mail.cjs'), 'send', '--to', 'Builder 1', '--body', 'kept in feed'], { env: cleanEnv({ SWARM_AGENT_NAME: 'Coordinator 1', KILL_AT: 'renameSync:2' }), encoding: 'utf8', windowsHide: true });
  const kept = jsonNames(path.join(k.dir, 'transcript'));
  check('a kill between transcript and inbox leaves the transcript whole', killed.status !== 0 && kept.length === 1 && readJson(path.join(k.dir, 'transcript', kept[0])).body === 'kept in feed' && jsonNames(path.join(k.dir, 'inbox', 'Builder 1')).length === 0, { status: killed.status, kept });

  const c = makeScope(tempDir('corrupt'), SCOPE_A, '{not json');
  const corrupt = mail(c, ['send', '--to', '@all', '--body', 'anyone']);
  check('@all over a corrupt roster exits 0, warns and keeps the transcript', corrupt.status === 0 && corrupt.stderr.trim() !== '' && corrupt.stdout.startsWith('Sent to @all') && jsonNames(path.join(c.dir, 'transcript')).length === 1, corrupt);

  const tamperRoot = tempDir('tamper');
  const t = makeScope(tamperRoot, SCOPE_A, [{ label: '../../../evil', role: 'x' }, { label: 'Builder 1', role: 'builder' }]);
  mail(t, ['send', '--to', '@all', '--body', 'x']);
  check('a roster label that cannot name a folder is skipped', !fs.existsSync(path.join(tamperRoot, '.spalecontest', 'evil')) && !fs.existsSync(path.join(tamperRoot, 'evil')) && jsonNames(path.join(t.dir, 'inbox', 'Builder 1')).length === 1);

  const m = makeScope(tempDir('many'), SCOPE_A);
  await Promise.all(Array.from({ length: 20 }, (_, n) => asyncRun([path.join(m.bin, 'sp-mail.cjs'), 'send', '--to', 'Builder 1', '--body', 'concurrent ' + n], { SWARM_AGENT_NAME: 'Coordinator 1' })));
  const manyBox = path.join(m.dir, 'inbox', 'Builder 1');
  const manyFiles = names(manyBox);
  const bodies = new Set(manyFiles.filter((f) => f.endsWith('.json')).map((f) => readJson(path.join(manyBox, f)).body));
  check('twenty concurrent sends: unique ids, valid JSON, no temp left', manyFiles.length === 20 && bodies.size === 20 && names(path.join(m.dir, 'transcript')).length === 20, manyFiles.length);

  const secretRoot = tempDir('token');
  const z = makeScope(secretRoot, SCOPE_A);
  const secretToken = 'tok-' + crypto.randomBytes(24).toString('hex');
  const env = { SWARM_AGENT_NAME: 'Coordinator 1', SWARM_AGENT_TOKEN: secretToken, SPALE_RESOURCE_NONCE: 'a'.repeat(32) };
  const outputs = [mail(z, ['send', '--to', 'Builder 1', '--body', 'x'], env), mail(z, ['send', '--to', '@all', '--type', 'escalation', '--body', '**x**'], env), mail(z, ['yield', '--body', 'checkpoint'], env), mail(z, ['send', '--to', '../bad', '--body', 'x'], env), mail(z, ['bogus'], env), mail(z, ['check', '--consume'], { ...env, SWARM_AGENT_NAME: 'Builder 1' })];
  const texts = outputs.flatMap((o) => [o.stdout, o.stderr]).concat(every(secretRoot).filter((p) => fs.statSync(p).isFile() && !p.includes(path.sep + 'bin' + path.sep)).map((p) => fs.readFileSync(p, 'utf8')));
  check('the token appears in no file, stdout or stderr', !texts.some((x) => x.includes(secretToken)));
}

function readCases() {
  console.log('--- sp-mail check');
  const s = makeScope(tempDir('check'), SCOPE_A);
  const env = { SWARM_AGENT_NAME: 'Builder 1' };
  const box = path.join(s.dir, 'inbox', 'Builder 1');
  fs.mkdirSync(box, { recursive: true });

  const young = path.join(box, 'young.json');
  fs.writeFileSync(young, '{"from":"x","body":"cut');
  const first = mail(s, ['check', '--consume'], env);
  check('a young malformed file stays in place', fs.existsSync(young) && !fs.existsSync(young + '.unreadable') && first.stdout.includes('Delivery warning'), names(box));
  const old = new Date(Date.now() - 10_000);
  fs.utimesSync(young, old, old);
  mail(s, ['check', '--consume'], env);
  check('and is retried, then kept as evidence once old enough', !fs.existsSync(young) && fs.existsSync(young + '.unreadable'), names(box));
  fs.rmSync(young + '.unreadable');

  const manyByte = 'č'.repeat(3000);
  for (let n = 0; n < 20; n += 1) { const id = `${1789390000000 + n}-${String(n).padStart(8, '0')}`; fs.writeFileSync(path.join(box, id + '.json'), letter(id, `**Š ${n}**\n` + manyByte)); }
  const multi = mail(s, ['check', '--inject'], env);
  const bytes = Buffer.byteLength(multi.stdout, 'utf8');
  check('the budget holds in bytes with multi-byte bodies', bytes <= 16 * 1024 && multi.stdout.length < bytes && multi.stdout.includes('older messages set aside'), bytes);
  mail(s, ['check', '--overflow', '--consume'], env);

  for (const f of names(box)) fs.rmSync(path.join(box, f), { recursive: true, force: true });
  fs.writeFileSync(path.join(box, 'overflow'), 'a file where the folder should be');
  for (let n = 0; n < 4; n += 1) { const id = `${1789390000000 + n}-${String(n).padStart(8, '0')}`; fs.writeFileSync(path.join(box, id + '.json'), letter(id, `**Move ${n}**\n` + 'x'.repeat(7000))); }
  const moved = mail(s, ['check', '--inject'], env);
  check('a failed set-aside keeps the file, notes it on stderr and exits 0', moved.status === 0 && moved.stderr.includes('Could not set aside') && jsonNames(box).length === 3 && !names(box).some((n) => n.includes('.claim-')), { status: moved.status, stderr: moved.stderr.slice(0, 200), left: names(box) });
  fs.rmSync(path.join(box, 'overflow'));
  for (const f of names(box)) fs.rmSync(path.join(box, f), { recursive: true, force: true });

  fs.mkdirSync(path.join(box, 'overflow'), { recursive: true });
  fs.writeFileSync(path.join(box, 'overflow', '1789390000000-00000001.json'), letter('1789390000000-00000001', 'set aside earlier'));
  fs.mkdirSync(path.join(s.dir, 'nudges'), { recursive: true });
  fs.writeFileSync(path.join(s.dir, 'nudges', 'Builder 1.txt'), 'Message from x\n');
  const over = mail(s, ['check', '--overflow', '--consume'], env);
  check('--overflow --consume leaves the inbox nudge alone', over.stdout.includes('set aside earlier') && fs.existsSync(path.join(s.dir, 'nudges', 'Builder 1.txt')));
  fs.rmSync(path.join(s.dir, 'nudges', 'Builder 1.txt'));

  fs.writeFileSync(path.join(box, '1789390000001-00000002.json'), letter('1789390000001-00000002', '**Only a headline**', { type: 'escalation' }));
  const stored = mail(s, ['check'], env);
  check('a stored headline-only escalation is warned about on read', stored.stdout.includes('**Only a headline**\n[Delivery warning:') && stored.stdout.includes('truncated'), stored.stdout);
  fs.rmSync(path.join(box, '1789390000001-00000002.json'));

  check('No messages on an empty inbox', mail(s, ['check'], env).stdout === 'No messages\n');
  check('No overflow messages on empty overflow', mail(s, ['check', '--overflow'], env).stdout === 'No overflow messages\n');
  check('No inbox found on a missing folder', mail(s, ['check'], { SWARM_AGENT_NAME: 'Ghost' }).stdout === 'No inbox found for Ghost\n');
  check('a consuming run on nothing prints nothing', mail(s, ['check', '--consume'], { SWARM_AGENT_NAME: 'Ghost' }).stdout === '');
  const unsafe = mail(s, ['check'], { SWARM_AGENT_NAME: '../x' });
  check('check refuses an agent name that cannot name a folder', unsafe.status === 1 && unsafe.stdout === '', unsafe);
  const unset = mail(s, ['check'], {});
  check('check needs SWARM_AGENT_NAME', unset.status === 1 && unset.stderr.includes('SWARM_AGENT_NAME not set'), unset);
}

async function claimCases() {
  console.log('--- claims');
  const s = makeScope(tempDir('claim'), SCOPE_A);
  const env = { SWARM_AGENT_NAME: 'Builder 1' };
  const box = path.join(s.dir, 'inbox', 'Builder 1');
  fs.mkdirSync(box, { recursive: true });
  const script = path.join(s.bin, 'sp-mail.cjs');

  let worst = 0;
  let exact = 0;
  for (let round = 0; round < 8; round += 1) {
    for (let n = 0; n < 40; n += 1) { const id = `${1789390000000 + round * 100 + n}-${String(n).padStart(8, '0')}`; fs.writeFileSync(path.join(box, id + '.json'), letter(id, `round ${round} message ${n} end`)); }
    const [a, b] = await Promise.all([asyncRun([script, 'check', '--consume'], env), asyncRun([script, 'check', '--consume'], env)]);
    const printed = (a.stdout + b.stdout).match(/^From: /gm)?.length ?? 0;
    const unique = new Set((a.stdout + b.stdout).match(/round \d+ message \d+ end/g) ?? []).size;
    worst = Math.max(worst, printed);
    if (printed === 40 && unique === 40 && names(box).length === 0) exact += 1;
  }
  check('two concurrent consumers print each of 40 messages once, over 8 rounds', exact === 8, { exact, worst });

  const id = '1789390000000-00000099';
  fs.writeFileSync(path.join(box, id + '.json'), letter(id, 'survives a crash'));
  const killed = spawnSync(process.execPath, ['-r', killShim, script, 'check', '--consume'], { env: cleanEnv({ ...env, KILL_AT: 'unlinkSync:1' }), encoding: 'utf8', windowsHide: true });
  const claimed = names(box).filter((n) => n.includes('.claim-'));
  check('a crash after the claim leaves a claim file and no visible mail', killed.status !== 0 && claimed.length === 1 && jsonNames(box).length === 0, { status: killed.status, list: names(box) });
  const again = mail(s, ['check', '--consume'], env);
  check('the next run restores the interrupted claim and delivers it', again.stdout.includes('survives a crash') && names(box).length === 0, { out: again.stdout, list: names(box) });

  fs.writeFileSync(path.join(box, `${id}.json.claim-${Date.now()}-${finishedPid()}`), letter(id, 'dead reader'));
  const plain = mail(s, ['check'], env);
  check("a plain check restores a dead reader's claim and leaves the file", plain.stdout.includes('dead reader') && jsonNames(box).length === 1, names(box));
  fs.rmSync(path.join(box, id + '.json'));

  const live = spawn(process.execPath, ['-e', 'setTimeout(()=>{},4000)'], { windowsHide: true });
  const fresh = path.join(box, `${id}.json.claim-${Date.now()}-${live.pid}`);
  fs.writeFileSync(fresh, letter(id, 'held by a live reader'));
  const skip = mail(s, ['check', '--consume'], env);
  check("a live reader's claim is not taken", skip.stdout === '' && fs.existsSync(fresh), skip.stdout);
  fs.renameSync(fresh, path.join(box, `${id}.json.claim-${Date.now() - CLAIM_LEASE_MS - 1000}-${live.pid}`));
  const leased = mail(s, ['check', '--consume'], env);
  check('a claim past its lease is restored even if the pid is alive', leased.stdout.includes('held by a live reader') && names(box).length === 0, names(box));
  live.kill();

  const appHeld = path.join(box, appClaimName(`${id}.json`));
  fs.writeFileSync(appHeld, letter(id, 'held by the app'));
  check('a young claim by the app is left alone by sp-mail', mail(s, ['check', '--consume'], env).stdout === '' && fs.existsSync(appHeld));
  fs.renameSync(appHeld, path.join(box, appClaimName(`${id}.json`, Date.now() - CLAIM_LEASE_MS - 1000)));
  check('and sp-mail restores it once its lease is over', mail(s, ['check', '--consume'], env).stdout.includes('held by the app'));
  check('the app and sp-mail use the same lease', mailScript().includes('CLAIM_LEASE_MS = ' + CLAIM_LEASE_MS));
}

function yieldCases() {
  console.log('--- yield');
  const s = makeScope(tempDir('yield'), SCOPE_A);
  const op = path.join(s.dir, 'inbox', '@operator');
  const nonce = 'n'.repeat(32);
  const good = mail(s, ['yield', '--body', 'Done A, next B'], { SWARM_AGENT_NAME: 'Builder 1', SPALE_RESOURCE_NONCE: nonce });
  const stored = readJson(path.join(op, jsonNames(op)[0]));
  const parsed = parseYieldBody(stored.body);
  check('a valid yield is accepted by the app parser', good.status === 0 && stored.type === 'resource_yield' && stored.to === '@operator' && parsed?.nonce === nonce && parsed?.checkpoint === 'Done A, next B' && !stored.body.includes('\n'), stored);
  check('yield prints Sent to @operator and tells the agent to end its turn', /^Sent to @operator\n.*turn/i.test(good.stdout), good.stdout);
  const before = jsonNames(op).length;
  const transcript = jsonNames(path.join(s.dir, 'transcript')).length;
  const refused = [
    mail(s, ['yield', '--body', 'x'], { SPALE_RESOURCE_NONCE: 'short' }),
    mail(s, ['yield', '--body', 'x'], { SPALE_RESOURCE_NONCE: 'bad nonce with spaces....' }),
    mail(s, ['yield', '--body', '   '], { SPALE_RESOURCE_NONCE: nonce }),
    mail(s, ['yield', '--body-stdin'], { SPALE_RESOURCE_NONCE: nonce }, 'x'.repeat(16001)),
  ];
  check('bad nonce, blank body and 16001 chars exit 1 and write nothing', refused.every((r) => r.status === 1) && jsonNames(op).length === before && jsonNames(path.join(s.dir, 'transcript')).length === transcript, refused.map((r) => r.status));
  check('16000 chars is accepted', mail(s, ['yield', '--body-stdin'], { SPALE_RESOURCE_NONCE: nonce }, 'x'.repeat(16000)).status === 0);
}

async function planCases() {
  console.log('--- sp-swarm');
  const s = makeScope(tempDir('swarm'), SCOPE_A);
  const eventsDir = path.join(s.dir, 'plan', 'events');
  const state = () => JSON.parse(swarm(s, ['state']).stdout);
  const list = (args: string[] = []) => JSON.parse(swarm(s, ['task', 'list', '--json', ...args]).stdout);
  swarm(s, ['goal', 'create', '--id', 'goal-primary', '--title', 'Ship it']);
  swarm(s, ['task', 'create', '--id', 'one', '--title', 'One', '--owner', 'Builder 1']);
  swarm(s, ['task', 'create', '--id', 'two', '--title', 'Two']);

  const only = list(['--id', 'one']);
  check('task list --id returns one task', only.length === 1 && only[0].id === 'one', only);
  check('task list --id on an unknown id lists nothing', list(['--id', 'nope']).length === 0 && swarm(s, ['task', 'list', '--id', 'nope']).stdout === 'No tasks\n');
  check('task list prints the agreed line', swarm(s, ['task', 'list', '--id', 'one']).stdout === 'one [assigned] @Builder 1 One\n');

  swarm(s, ['task', 'update', '--id', 'one', '--status', 'building']);
  const countBefore = jsonNames(eventsDir).length;
  const dup = swarm(s, ['task', 'create', '--id', 'one', '--title', 'Again']);
  check('task create on an existing id exits 1 with no event', dup.status === 1 && jsonNames(eventsDir).length === countBefore, dup);
  check('and the task keeps its status and title', list(['--id', 'one'])[0].status === 'building' && list(['--id', 'one'])[0].title === 'One');

  const dashed = swarm(s, ['task', 'update', '--id', 'one', '--note', '--x']);
  check('--note --x is refused, not stored as true', dashed.status === 1 && jsonNames(eventsDir).length === countBefore && !JSON.stringify(state()).includes('"text": "true"'), dashed);
  const eq = swarm(s, ['task', 'update', '--id', 'one', '--note=--x']);
  check('--note=--x stores the text', eq.status === 0 && list(['--id', 'one'])[0].notes.at(-1).text === '--x', eq);

  const n = jsonNames(eventsDir).length;
  const badStatus = swarm(s, ['task', 'update', '--id', 'one', '--note', 'hello', '--status', 'bogus']);
  check('an invalid status with a note writes no event at all', badStatus.status === 1 && jsonNames(eventsDir).length === n, badStatus);

  const orphanAt = Date.now() + 1000;
  fs.writeFileSync(path.join(eventsDir, 'orphan.json'), JSON.stringify({ id: 'evt-orphan', type: 'task_note_added', timestamp: orphanAt, actorLabel: 'Builder 1', taskId: 'unseen-task', note: { id: 'note-orphan', agentLabel: 'Builder 1', text: 'Before its task', timestamp: orphanAt } }));
  const renderer = (): any => {
    const events: any[] = jsonNames(eventsDir).map((f) => { try { return parsePlanEvent(readJson(path.join(eventsDir, f)), 'w'); } catch { return null; } }).filter(Boolean);
    events.sort((a, b) => a.timestamp - b.timestamp || (a.id < b.id ? -1 : 1));
    return applyPlanEvents({ goals: [], tasks: [] }, events);
  };
  const agrees = (id: string) => {
    const cli = state().tasks.find((t: any) => t.id === id);
    const app = renderer().tasks.find((t: any) => t.id === id);
    return !!cli && !!app && ['title', 'status', 'ownerAgentLabel', 'updatedAt', 'completedAt', 'blockedReason'].every((f) => cli[f] === app[f]) && JSON.stringify(cli.notes) === JSON.stringify(app.notes);
  };
  check('a note on a task with no create event agrees with the renderer', agrees('unseen-task'));
  check('existing tasks still agree with the renderer', agrees('one') && agrees('two'));

  await Promise.all(Array.from({ length: 20 }, (_, i) => asyncRun([path.join(s.bin, 'sp-swarm.cjs'), 'task', 'update', '--id', 'two', '--status', 'building', '--note', 'n' + i], { SWARM_AGENT_NAME: 'Builder 1' })));
  const after = jsonNames(eventsDir).map((f) => readJson(path.join(eventsDir, f)));
  check('twenty concurrent task updates keep every event', after.filter((e) => e.taskId === 'two').length === 20 && after.filter((e) => e.type === 'task_updated' && e.task.id === 'two').length === 20 && !names(eventsDir).some((f) => f.endsWith('.saving')), after.length);

  fs.writeFileSync(path.join(eventsDir, 'corrupt.json'), '{"id":"x","type":"task_upda');
  fs.writeFileSync(path.join(eventsDir, 'partial.json.1.saving'), '{');
  check('a corrupt event file is skipped, not fatal', swarm(s, ['state']).status === 0 && state().tasks.length === 3);

  const long = 'L'.repeat(239) + ' ' + 'x'.repeat(50);
  swarm(s, ['task', 'create', '--id', 'long', '--title', long]);
  const cliTitle = list(['--id', 'long'])[0].title;
  const appTitle = renderer().tasks.find((t: any) => t.id === 'long').title;
  check('a title over 240 reads the same in helper and renderer', cliTitle === appTitle && cliTitle.length <= 240, { cli: cliTitle.length, app: appTitle.length });
  const cut = 'M'.repeat(300);
  swarm(s, ['task', 'create', '--id', 'cut', '--title', cut]);
  check('a plain long title is cut at 240 by both', list(['--id', 'cut'])[0].title === cut.slice(0, 240) && renderer().tasks.find((t: any) => t.id === 'cut').title === cut.slice(0, 240));

  const dupList = swarm(s, ['task', 'create', '--title', 'Dup', '--files', 'a.ts,a.ts,b.ts']);
  check('exact duplicates in a list are dropped with a stderr note', dupList.status === 0 && dupList.stderr.includes('duplicate') && list().find((t: any) => t.title === 'Dup').ownedFiles.length === 2, dupList);
  const longEntry = swarm(s, ['task', 'create', '--title', 'Entry', '--depends', 'd'.repeat(201)]);
  check('one list entry over its length is refused', longEntry.status === 1 && /at most 200/.test(longEntry.stderr), longEntry);
  fs.writeFileSync(path.join(eventsDir, 'removal.json'), JSON.stringify({ id: 'evt-removed-probe', type: 'task_removed', timestamp: Date.now() + 2000, actorLabel: '@operator', taskId: 'cut' }));
  check('create on a removed id is refused rather than silently lost', swarm(s, ['task', 'create', '--id', 'cut', '--title', 'Back']).status === 1 && !list().some((t: any) => t.id === 'cut'));
  check('state reports removed ids', JSON.stringify(state().removed) === '["cut"]');

  const rs = makeScope(tempDir('review'), SCOPE_A);
  const rEnv = { SWARM_AGENT_NAME: 'Scout 1' };
  const rTask = () => JSON.parse(swarm(rs, ['task', 'list', '--json'], rEnv).stdout)[0];
  swarm(rs, ['task', 'create', '--id', 'review-task', '--title', 'Review', '--owner', 'Builder 1', '--status', 'review'], rEnv);
  check('review: no assignment from the lane alone', !rTask().review && swarm(rs, ['task', 'list'], rEnv).stdout.includes('[awaiting reviewer]'));
  check('review: active with no reviewer exits 1', swarm(rs, ['task', 'review', '--id', 'review-task', '--state', 'active'], rEnv).status === 1);
  const q = swarm(rs, ['task', 'review', '--id', 'review-task', '--reviewer', 'Scout 1'], rEnv);
  check('review: reviewer alone means queued, author unchanged', q.stdout === 'Review queued for task review-task @Scout 1\n' && rTask().review.state === 'queued' && rTask().ownerAgentLabel === 'Builder 1', q);
  swarm(rs, ['task', 'review', '--id', 'review-task', '--state', 'active'], rEnv);
  check('review: active records a start', rTask().review.state === 'active' && rTask().review.startedAt >= rTask().review.assignedAt);
  swarm(rs, ['task', 'review', '--id', 'review-task', '--state', 'returned'], rEnv);
  check('review: returned keeps reviewer and start, task status unchanged', rTask().review.state === 'returned' && rTask().review.completedAt >= rTask().review.startedAt && rTask().status === 'review');
  swarm(rs, ['task', 'review', '--id', 'review-task', '--reviewer', 'Verifier 1'], rEnv);
  check('review: reassignment resets start and result', rTask().review.state === 'queued' && rTask().review.reviewerAgentLabel === 'Verifier 1' && rTask().review.startedAt === undefined && rTask().review.completedAt === undefined);
  swarm(rs, ['task', 'review', '--id', 'review-task', '--state', 'active'], rEnv);
  swarm(rs, ['task', 'review', '--id', 'review-task', '--state', 'approved'], rEnv);
  const prev = rTask().review.startedAt;
  check('review: approved never completes the task', rTask().review.state === 'approved' && rTask().status === 'review');
  await pause(5);
  swarm(rs, ['task', 'review', '--id', 'review-task', '--state', 'active'], rEnv);
  check('review: another round clears the result and starts anew', rTask().review.startedAt > prev && rTask().review.completedAt === undefined);
  swarm(rs, ['task', 'review', '--id', 'review-task', '--state', 'unavailable'], rEnv);
  check('review: unavailable can be recorded', rTask().review.state === 'unavailable');
  check('review: unassigned combined with a reviewer exits 1', swarm(rs, ['task', 'review', '--id', 'review-task', '--state', 'unassigned', '--reviewer', 'X'], rEnv).status === 1);
  const cleared = swarm(rs, ['task', 'review', '--id', 'review-task', '--state', 'unassigned'], rEnv);
  check('review: unassigned clears', cleared.stdout === 'Cleared reviewer for task review-task\n' && rTask().review === null, cleared);
  check('review: an invented state exits 1', swarm(rs, ['task', 'review', '--id', 'review-task', '--reviewer', 'S', '--state', 'invented'], rEnv).status === 1);
  swarm(rs, ['task', 'update', '--id', 'review-task', '--status', 'building'], rEnv);
  swarm(rs, ['task', 'review', '--id', 'review-task', '--reviewer', 'S'], rEnv);
  check('review: active needs task status review', swarm(rs, ['task', 'review', '--id', 'review-task', '--state', 'active'], rEnv).status === 1);
  check('review: a hostile stored state does not break the fold', (() => {
    fs.writeFileSync(path.join(rs.dir, 'plan', 'events', 'hostile.json'), JSON.stringify({ id: 'evt-hostile', type: 'task_updated', timestamp: Date.now() + 1000, task: { id: 'review-task', review: { reviewerAgentLabel: 'X', state: '__proto__', assignedAt: 1, updatedAt: 1, updatedBy: 'X' } } }));
    return swarm(rs, ['state'], rEnv).status === 0;
  })());
}

async function reservationCases() {
  console.log('--- task id reservation');
  const racers = async (s: Scope, id: string, count: number) => {
    const script = path.join(s.bin, 'sp-swarm.cjs');
    const barrier = tempDir('barrier');
    const running = Promise.all(Array.from({ length: count }, (_, n) => asyncRun(['-r', barrierShim, script, 'task', 'create', '--id', id, '--title', 'Racer ' + n], { SWARM_AGENT_NAME: 'Builder ' + n, BARRIER_DIR: barrier })));
    for (let wait = 0; wait < 4000 && names(barrier).filter((n) => n.startsWith('ready-')).length < count; wait += 1) await pause(5);
    const gathered = names(barrier).filter((n) => n.startsWith('ready-')).length;
    fs.writeFileSync(path.join(barrier, 'go'), '');
    const results = await running;
    if (gathered !== count) throw new Error(`only ${gathered} of ${count} racers reached the barrier`);
    const eventsDir = path.join(s.dir, 'plan', 'events');
    const creates = jsonNames(eventsDir).map((f) => readJson(path.join(eventsDir, f))).filter((e) => e.type === 'task_created' && e.task.id === id);
    return { winners: results.filter((r) => r.code === 0).length, losers: results.filter((r) => r.code === 1 && r.stderr.includes('already exists')).length, creates: creates.length };
  };
  let clean = 0;
  for (let round = 0; round < 5; round += 1) {
    const s = makeScope(tempDir('race'), SCOPE_A);
    const { winners, losers, creates } = await racers(s, 'shared-id', 20);
    if (winners === 1 && losers === 19 && creates === 1) clean += 1;
  }
  check('twenty concurrent creates of one id: exactly one wins, in 5 of 5 rounds', clean === 5, clean);

  const s = makeScope(tempDir('reserve'), SCOPE_A);
  const reserved = path.join(s.dir, 'plan', 'reserved');
  const eventsDir = path.join(s.dir, 'plan', 'events');
  const hash = (id: string) => crypto.createHash('sha256').update(id).digest('hex');
  swarm(s, ['task', 'create', '--id', 'first', '--title', 'First']);
  check('a reservation never ends .json, so no plan reader parses it', names(reserved).length === 1 && jsonNames(reserved).length === 0 && !names(eventsDir).some((n) => !n.endsWith('.json')), names(reserved));
  const hostileId = '../../../outside';
  const hostile = swarm(s, ['task', 'create', '--id', hostileId, '--title', 'Hostile']);
  const created = names(reserved).filter((n) => n === hash(hostileId)).length;
  check('an id with path characters stays inside the plan folder', hostile.status === 0 && created === 1 && !fs.existsSync(path.join(s.dir, 'outside')) && !fs.existsSync(path.join(s.root, 'outside')), hostile);

  const deadOwner = `${finishedPid()} ${Date.now()}`;
  fs.mkdirSync(reserved, { recursive: true });
  fs.writeFileSync(path.join(reserved, hash('crashed')), deadOwner);
  const taken = swarm(s, ['task', 'create', '--id', 'crashed', '--title', 'After a crash']);
  check('a reservation whose owner died with no task behind it is taken over', taken.status === 0, taken);

  fs.writeFileSync(path.join(reserved, hash('first')), deadOwner);
  const stillTask = swarm(s, ['task', 'create', '--id', 'first', '--title', 'Again']);
  check('a dead reservation with a task behind it still refuses', stillTask.status === 1, stillTask);

  const live = spawn(process.execPath, ['-e', 'setTimeout(()=>{},3000)'], { windowsHide: true });
  fs.writeFileSync(path.join(reserved, hash('busy')), `${live.pid} ${Date.now()}`);
  const before = jsonNames(eventsDir).length;
  const busy = swarm(s, ['task', 'create', '--id', 'busy', '--title', 'Busy']);
  check('a live reservation refuses with no event', busy.status === 1 && jsonNames(eventsDir).length === before, busy);
  fs.writeFileSync(path.join(reserved, hash('busy')), `${live.pid} ${Date.now() - 60_000}`);
  const expired = swarm(s, ['task', 'create', '--id', 'busy', '--title', 'Busy']);
  check('a reservation past its lease is taken over even if the pid lives', expired.status === 0, expired);
  live.kill();

  const c = makeScope(tempDir('reserve-kill'), SCOPE_A);
  const killed = spawnSync(process.execPath, ['-r', killShim, path.join(c.bin, 'sp-swarm.cjs'), 'task', 'create', '--id', 'cut-off', '--title', 'Killed'], { env: cleanEnv({ KILL_AT: 'linkSync:2' }), encoding: 'utf8', windowsHide: true });
  const lost = jsonNames(path.join(c.dir, 'plan', 'events')).length;
  const retried = swarm(c, ['task', 'create', '--id', 'cut-off', '--title', 'Second try']);
  check('a creator killed between reservation and event does not block the id', killed.status !== 0 && lost === 0 && retried.status === 0 && JSON.parse(swarm(c, ['task', 'list', '--json']).stdout).length === 1, { status: killed.status, lost, retried });
  const generated = swarm(c, ['task', 'create', '--title', 'No id given']);
  check('a generated id needs no reservation', generated.status === 0 && names(path.join(c.dir, 'plan', 'reserved')).filter((n) => !n.endsWith('.saving')).length === 1, names(path.join(c.dir, 'plan', 'reserved')));
}

function controllerLabelCode(store: any) {
  const text = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'lib', 'swarm', 'controller.ts'), 'utf8');
  const sf = ts.createSourceFile('controller.ts', text, ts.ScriptTarget.Latest, true);
  const pieces: string[] = [];
  let methods: string[] = [];
  for (const statement of sf.statements) {
    if (ts.isFunctionDeclaration(statement) && ['safeAgentLabel', 'freeAgentLabel', 'uniqueLabels'].includes(statement.name?.text ?? '')) pieces.push(statement.getText(sf).replace(/^export /, ''));
    if (ts.isVariableStatement(statement) && statement.declarationList.declarations.some((d) => d.name.getText(sf) === 'key')) pieces.push(statement.getText(sf));
    if (ts.isClassDeclaration(statement) && statement.name?.text === 'SwarmController') {
      methods = statement.members.filter((m) => ts.isMethodDeclaration(m) && ['repairAgentLabels', 'updateAgent'].includes(m.name.getText(sf))).map((m) => m.getText(sf));
    }
  }
  const source = `${pieces.join('\n')}\nclass Labels {\n${methods.join('\n')}\n}\nreturn { safeAgentLabel, uniqueLabels, Labels };`;
  const js = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return new Function('ROLE_LABEL', 'useSwarmStore', 'requestWorkflowRoleReview', 'syncSwarmMailboxAgents', js)(ROLE_LABEL, { getState: () => store }, () => {}, async () => {});
}

function labelCases() {
  console.log('--- agent names');
  const agents: any[] = [];
  const updates: any[] = [];
  const store = { updateAgent: (_w: string, id: string, patch: any) => { updates.push(patch); Object.assign(agents.find((a) => a.id === id), patch); } };
  const { safeAgentLabel, uniqueLabels, Labels } = controllerLabelCode(store);

  const s = makeScope(tempDir('labels'), SCOPE_A);
  for (const typed of ['Front/Back', 'a\\b', 'x:y', '../../etc', 'Lead.', 'Dots...', 'tab\there', 'new\nline', '  spaced  ', 'y'.repeat(200), 'Builder 1', 'Čedomir', 'Ana & Bo']) {
    const label = safeAgentLabel(typed);
    const read = mail(s, ['check'], { SWARM_AGENT_NAME: label });
    const status = run(s, 'sp-notify.cjs', ['idle'], { SWARM_AGENT_NAME: label });
    check('a typed name stays usable: ' + JSON.stringify(typed.slice(0, 16)), read.status === 0 && status.stderr === '' && fs.existsSync(path.join(s.dir, 'status', label + '.json')), { label, read: read.stderr, status: status.stderr });
  }
  check('a name that is already safe comes back unchanged', ['Builder 1', 'Two  spaces', 'Ana & Bo', 'Čedomir', 'v1.2 lead', '@team'].every((label) => safeAgentLabel(label) === label));
  check('a name with nothing usable in it comes back empty', ['', '   ', '/', '...', '\\:/', '\n'].every((label) => safeAgentLabel(label) === ''));

  const made = uniqueLabels([{ role: 'builder', label: 'a/b' }, { role: 'builder', label: 'a b' }, { role: 'builder', label: 'A B' }, { role: 'builder' }, { role: 'builder', label: '///' }]);
  const labels = made.map((c: any) => c.label);
  check('launch: unsafe names are made safe, one mailbox each', new Set(labels.map((l: string) => l.toLowerCase())).size === 5 && labels[0] === 'a b' && labels[3] === `${ROLE_LABEL.builder} 4` && labels[4] === `${ROLE_LABEL.builder} 5`, labels);

  const blank = addedAgentConfig({ label: '', role: 'builder', agentType: 'codex' } as any, []);
  check('add agent: a name with nothing usable takes the default', !!blank.label && safeAgentLabel(blank.label) === blank.label, blank.label);

  agents.push({ id: 'a', label: 'Front/Back', role: 'builder' }, { id: 'b', label: 'Front Back', role: 'scout' }, { id: 'c', label: 'Fine', role: 'scout' });
  const labelled = new Labels();
  Object.assign(labelled, { swarm: () => ({ rootPath: 'r', agents }), agent: (_w: string, id: string) => agents.find((a) => a.id === id), scopeOf: () => 'scope' });
  check('a saved record with an unsafe name is repaired once', labelled.repairAgentLabels('w') === true && agents[0].label === 'Front Back 2' && agents[1].label === 'Front Back' && agents[2].label === 'Fine', agents);
  check('and a safe record is left alone', labelled.repairAgentLabels('w') === false);

  updates.length = 0;
  labelled.updateAgent('w', 'c', { label: 'New/Name' });
  check('rename: an unsafe name is made safe before it is stored', updates[0]?.label === 'New Name', updates);
  labelled.updateAgent('w', 'c', { label: 'front back' });
  check('rename: a name taken by another agent moves to a free one', agents[2].label === 'front back 3' || agents[2].label === 'front back 2', agents[2].label);
  updates.length = 0;
  labelled.updateAgent('w', 'c', { label: '///' });
  check('rename: a name with nothing usable changes nothing', updates.length === 0, updates);
}

function hookInput(extra: object = {}, root = '') { return JSON.stringify({ cwd: root, session_id: 'session-1', ...extra }); }
const hookRun = (s: Scope, event: string, env: Record<string, string>, input: string) => run(s, 'sp-claude-hook.cjs', [event], env, input);

function scopeCases() {
  console.log('--- sp-notify and hook scope');
  const s = makeScope(tempDir('notify'), SCOPE_A);
  const out = run(s, 'sp-notify.cjs', ['idle', 'T', 'B'], { SWARM_AGENT_NAME: '../x' });
  check('sp-notify refuses ../x: stderr only, exit 0, nothing written', out.status === 0 && out.stdout === '' && out.stderr.startsWith('[sp-notify]') && !fs.existsSync(path.join(s.dir, 'x.json')) && !fs.existsSync(path.join(s.dir, 'status')), out);
  const b = makeScope(tempDir('notify-blocked'), SCOPE_A);
  fs.writeFileSync(path.join(b.dir, 'status'), 'a file where the folder should be');
  const blocked = run(b, 'sp-notify.cjs', ['idle'], { SWARM_AGENT_NAME: 'Builder 1' });
  check('a write failure never fails the caller', blocked.status === 0 && blocked.stdout === '' && blocked.stderr.includes('[sp-notify]'), blocked);
  const none = run(s, 'sp-notify.cjs', [], {});
  const unknown = readJson(path.join(s.dir, 'status', 'unknown.json'));
  check('defaults: idle, empty, empty, agent unknown', none.status === 0 && unknown.status === 'idle' && unknown.title === '' && unknown.body === '' && unknown.agent === 'unknown');

  const iso = tempDir('isolate');
  const a = makeScope(iso, SCOPE_A);
  const foreign = hookRun(a, 'session-start', { SWARM_AGENT_NAME: 'Agent B', SPALESTUDIO_SWARM_SCOPE_ID: SCOPE_B }, hookInput({}, iso));
  check('a well-formed foreign scope with no marker is inert', foreign.status === 0 && !fs.existsSync(path.join(a.dir, 'status')), names(a.dir));
  const hostile = hookRun(a, 'session-start', { SWARM_AGENT_NAME: 'Agent B', SPALESTUDIO_SWARM_SCOPE_ID: '../../evil' }, hookInput({}, iso));
  check('a malformed scope keeps the own-scope fallback and touches no other path', hostile.status === 0 && fs.existsSync(path.join(a.dir, 'status', 'Agent B.json')), hostile);
  fs.rmSync(path.join(a.dir, 'status'), { recursive: true, force: true });

  const b2 = makeScope(iso, SCOPE_B);
  marker(iso, SCOPE_B, `swarms/${SCOPE_A}/bin`);
  const tampered = hookRun(a, 'session-start', { SWARM_AGENT_NAME: 'Agent B', SPALESTUDIO_SWARM_SCOPE_ID: SCOPE_B }, hookInput({}, iso));
  check('a tampered marker binDir is ignored', tampered.status === 0 && !fs.existsSync(path.join(a.dir, 'status')) && !fs.existsSync(path.join(b2.dir, 'status')));
  marker(iso, SCOPE_B, '../../outside/bin');
  const escape = hookRun(a, 'session-start', { SWARM_AGENT_NAME: 'Agent B', SPALESTUDIO_SWARM_SCOPE_ID: SCOPE_B }, hookInput({}, iso));
  check('a marker pointing outside .spale is ignored', escape.status === 0 && !fs.existsSync(path.join(b2.dir, 'status')));

  marker(iso, SCOPE_A); marker(iso, SCOPE_B);
  hookRun(b2, 'session-start', { SWARM_AGENT_NAME: 'Agent A', SPALESTUDIO_SWARM_SCOPE_ID: SCOPE_A }, hookInput({}, iso));
  hookRun(b2, 'session-start', { SWARM_AGENT_NAME: 'Agent B', SPALESTUDIO_SWARM_SCOPE_ID: SCOPE_B }, hookInput({}, iso));
  check('two scopes in one folder: each agent status stays in its own', fs.existsSync(path.join(a.dir, 'status', 'Agent A.json')) && fs.existsSync(path.join(b2.dir, 'status', 'Agent B.json')) && !fs.existsSync(path.join(a.dir, 'status', 'Agent B.json')) && !fs.existsSync(path.join(b2.dir, 'status', 'Agent A.json')));
  mail(a, ['send', '--to', 'Agent A', '--body', 'for scope A'], { SWARM_AGENT_NAME: 'Someone' });
  mail(b2, ['send', '--to', 'Agent B', '--body', 'for scope B'], { SWARM_AGENT_NAME: 'Someone' });
  const injA = hookRun(b2, 'user-prompt-submit', { SWARM_AGENT_NAME: 'Agent A', SPALESTUDIO_SWARM_SCOPE_ID: SCOPE_A }, hookInput({}, iso));
  const injB = hookRun(b2, 'user-prompt-submit', { SWARM_AGENT_NAME: 'Agent B', SPALESTUDIO_SWARM_SCOPE_ID: SCOPE_B }, hookInput({}, iso));
  check('two scopes in one folder: each agent reads only its own mail', injA.stdout.includes('for scope A') && !injA.stdout.includes('for scope B') && injB.stdout.includes('for scope B') && !injB.stdout.includes('for scope A'), { a: injA.stdout, b: injB.stdout });

  const sub = path.join(iso, 'packages', 'deep');
  fs.mkdirSync(sub, { recursive: true });
  fs.rmSync(path.join(a.dir, 'status'), { recursive: true, force: true });
  fs.rmSync(path.join(b2.dir, 'status'), { recursive: true, force: true });
  hookRun(a, 'session-start', { SWARM_AGENT_NAME: 'Agent A', SPALESTUDIO_SWARM_SCOPE_ID: SCOPE_A }, hookInput({}, sub));
  check('session-start from a subfolder cwd resolves its own scope', fs.existsSync(path.join(a.dir, 'status', 'Agent A.json')));
  hookRun(b2, 'session-start', { SWARM_AGENT_NAME: 'Agent A2', SPALESTUDIO_SWARM_SCOPE_ID: SCOPE_A }, hookInput({}, sub));
  check('and resolves another registered scope from a subfolder too', fs.existsSync(path.join(a.dir, 'status', 'Agent A2.json')));

  const corRoot = tempDir('choices');
  const c = makeScope(corRoot, SCOPE_A);
  fs.writeFileSync(path.join(c.dir, 'choices'), 'not a folder');
  const env = { SWARM_AGENT_NAME: 'Builder 1', SPALESTUDIO_SWARM_SCOPE_ID: SCOPE_A, SWARM_AGENT_TOKEN: 'tok', SPALE_RESOURCE_NONCE: 'a'.repeat(32) };
  const results = ['stop', 'session-end', 'permission-request', 'pre-tool-use'].map((e) => hookRun(c, e, env, hookInput({ tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'Q', header: 'H', options: [{ label: 'A' }], multiSelect: false }] } }, corRoot)));
  check('the hook exits 0 with a corrupt choices folder', results.every((r) => r.status === 0 && r.stdout === ''), results.map((r) => [r.status, r.stderr.slice(0, 80)]));
}

async function choiceCases() {
  console.log('--- choice flow');
  const root = tempDir('flow');
  const s = makeScope(root, SCOPE_A);
  const choices = path.join(s.dir, 'choices');
  const secret = 'flow-secret';
  const agent = 'Builder 2';
  const token = await mailToken(secret, agent);
  const env = { SWARM_AGENT_NAME: agent, SWARM_AGENT_TOKEN: token, SPALE_RESOURCE_NONCE: 'b'.repeat(32), SPALESTUDIO_SWARM_SCOPE_ID: SCOPE_A };
  const hook = path.join(s.bin, 'sp-claude-hook.cjs');
  const source = fs.readFileSync(hook, 'utf8');
  const quick = (ms: number) => fs.writeFileSync(hook, source.replace('const CHOICE_WAIT_MS = 120_000;', `const CHOICE_WAIT_MS = ${ms};`));
  const pending = () => names(choices).filter((n) => n.startsWith('choice-'));
  const request = async () => {
    for (let i = 0; i < 300; i += 1) {
      const name = names(choices).find((n) => /^choice-\d+-[a-f0-9]{16}\.json$/.test(n));
      if (name) { try { return { name, record: readJson(path.join(choices, name)) }; } catch { } }
      await pause(10);
    }
    throw new Error('hook published no request');
  };
  const permission = { tool_name: 'Bash', tool_input: { command: 'npm test' } };

  const over = { tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'Q', header: 'h'.repeat(121), multiSelect: false, options: [{ label: 'A', description: '' }] }] } };
  const started = Date.now();
  const header = hookRun(s, 'pre-tool-use', env, hookInput(over, root));
  check('an over-long header falls back at once with no wait', header.status === 0 && header.stdout === '' && Date.now() - started < 3000 && pending().length === 0, Date.now() - started);
  const limits: Array<[string, object]> = [
    ['question', { question: 'q'.repeat(4001), header: '', options: [{ label: 'A' }] }],
    ['option count', { question: 'Q', header: '', options: Array.from({ length: 21 }, (_, i) => ({ label: 'o' + i })) }],
    ['label', { question: 'Q', header: '', options: [{ label: 'l'.repeat(501) }] }],
    ['description', { question: 'Q', header: '', options: [{ label: 'A', description: 'd'.repeat(4001) }] }],
    ['blank label', { question: 'Q', header: '', options: [{ label: '' }] }],
  ];
  for (const [what, question] of limits) {
    const t0 = Date.now();
    const r = hookRun(s, 'pre-tool-use', env, hookInput({ tool_name: 'AskUserQuestion', tool_input: { questions: [question] } }, root));
    check('over-limit ' + what + ' falls back at once', r.status === 0 && r.stdout === '' && Date.now() - t0 < 3000);
  }
  const five = hookRun(s, 'pre-tool-use', env, hookInput({ tool_name: 'AskUserQuestion', tool_input: { questions: Array.from({ length: 5 }, () => ({ question: 'Q', options: [{ label: 'A' }] })) } }, root));
  check('five questions fall back at once', five.status === 0 && five.stdout === '');
  const big = hookRun(s, 'permission-request', env, hookInput({ tool_name: 'Bash', tool_input: { command: 'x'.repeat(32100) } }, root));
  check('an action too long to show in full is never shown clipped', big.status === 0 && big.stdout === '' && pending().length === 0);
  const quotes = hookRun(s, 'permission-request', env, hookInput({ tool_name: 'Bash', tool_input: { command: '"'.repeat(9000) + '\\'.repeat(9000) } }, root));
  check('a request over the file size the app reads falls back at once', quotes.status === 0 && quotes.stdout === '' && pending().length === 0, quotes.stderr);

  const label = (q: number, o: number) => `q${q}o${o} ` + 'L'.repeat(490);
  const bigQuestions = Array.from({ length: 4 }, (_, q) => ({ question: 'Which ' + q + '?', header: 'H', multiSelect: true, options: Array.from({ length: 20 }, (_, o) => ({ label: label(q, o), description: '' })) }));
  const bigChild = spawn(process.execPath, [hook, 'pre-tool-use'], { env: cleanEnv(env), windowsHide: true });
  let bigOut = '';
  bigChild.stdout.on('data', (d) => { bigOut += d; });
  const bigDone = new Promise<number | null>((r) => bigChild.on('close', r));
  bigChild.stdin.end(hookInput({ tool_name: 'AskUserQuestion', tool_input: { questions: bigQuestions } }, root));
  const bigRequest = await request();
  const parsedBig = parseChoiceRequest(bigRequest.record)!;
  const bigAnswer: any = { action: 'answer', answers: bigQuestions.map(() => ({ selected: Array.from({ length: 20 }, (_, i) => i), other: 'F'.repeat(3990) })) };
  fs.writeFileSync(path.join(choices, bigRequest.name.replace('.json', '.answer.json')), JSON.stringify(await signedChoiceAnswer(secret, parsedBig, bigAnswer)));
  await bigDone;
  const bigReason = JSON.parse(bigOut).hookSpecificOutput.permissionDecisionReason as string;
  check('a large answer arrives complete through a pipe', bigOut.length > 50_000 && bigReason.includes('q3o19 ') && bigReason.includes('F'.repeat(3990)) && bigOut.endsWith('\n'), bigOut.length);

  const askAndAnswer = async (input: object, answerFor: (record: any, parsed: any) => Promise<string | null>) => {
    fs.writeFileSync(hook, source);
    const child = spawn(process.execPath, [hook, 'permission-request'], { env: cleanEnv(env), windowsHide: true });
    let out = ''; let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    const done = new Promise<number | null>((r) => child.on('close', r));
    child.stdin.end(hookInput(input, root));
    const found = await request();
    const text = await answerFor(found.record, parseChoiceRequest(found.record));
    if (text !== null) fs.writeFileSync(path.join(choices, found.name.replace('.json', '.answer.json')), text);
    return { code: await done, out, err };
  };
  const signedFor = (action: string) => async (_r: any, parsed: any) => JSON.stringify(await signedChoiceAnswer(secret, parsed, { action } as any));
  const otherRequest: any = { kind: 'permission', id: 'choice-1-ffffffffffffffff', agent, questions: [] };

  const allowed = await askAndAnswer(permission, signedFor('allow'));
  const lines = allowed.out.trim().split('\n');
  check('only one JSON object on stdout under permission-request', allowed.code === 0 && lines.length === 1 && JSON.parse(lines[0]).hookSpecificOutput.decision.behavior === 'allow', allowed.out);
  const denied = await askAndAnswer(permission, signedFor('deny'));
  check('deny carries a plain message', /declined/i.test(JSON.parse(denied.out).hookSpecificOutput.decision.message), denied.out);
  const foreignForm = await askAndAnswer(permission, async () => JSON.stringify(await signedChoiceAnswer(secret, otherRequest, { action: 'allow' })));
  check('an answer signed for another request is refused', foreignForm.code === 0 && foreignForm.out === '', foreignForm);
  const swapped = await askAndAnswer(permission, async (r) => JSON.stringify({ ...(await signedChoiceAnswer(secret, otherRequest, { action: 'allow' })), id: r.id }));
  check('the same answer relabelled with this id is refused too', swapped.code === 0 && swapped.out === '', swapped);
  const crossTag = await askAndAnswer(permission, async (r) => { const body = JSON.stringify({ action: 'allow' }); return JSON.stringify({ id: r.id, body, sig: await mailSignature(token, { id: r.id, from: '@operator', to: agent, type: 'choice_grant', body }) }); });
  check('a signature carrying another type tag cannot pass as an answer', crossTag.code === 0 && crossTag.out === '', crossTag);
  const garbage = await askAndAnswer(permission, async () => 'not json at all');
  check('an unreadable answer ends the wait with no output', garbage.code === 0 && garbage.out === '', garbage);

  const grantStart = await askAndAnswer(permission, signedFor('allow-session'));
  check('allow-session allows now', JSON.parse(grantStart.out).hookSpecificOutput.decision.behavior === 'allow');
  const grants = names(choices).filter((n) => n.startsWith('grant-'));
  check('allow-session writes one owned, signed grant', grants.length === 1 && readJson(path.join(choices, grants[0])).agent === agent && readJson(path.join(choices, grants[0])).nativeSessionId === 'session-1');
  const reuse = hookRun(s, 'permission-request', env, hookInput(permission, root));
  check('the grant covers the same call at once', JSON.parse(reuse.stdout).hookSpecificOutput.decision.behavior === 'allow');
  quick(150);
  const otherTool = hookRun(s, 'permission-request', env, hookInput({ tool_name: 'PowerShell', tool_input: permission.tool_input }, root));
  check('a grant for one tool input does not cover another tool with the same input', otherTool.status === 0 && otherTool.stdout === '', otherTool);
  const otherNonce = hookRun(s, 'permission-request', { ...env, SPALE_RESOURCE_NONCE: 'c'.repeat(32) }, hookInput(permission, root));
  check('a grant from an earlier nonce is refused', otherNonce.status === 0 && otherNonce.stdout === '', otherNonce);
  const otherSession = hookRun(s, 'permission-request', env, JSON.stringify({ cwd: root, session_id: 'session-2', ...permission }));
  check('a grant does not cover another native session', otherSession.status === 0 && otherSession.stdout === '', otherSession);
  const grantFile = path.join(choices, grants[0]);
  const realGrant = fs.readFileSync(grantFile, 'utf8');
  fs.writeFileSync(grantFile, JSON.stringify({ ...JSON.parse(realGrant), sig: '0'.repeat(64) }));
  const forgedGrant = hookRun(s, 'permission-request', env, hookInput(permission, root));
  check('a grant with a bad signature is refused', forgedGrant.status === 0 && forgedGrant.stdout === '', forgedGrant);
  fs.writeFileSync(hook, source);
  fs.writeFileSync(grantFile, realGrant);

  for (const drop of ['SWARM_AGENT_TOKEN', 'SPALE_RESOURCE_NONCE']) {
    const lacking: Record<string, string> = { ...env }; delete lacking[drop];
    const t0 = Date.now();
    const r = hookRun(s, 'permission-request', lacking, hookInput({ tool_name: 'Bash', tool_input: { command: 'other' } }, root));
    check('no ' + drop + ': nothing asked and no output', r.status === 0 && r.stdout === '' && Date.now() - t0 < 3000);
  }
  const noSession = hookRun(s, 'permission-request', env, JSON.stringify({ cwd: root, tool_name: 'Bash', tool_input: { command: 'other' } }));
  check('no session id: nothing asked and no output', noSession.status === 0 && noSession.stdout === '');

  quick(800);
  const victim = spawn(process.execPath, [hook, 'permission-request'], { env: cleanEnv(env), windowsHide: true });
  const victimDone = new Promise<number | null>((r) => victim.on('close', r));
  victim.stdin.end(hookInput({ tool_name: 'Bash', tool_input: { command: 'orphan' } }, root));
  const orphan = await request();
  victim.kill('SIGKILL');
  await victimDone;
  check('a killed hook does not hang and leaves its request behind', fs.existsSync(path.join(choices, orphan.name)));
  await pause(900);
  check('the orphaned request has expired for the app', parseChoiceRequest(readJson(path.join(choices, orphan.name))) === null);
  hookRun(s, 'stop', env, hookInput({}, root));
  check('stop sweeps the orphaned request', !fs.existsSync(path.join(choices, orphan.name)));

  fs.writeFileSync(hook, source);
  for (const signal of ['SIGINT', 'SIGTERM']) {
    const waiter = spawn(process.execPath, ['-r', signalShim, hook, 'permission-request'], { env: cleanEnv({ ...env, EMIT_SIGNAL: signal, EMIT_AFTER: '500' }), windowsHide: true });
    let out = '';
    waiter.stdout.on('data', (d) => { out += d; });
    const closed = new Promise<number | null>((r) => waiter.on('close', r));
    waiter.stdin.end(hookInput({ tool_name: 'Bash', tool_input: { command: 'interrupted ' + signal } }, root));
    const t0 = Date.now();
    const seen = await request();
    const code = await Promise.race([closed, pause(5000).then(() => 'hung')]);
    check(signal + ' ends the wait promptly and removes the request', code === 0 && out === '' && Date.now() - t0 < 4000 && !fs.existsSync(path.join(choices, seen.name)), { code, ms: Date.now() - t0 });
  }

  const gone = spawn(process.execPath, [hook, 'permission-request'], { env: cleanEnv(env), windowsHide: true });
  const goneDone = new Promise<number | null>((r) => gone.on('close', r));
  gone.stdin.end(hookInput({ tool_name: 'Bash', tool_input: { command: 'withdrawn' } }, root));
  const withdrawn = await request();
  fs.rmSync(path.join(choices, withdrawn.name));
  check('a withdrawn request ends the wait', await Promise.race([goneDone, pause(3000).then(() => 'hung')]) === 0);
}

async function staleClaimCases() {
  console.log('--- claims left by a crash');
  const root = tempDir('stale');
  const s = makeScope(root, SCOPE_A);
  const box = path.join(s.dir, 'inbox', 'Builder 1');
  fs.mkdirSync(box, { recursive: true });
  const now = Date.now();
  const stale = `1789390000000-00000001.json.claim-${now - CLAIM_LEASE_MS - 1}-99999`;
  const fresh = `1789390000000-00000002.json.claim-${now}-99999`;
  fs.writeFileSync(path.join(box, stale), letter('1789390000000-00000001', 'stale'));
  fs.writeFileSync(path.join(box, fresh), letter('1789390000000-00000002', 'fresh'));
  fs.writeFileSync(path.join(box, 'other.txt'), 'x');
  const restored = await restoreStaleClaims(box, names(box), now);
  check('only a claim past its lease is restored', restored.length === 1 && restored[0] === '1789390000000-00000001.json' && fs.existsSync(path.join(box, fresh)) && fs.existsSync(path.join(box, 'other.txt')), restored);
  fs.rmSync(path.join(box, '1789390000000-00000001.json'));

  const heard: string[] = [];
  const watched = `1789390000000-00000003.json.claim-${now - CLAIM_LEASE_MS - 1}-99999`;
  fs.writeFileSync(path.join(box, watched), letter('1789390000000-00000003', 'found by the poll'));
  const watcher = createMailWatcher({ rootPath: root, scopeId: SCOPE_A, workspaceId: 'w', agentLabels: ['Builder 1'], onMessage: () => true, onClaimRestored: (label) => heard.push(label) });
  for (let i = 0; i < 100 && heard.length === 0; i += 1) await pause(50);
  watcher.destroy();
  check('the mail watcher restores a stale claim on its own poll', fs.existsSync(path.join(box, '1789390000000-00000003.json')) && !fs.existsSync(path.join(box, watched)), names(box));
  check('and tells the controller which agent it was for', heard.length === 1 && heard[0] === 'Builder 1', heard);
  check('a claim still inside its lease is left to its reader', fs.existsSync(path.join(box, fresh)));
}

async function retractCases() {
  console.log('--- retraction');
  const root = tempDir('retract');
  const r = makeScope(root, SCOPE_A, [{ label: 'Builder 1', role: 'builder' }, { label: 'Builder 2', role: 'builder' }]);
  const env = { SWARM_AGENT_NAME: 'Builder 1' };
  const box1 = path.join(r.dir, 'inbox', 'Builder 1');
  const box2 = path.join(r.dir, 'inbox', 'Builder 2');
  const feed = path.join(r.dir, 'transcript');
  const sendOne = (body: string) => { mail(r, ['send', '--to', 'Builder 1', '--body', body], { SWARM_AGENT_NAME: 'Coordinator 1' }); return jsonNames(box1).sort().pop()!.slice(0, -'.json'.length); };

  const first = sendOne('retract wins');
  const won = await retractSwarmMail(root, SCOPE_A, first, ['Builder 1']);
  const late = mail(r, ['check', '--consume'], env);
  check('retraction first: it wins and the reader sees nothing', won === true && late.stdout === '' && jsonNames(feed).length === 0 && names(box1).length === 0, { won, late: late.stdout, box: names(box1) });

  const second = sendOne('consume wins');
  const flag = path.join(root, 'held.flag');
  const reader = asyncRun(['-r', holdShim, path.join(r.bin, 'sp-mail.cjs'), 'check', '--consume'], { ...env, HOLD_FLAG: flag });
  while (!fs.existsSync(flag)) await pause(10);
  const lost = await retractSwarmMail(root, SCOPE_A, second, ['Builder 1']);
  const delivered = await reader;
  check('claim first: retraction loses cleanly and the reader delivers once', lost === false && (delivered.stdout.match(/consume wins/g) ?? []).length === 1 && jsonNames(feed).length === 1 && names(box1).length === 0, { lost, out: delivered.stdout, box: names(box1) });
  fs.rmSync(path.join(feed, jsonNames(feed)[0]));

  const everyone = (body: string) => { mail(r, ['send', '--to', '@all', '--body', body], { SWARM_AGENT_NAME: 'Coordinator 1' }); return jsonNames(box1).sort().pop()!.slice(0, -'.json'.length); };
  const third = everyone('one copy read');
  fs.rmSync(path.join(box2, third + '.json'));
  const partial = await retractSwarmMail(root, SCOPE_A, third, ['Builder 1', 'Builder 2']);
  check('one copy already read: nothing is taken, every claim is put back', partial === false && jsonNames(box1).includes(third + '.json') && !names(box1).some((n) => n.includes('.claim-')) && jsonNames(feed).length === 1, { partial, box: names(box1) });
  fs.rmSync(path.join(box1, third + '.json'));
  fs.rmSync(path.join(feed, jsonNames(feed)[0]));

  const fourth = everyone('all copies');
  const whole = await retractSwarmMail(root, SCOPE_A, fourth, ['Builder 1', 'Builder 2', 'Builder 1']);
  check('all copies held: every copy and the transcript go', whole === true && names(box1).length === 0 && names(box2).length === 0 && jsonNames(feed).length === 0, { whole, box1: names(box1), box2: names(box2) });

  const bridge = (globalThis as any).window.spalestudio;
  const realRename = bridge.fsRename;
  const realRemove = bridge.swarmRemove;
  const fifth = everyone('taken mid-retraction');
  bridge.fsRename = async (oldPath: string, newName: string) => {
    const result = await realRename(oldPath, newName);
    if (oldPath.includes('Builder 1') && newName.includes('.claim-')) fs.rmSync(path.join(box2, fifth + '.json'), { force: true });
    return result;
  };
  bridge.swarmRemove = async (p: string) => {
    if (p.includes(fifth + '.json.claim-') && jsonNames(box2).includes(fifth + '.json')) bridge.deletedTooEarly = true;
    return realRemove(p);
  };
  const midway = await retractSwarmMail(root, SCOPE_A, fifth, ['Builder 1', 'Builder 2']);
  bridge.fsRename = realRename;
  check('a copy taken mid-retraction: it loses, and the copy it held comes back', midway === false && jsonNames(box1).includes(fifth + '.json') && !names(box1).some((n) => n.includes('.claim-')) && jsonNames(feed).length === 1, { midway, box: names(box1) });
  fs.rmSync(path.join(box1, fifth + '.json'));
  fs.rmSync(path.join(feed, jsonNames(feed)[0]));
  const sixth = everyone('nothing goes early');
  const held = await retractSwarmMail(root, SCOPE_A, sixth, ['Builder 1', 'Builder 2']);
  check('nothing is deleted until every copy is held', held === true && !bridge.deletedTooEarly);
  bridge.swarmRemove = realRemove;

  let both = 0; let neither = 0; let single = 0;
  for (let round = 0; round < 25; round += 1) {
    const id = sendOne('race ' + round);
    const [taken, seen] = await Promise.all([retractSwarmMail(root, SCOPE_A, id, ['Builder 1']), asyncRun([path.join(r.bin, 'sp-mail.cjs'), 'check', '--consume'], env)]);
    const printed = seen.stdout.includes('race ' + round);
    if (taken && printed) both += 1; else if (!taken && !printed) neither += 1; else single += 1;
    for (const f of names(box1)) fs.rmSync(path.join(box1, f), { force: true });
  }
  check('25 live races: exactly one side won each round', both === 0 && neither === 0 && single === 25, { both, neither, single });
}

async function recoveryCases() {
  console.log('--- recovery, stop and older folders');
  const root = tempDir('older');
  const id = SCOPE_A;
  const s = makeScope(root, id);
  const box = path.join(s.dir, 'inbox', 'Builder 1');
  fs.mkdirSync(path.join(box, 'overflow'), { recursive: true });
  fs.mkdirSync(path.join(s.dir, 'inbox', '@operator'), { recursive: true });
  fs.mkdirSync(path.join(s.dir, 'status'), { recursive: true });
  fs.mkdirSync(path.join(s.dir, 'choices'), { recursive: true });
  const ids = ['1789390000000-0a0b0c0d', 'ui-1789390000001-k3j2h1', 'external-' + 'e'.repeat(32) + '-abc'];
  ids.forEach((m, n) => fs.writeFileSync(path.join(box, m + '.json'), letter(m, `stored mail ${n}`, { sig: 'a'.repeat(64) })));
  fs.writeFileSync(path.join(box, 'overflow', '1789380000000-00000001.json'), letter('1789380000000-00000001', 'older overflow'));
  fs.writeFileSync(path.join(box, 'leftover.json.123.saving'), '{"half');
  fs.writeFileSync(path.join(box, 'bad.json.unreadable'), 'evidence');
  fs.writeFileSync(path.join(s.dir, 'status', 'Builder 1.json'), JSON.stringify({ status: 'idle', title: 't', body: '', agent: 'Builder 1', timestamp: 1 }) + '\n');
  fs.writeFileSync(path.join(s.dir, 'status', 'Builder 1.session.json'), JSON.stringify({ cli: 'opencode', id: 'x', agent: 'Builder 1', timestamp: 1 }) + '\n');
  fs.writeFileSync(path.join(s.dir, 'choices', 'choice-1-1111111111111111.json'), JSON.stringify({ id: 'choice-1-1111111111111111', agent: 'Gone', body: '{}', sig: '0'.repeat(64) }));
  const events = path.join(s.dir, 'plan', 'events');
  fs.mkdirSync(events, { recursive: true });
  const write = (file: string, event: object) => fs.writeFileSync(path.join(events, file), JSON.stringify(event, null, 2));
  write('0000000000000-seed-primary-goal.json', { id: 'seed-primary-goal', type: 'goal_created', timestamp: 10, actorLabel: 'SYSTEM', goal: { id: 'goal-primary', title: 'First goal', status: 'active' } });
  write('goal-rewrite-20.json', { id: 'goal-rewrite-20', type: 'goal_updated', timestamp: 20, actorLabel: 'SYSTEM', goal: { id: 'goal-primary', title: 'Second goal' } });
  write('evt-operator-1.json', { id: 'evt-operator-11111111-1111-1111-1111-111111111111', type: 'task_created', timestamp: 30, actorLabel: '@operator', task: { id: 'task-kmxyz123-0a0b0c0d', title: 'A task', ownerAgentLabel: 'Builder 1' } });
  write('evt-1.json', { id: 'evt-kmxyz124-0a0b0c0e', type: 'task_updated', timestamp: 40, actorLabel: 'Builder 1', task: { id: 'task-kmxyz123-0a0b0c0d', status: 'building' } });
  write('evt-sysnote-1.json', { id: 'evt-sysnote-kmxyz125-abc123', type: 'task_note_added', timestamp: 50, actorLabel: 'SYSTEM', taskId: 'task-kmxyz123-0a0b0c0d', note: { id: 'note-evt-sysnote', agentLabel: 'SYSTEM', text: 'Round 1', timestamp: 50 } });
  write('evt-removed-1.json', { id: 'evt-removed-kmxyz126-abc123', type: 'task_removed', timestamp: 60, actorLabel: '@operator', taskId: 'gone-task' });
  write('evt-merge.json', { id: 'evt-kmxyz127-0a0b0c0f', type: 'task_created', timestamp: 70, actorLabel: 'Coordinator 1', task: { id: 'task-kmxyz123-0a0b0c0d', title: 'Merged by a second create', status: 'review' } });
  const env = { SWARM_AGENT_NAME: 'Builder 1' };
  const read = mail(s, ['check', '--consume'], env);
  check('stored mail reads: helper, app and external ids', ids.every((_, n) => read.stdout.includes(`stored mail ${n}`)), read.stdout);
  check('leftover temps and evidence files are left alone and never printed', fs.existsSync(path.join(box, 'leftover.json.123.saving')) && fs.existsSync(path.join(box, 'bad.json.unreadable')) && !read.stdout.includes('evidence'));
  const overflow = mail(s, ['check', '--overflow', '--consume'], env);
  check('an existing overflow folder is consumed', overflow.stdout.includes('older overflow') && jsonNames(path.join(box, 'overflow')).length === 0);
  const state = JSON.parse(swarm(s, ['state']).stdout);
  const appEvents: any[] = jsonNames(events).map((f) => parsePlanEvent(readJson(path.join(events, f)), 'w'));
  const app: any = applyPlanEvents({ goals: [], tasks: [] }, appEvents.sort((a, b) => a.timestamp - b.timestamp));
  check('every id form folds, and agrees with the renderer', state.goals[0].title === 'Second goal' && state.tasks.length === 1 && ['title', 'status', 'ownerAgentLabel', 'updatedAt'].every((f) => state.tasks[0][f] === app.tasks[0][f]) && JSON.stringify(state.tasks[0].notes) === JSON.stringify(app.tasks[0].notes) && JSON.stringify(state.removed) === '["gone-task"]', { state: state.tasks[0], app: app.tasks[0] });
  const paths = swarmPaths(root, id);
  await ensureClaudeHooks(paths);
  check('hooks install over an existing folder', (readJson(paths.claudeSettings).hooks.Stop ?? []).length === 1);
  await removeClaudeHooks(paths);
  check('hooks clean up', !readJson(paths.claudeSettings).hooks);

  const formsRoot = tempDir('forms');
  const f = makeScope(formsRoot, SCOPE_A);
  const bodyFile = path.join(formsRoot, 'body.md');
  fs.writeFileSync(bodyFile, 'from a file\n');
  const nonce = 'n'.repeat(32);
  const ok = (name: string, r: { status: number | null; stderr: string }) => check('form: ' + name, r.status === 0, r.stderr);
  ok('send --to --body', mail(f, ['send', '--to', 'Builder 1', '--body', 'x']));
  ok('send --type', mail(f, ['send', '--to', '@operator', '--type', 'worker_done', '--body', 'x']));
  for (const type of ['message', 'status', 'escalation', 'worker_done', 'swarm_complete', 'resource_yield']) ok('send type ' + type, mail(f, ['send', '--to', 'Builder 1', '--type', type, '--body', 'plain text body']));
  ok('send --body-file', mail(f, ['send', '--to', '@all', '--body-file', bodyFile]));
  ok('send --body-file -', mail(f, ['send', '--to', '@all', '--body-file', '-'], undefined, 'stdin text'));
  ok('send --body-stdin', mail(f, ['send', '--to', '@all', '--body-stdin'], undefined, 'stdin text'));
  ok('send escalation flags', mail(f, ['send', '--to', 'Builder 1', '--type', 'escalation', '--body', 'b', '--reason', 'r', '--blocking-path', 'p', '--decision', 'd']));
  ok('check', mail(f, ['check'], env));
  ok('check --overflow', mail(f, ['check', '--overflow'], env));
  ok('check --consume', mail(f, ['check', '--consume'], env));
  ok('check --inject', mail(f, ['check', '--inject'], env));
  ok('check --overflow --consume', mail(f, ['check', '--overflow', '--consume'], env));
  ok('agents', mail(f, ['agents']));
  check('agents prints agents.json verbatim', mail(f, ['agents']).stdout === fs.readFileSync(path.join(f.dir, 'agents.json'), 'utf8'));
  ok('yield --body', mail(f, ['yield', '--body', 'c'], { SPALE_RESOURCE_NONCE: nonce }));
  ok('yield --body-file', mail(f, ['yield', '--body-file', bodyFile], { SPALE_RESOURCE_NONCE: nonce }));
  ok('yield --body-stdin', mail(f, ['yield', '--body-stdin'], { SPALE_RESOURCE_NONCE: nonce }, 'c'));
  const unknownCommand = mail(f, ['wat']);
  check('an unknown command prints two lines and exits 1', unknownCommand.status === 1 && unknownCommand.stderr.trim().split('\n').length === 2 && unknownCommand.stderr.includes('wat'), unknownCommand);
  ok('goal create', swarm(f, ['goal', 'create', '--title', 'G', '--id', 'g1', '--description', 'D', '--status', 'active']));
  ok('goal update', swarm(f, ['goal', 'update', '--id', 'g1', '--title', 'G2', '--status', 'blocked']));
  ok('goal update primary', swarm(f, ['goal', 'update', '--id', 'primary', '--description', 'D2']));
  check('goal update of an unknown id', swarm(f, ['goal', 'update', '--id', 'nope', '--title', 'x']).stderr.includes('Unknown goal id: nope'));
  check('goal create with an invalid status falls back to active', swarm(f, ['goal', 'create', '--title', 'H', '--id', 'g2', '--status', 'weird']).status === 0 && JSON.parse(swarm(f, ['state']).stdout).goals[1].status === 'active');
  ok('task create all options', swarm(f, ['task', 'create', '--id', 't1', '--title', 'T', '--goal', 'primary', '--description', 'D', '--status', 'planning', '--owner', 'Builder 1', '--files', 'a,b', '--acceptance', 'one, two;three', '--depends', 'x,y']));
  ok('task update fields', swarm(f, ['task', 'update', '--id', 't1', '--title', 'T2', '--description', 'D2', '--status', 'blocked', '--owner', 'Builder 2', '--files', 'c', '--acceptance', 'four', '--depends', 'z', '--blocked', 'why']));
  ok('task update --blockedReason', swarm(f, ['task', 'update', '--id', 't1', '--blockedReason', 'because']));
  ok('task update --note', swarm(f, ['task', 'update', '--id', 't1', '--note', 'n']));
  check('task update with nothing', swarm(f, ['task', 'update', '--id', 't1']).stderr.includes('No task update provided'));
  check('task update of an unknown id', swarm(f, ['task', 'update', '--id', 'nope', '--note', 'n']).stderr.includes('Unknown task id: nope'));
  ok('task list', swarm(f, ['task', 'list']));
  ok('task list --goal --owner', swarm(f, ['task', 'list', '--goal', 'primary', '--owner', 'Builder 2']));
  ok('task review', swarm(f, ['task', 'review', '--id', 't1', '--reviewer', 'R']));
  ok('state', swarm(f, ['state']));
  check('role with no bus exits 1', swarm(f, ['role', 'status', '--id', 'r']).status === 1);
  check('there is no remove verb', swarm(f, ['task', 'remove', '--id', 't1']).status === 1 && swarm(f, ['task', 'list', '--json']).stdout.includes('"t1"'));

  const preserveRoot = tempDir('preserve');
  const p = makeScope(preserveRoot, SCOPE_A);
  mail(p, ['send', '--to', 'Builder 1', '--body', 'kept mail']);
  swarm(p, ['goal', 'create', '--title', 'Kept goal']);
  swarm(p, ['task', 'create', '--id', 'kept', '--title', 'Kept task']);
  fs.mkdirSync(path.join(p.dir, 'inbox', 'Builder 1', 'overflow'), { recursive: true });
  fs.writeFileSync(path.join(p.dir, 'inbox', 'Builder 1', 'overflow', '1789390000000-00000001.json'), letter('1789390000000-00000001', 'kept overflow'));
  run(p, 'sp-notify.cjs', ['running', 'T', ''], { SWARM_AGENT_NAME: 'Builder 1' });
  fs.writeFileSync(path.join(p.bin, 'sp-mail.cjs'), '// stale helper');
  await initSwarmMailbox({ rootPath: preserveRoot, scopeId: SCOPE_A, agents: [{ label: 'Builder 1', role: 'builder' }], goal: 'Kept goal', preserveExisting: true, agentTypes: ['codex'] });
  check('a preserved launch rewrites bin/ and keeps inbox, plan, overflow and status', fs.readFileSync(path.join(p.bin, 'sp-mail.cjs'), 'utf8') === mailScript()
    && jsonNames(path.join(p.dir, 'inbox', 'Builder 1')).length === 1 && jsonNames(path.join(p.dir, 'inbox', 'Builder 1', 'overflow')).length === 1
    && jsonNames(path.join(p.dir, 'plan', 'events')).length >= 1 && fs.existsSync(path.join(p.dir, 'status', 'Builder 1.json')) && jsonNames(path.join(p.dir, 'transcript')).length === 1);
  check('and a reservation survives it, so the id stays refused', swarm(p, ['task', 'create', '--id', 'kept', '--title', 'Again']).status === 1);

  await teardownSwarmMailbox(preserveRoot, SCOPE_A);
  const nudgeGone = !fs.existsSync(path.join(p.dir, 'nudges'));
  const afterStop = mail(p, ['send', '--to', 'Builder 1', '--body', 'after stop']);
  check('after teardown sp-mail send recreates nudges/', nudgeGone && afterStop.status === 0 && fs.existsSync(path.join(p.dir, 'nudges', 'Builder 1.txt')), afterStop);

  check('the same source gives the same bytes twice', [mailScript, swarmScript, notifyScript, claudeHookScript].every((make) => make() === make()));
}

async function main() {
  installBridge();
  const s = hostileRecipients();
  await sendCases(s);
  readCases();
  await claimCases();
  yieldCases();
  await planCases();
  await reservationCases();
  labelCases();
  scopeCases();
  await choiceCases();
  await staleClaimCases();
  await retractCases();
  await recoveryCases();
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exitCode = 1;
}

main().catch((problem) => { console.error(problem); process.exitCode = 1; }).finally(() => {
  for (const d of temps) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { } }
});
