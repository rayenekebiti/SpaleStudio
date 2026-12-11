const VERIFICATION_ENGINE = String.raw`const VERIFY_KINDS = ['test', 'typecheck', 'lint', 'build', 'check'];
const VERIFY_ID_RE = /^[0-9a-f]{32}$/;
const EVIDENCE_TAG_RE = /\bEVIDENCE:\s*([0-9a-f]{32})\b/g;
const FINALIZED_TAG_RE = /\bFINALIZED:\s*([0-9a-f]{32})\b/g;

function verifyDir() {
  const osMod = require('os');
  const raw = (process.env.SPALE_VERIFICATION_DIR || '').trim();
  if (raw) return path.resolve(raw.startsWith('~') ? path.join(osMod.homedir(), raw.slice(1)) : raw);
  return path.join(osMod.homedir(), '.spalestudio', 'verification');
}

function verifyRecordPath(id) {
  if (!VERIFY_ID_RE.test(id || '')) throw new Error('Invalid evidence id: ' + String(id));
  return path.join(verifyDir(), id + '.json');
}

function writeVerifyRecord(record) {
  const fsMod = require('fs');
  const dir = verifyDir();
  fsMod.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try { fsMod.chmodSync(dir, 0o700); } catch {}
  const tmp = path.join(dir, '.tmp-' + crypto.randomBytes(6).toString('hex') + '.json');
  try {
    fsMod.writeFileSync(tmp, JSON.stringify(record, null, 2) + '\n', { mode: 0o600 });
    fsMod.renameSync(tmp, verifyRecordPath(record.id));
  } finally {
    try { if (fsMod.existsSync(tmp)) fsMod.unlinkSync(tmp); } catch {}
  }
}

function loadVerifyRecord(id) {
  const fsMod = require('fs');
  let rec;
  try {
    rec = JSON.parse(fsMod.readFileSync(verifyRecordPath(id), 'utf8'));
  } catch (err) {
    throw new Error('Cannot read evidence ' + id + ': ' + err.message);
  }
  if (!rec || rec.id !== id || rec.version !== 1) throw new Error('Evidence ' + id + ' has an invalid envelope');
  return rec;
}

function runGitCapture(cwd, args) {
  const { spawnSync } = require('child_process');
  const r = spawnSync('git', ['-C', cwd, ...args], {
    encoding: 'buffer',
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
  });
  if (r.error || r.status !== 0) {
    const detail = (r.stderr ? r.stderr.toString('utf8').trim() : '') || (r.error ? r.error.message : 'git failed');
    throw new Error('Verification requires a readable git worktree: ' + detail);
  }
  return r.stdout;
}

function snapshotWorktree(cwd) {
  const fsMod = require('fs');
  const root = fsMod.realpathSync(runGitCapture(cwd, ['rev-parse', '--show-toplevel']).toString('utf8').trim());
  const head = runGitCapture(root, ['rev-parse', 'HEAD']).toString('utf8').trim();
  const listed = runGitCapture(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']).toString('utf8');
  const status = runGitCapture(root, ['status', '--porcelain=v1', '--untracked-files=all']).toString('utf8');
  const entries = listed.split('\0').filter(Boolean).sort();
  const hash = crypto.createHash('sha256');
  for (const rel of entries) {
    const full = path.join(root, rel);
    hash.update(rel + '\0', 'utf8');
    let st;
    try {
      st = fsMod.lstatSync(full);
    } catch {
      hash.update('missing\0');
      continue;
    }
    if (st.isSymbolicLink()) {
      hash.update('symlink\0' + fsMod.readlinkSync(full) + '\0', 'utf8');
    } else if (st.isFile()) {
      const mode = (st.mode & 0o7777).toString(8).padStart(4, '0');
      hash.update('file\0' + mode + '\0');
      hash.update(fsMod.readFileSync(full));
    } else if (st.isDirectory()) {
      hash.update('gitlink\0');
    }
  }
  hash.update('status\0' + status, 'utf8');
  return { root, head, clean: status.trim().length === 0, treeHash: hash.digest('hex') };
}

function runVerifiedCheck(kind, command, cwd) {
  if (!VERIFY_KINDS.includes(kind)) throw new Error('Invalid check kind: ' + kind);
  if (!Array.isArray(command) || !command.length) throw new Error('No command provided after --');
  const { spawnSync } = require('child_process');
  const before = snapshotWorktree(cwd);
  const res = spawnSync(command[0], command.slice(1), {
    cwd: before.root,
    stdio: 'inherit',
    windowsHide: true,
    shell: false,
  });
  const exitCode = typeof res.status === 'number' ? res.status : 1;
  const after = snapshotWorktree(before.root);
  const record = {
    version: 1,
    recordType: 'check',
    id: crypto.randomBytes(16).toString('hex'),
    kind,
    command,
    createdAt: new Date().toISOString(),
    root: after.root,
    head: after.head,
    clean: after.clean,
    treeHash: after.treeHash,
    exitCode,
    worktreeChanged: before.treeHash !== after.treeHash,
  };
  writeVerifyRecord(record);
  return record;
}

function validateEvidenceIds(ids, cwd, requiredHead) {
  if (!ids || !ids.length) throw new Error('At least one passing evidence id is required');
  const current = snapshotWorktree(cwd);
  const records = [];
  for (const id of ids) {
    const rec = loadVerifyRecord(id);
    if (rec.recordType !== 'check') throw new Error(id + ' is not a check evidence record');
    if (rec.worktreeChanged) throw new Error(id + ' modified the worktree while the check ran');
    if (rec.exitCode !== 0) throw new Error(id + ' recorded non-zero exit code ' + rec.exitCode);
    if (rec.root !== current.root) throw new Error(id + ' belongs to a different worktree');
    if (rec.treeHash !== current.treeHash) throw new Error(id + ' is stale: files changed after that check');
    if (requiredHead && rec.head !== requiredHead) throw new Error(id + ' ran on ' + rec.head + ', not HEAD ' + requiredHead);
    records.push(rec);
  }
  return { current, records };
}

function verifyGithubCi(root, head) {
  const { spawnSync } = require('child_process');
  const remote = runGitCapture(root, ['remote', 'get-url', 'origin']).toString('utf8').trim();
  const match = remote.match(/github\.com[:/]([^/]+)\/([^/.]+?)(?:\.git)?$/i);
  if (!match) throw new Error('Cannot determine GitHub repository from origin remote');
  const repoSlug = match[1] + '/' + match[2];
  const r = spawnSync('gh', ['api', 'repos/' + repoSlug + '/commits/' + head + '/check-runs', '--paginate'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (r.error || r.status !== 0) throw new Error('Failed to query GitHub CI check-runs: ' + (r.stderr || (r.error && r.error.message) || 'gh failed'));
  const parsed = JSON.parse(r.stdout || '{}');
  const runs = Array.isArray(parsed.check_runs) ? parsed.check_runs : [];
  const passed = runs.filter((c) => c.status === 'completed' && c.conclusion === 'success');
  const bad = runs.filter((c) => c.status !== 'completed' || !['success', 'neutral', 'skipped'].includes(c.conclusion));
  if (bad.length) throw new Error('GitHub CI has pending or failed check runs on ' + head);
  if (!passed.length) throw new Error('No passing GitHub CI check runs found on ' + head);
  return { sha: head, checkRuns: passed.map((c) => ({ name: c.name, conclusion: c.conclusion })) };
}

function finalizeEvidence(ids, cwd, requireCi) {
  const current = snapshotWorktree(cwd);
  if (requireCi && !current.clean) throw new Error('CI acceptance requires a clean worktree; commit or remove all changes');
  const { records } = validateEvidenceIds(ids, cwd, requireCi ? current.head : undefined);
  const ci = requireCi ? verifyGithubCi(current.root, current.head) : null;
  const record = {
    version: 1,
    recordType: 'final',
    id: crypto.randomBytes(16).toString('hex'),
    createdAt: new Date().toISOString(),
    evidence: records.map((r) => r.id),
    ciRequired: !!requireCi,
    ci,
    root: current.root,
    head: current.head,
    clean: current.clean,
    treeHash: current.treeHash,
  };
  writeVerifyRecord(record);
  return record;
}

function validateFinalizedId(finalId, cwd, requireCi) {
  const rec = loadVerifyRecord(finalId);
  if (rec.recordType !== 'final') throw new Error(finalId + ' is not a finalization record');
  const current = snapshotWorktree(cwd);
  if (rec.root !== current.root || rec.treeHash !== current.treeHash) {
    throw new Error('Finalization ' + finalId + ' is stale or belongs to another worktree');
  }
  validateEvidenceIds(rec.evidence || [], cwd, requireCi ? current.head : undefined);
  if (requireCi) {
    if (!rec.ciRequired || !rec.ci) throw new Error('CI acceptance requires finalization with --require-ci');
    if (!current.clean || rec.head !== current.head || rec.ci.sha !== current.head) {
      throw new Error('CI evidence is not bound to clean current HEAD');
    }
  }
  return rec;
}

function extractTags(re, text) {
  const out = [];
  const seen = new Set();
  for (const m of String(text || '').matchAll(re)) {
    if (m[1] && !seen.has(m[1])) { seen.add(m[1]); out.push(m[1]); }
  }
  return out;
}
`;

const LABEL_RULE = String.raw`// A label names a folder or file under the scope, so it has to stay one path
// segment. Null means the value cannot be used as a name. The controller applies
// the same rule to the names people type, in safeAgentLabel.
function usableLabel(value) {
  const label = String(value).trim();
  const unsafe = !label || label.length > 160 || label.endsWith('.') || /[\/\\:\p{Cc}]/u.test(label);
  return unsafe ? null : label;
}
`;

const SEAL_RULE = String.raw`// HMAC-SHA256 of the five fields joined by LF, in lowercase hex.
function seal(token, id, from, to, type, body) {
  return crypto.createHmac('sha256', token).update([id, from, to, type, body].join('\n'), 'utf8').digest('hex');
}
`;

const STDIN_RULE = String.raw`function holdThread(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// Reads fd 0 to its end. A closed stdin reports EOF on Windows, and a
// non-blocking pipe reports EAGAIN until data arrives.
function readStdinBytes() {
  const pieces = [];
  const chunk = Buffer.alloc(64 * 1024);
  for (;;) {
    let count = 0;
    try {
      count = fs.readSync(0, chunk, 0, chunk.length, null);
    } catch (problem) {
      if (problem.code === 'EOF') break;
      if (problem.code !== 'EAGAIN') throw problem;
      holdThread(10);
      continue;
    }
    if (count === 0) break;
    pieces.push(Buffer.from(chunk.subarray(0, count)));
  }
  return Buffer.concat(pieces);
}
`;

export function rawClaudeHookScript(): string {
  return String.raw`#!/usr/bin/env node
'use strict';

// EVENT_RULES says what each Claude event does, as data. A choice is one
// pipeline, and QUESTION and PERMISSION fill in the parts that differ: what is
// asked, whether it is already settled, and how a decision becomes the reply.

const fs = require('fs');
const path = require('path');
const tty = require('tty');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const CHOICE_WAIT_MS = 120_000;
const WAIT_ROUND_MS = 100;
const ANSWER_READ_ROUNDS = 5;

const SCOPE_ID = /^[0-9a-f]{14}$/;
const SCOPE_MARKER_FILE = /^[0-9a-f]{14}\.json$/;
const NONCE = /^[a-f0-9]{32}$/;
const REQUEST_FILE = /^(choice-[0-9]+-[a-f0-9]{16})\.json$/;
const GRANT_FILE = /^grant-([a-f0-9]{64})\.json$/;
const OPERATOR = '@operator';

// What SpaleStudio accepts. A request over any of these would never reach the
// Operator, so it is not written and Claude's own prompt stays the fallback.
const MAX = {
  agent: 160, session: 240, tool: 200, detail: 32000, body: 128 * 1024, fileBytes: 160 * 1024,
  questions: 4, question: 4000, header: 120, options: 20, label: 500, description: 4000, freeText: 4000,
};

process.stdout.on('error', () => {});
process.stderr.on('error', () => {});
process.on('uncaughtException', (problem) => {
  say(problem && problem.message);
  process.exitCode = 0;
});

function say(text) {
  process.stderr.write('[sp-claude-hook] ' + text + '\n');
}

${SEAL_RULE}
${STDIN_RULE}
function sameSeal(expected, given) {
  if (typeof given !== 'string' || given.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(given));
}

function isFile(target) {
  try {
    return fs.statSync(target).isFile();
  } catch {
    return false;
  }
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function readJson(target) {
  try {
    return parseJson(fs.readFileSync(target, 'utf8'));
  } catch {
    return null;
  }
}

function removeFile(target) {
  try {
    fs.unlinkSync(target);
  } catch (problem) {
    if (problem.code !== 'ENOENT') say('could not remove ' + path.basename(target) + ': ' + problem.message);
  }
}

// The file appears whole or not at all. A crash leaves a .saving temp, which
// no listing reads.
function writeWhole(target, text) {
  const temp = target + '.' + process.pid + '.saving';
  fs.writeFileSync(temp, text);
  try {
    fs.renameSync(temp, target);
  } catch (problem) {
    removeFile(temp);
    throw problem;
  }
}

function readEvent() {
  if (tty.isatty(0)) return {};
  try {
    const parsed = JSON.parse(readStdinBytes().toString('utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

// Places to look for .spale: the session's folder, then the workspace this
// script sits in, then the working directory. A session may be in a subfolder.
function workspaceRoots(event, ownScope) {
  const swarms = path.dirname(ownScope);
  const spale = path.dirname(swarms);
  const inWorkspace = path.basename(swarms) === 'swarms' && path.basename(spale) === '.spale';
  const roots = [];
  if (typeof event.cwd === 'string' && event.cwd) roots.push(event.cwd);
  if (inWorkspace) roots.push(path.dirname(spale));
  try {
    roots.push(process.cwd());
  } catch {
    // The working directory was deleted.
  }
  return roots;
}

// A marker counts only when it names exactly this scope's own bin folder, so
// an edited marker cannot point the hook at another program.
function registeredScope(root, scope) {
  const marker = readJson(path.join(root, '.spale', 'claude-hooks', 'scopes', scope + '.json'));
  if (!marker || marker.binDir !== 'swarms/' + scope + '/bin') return null;
  return path.join(root, '.spale', 'swarms', scope);
}

function onlyRegisteredScope(roots) {
  for (const root of roots) {
    let names = [];
    try {
      names = fs.readdirSync(path.join(root, '.spale', 'claude-hooks', 'scopes')).filter((name) => name.endsWith('.json'));
    } catch {
      continue;
    }
    if (names.length === 0) continue;
    if (names.length > 1 || !SCOPE_MARKER_FILE.test(names[0])) return null;
    return registeredScope(root, names[0].slice(0, -'.json'.length));
  }
  return null;
}

// Hooks are registered per project, so a script can run for an agent of a
// different swarm in the same folder. The agent's own scope wins. A well-formed
// scope that is not registered here means this event is not ours to handle.
function findScope(event) {
  const ownScope = path.dirname(__dirname);
  const ownId = path.basename(ownScope);
  const ownReady = isFile(path.join(__dirname, 'sp-mail.cjs'));
  const wanted = process.env.SPALESTUDIO_SWARM_SCOPE_ID || '';
  const roots = workspaceRoots(event, ownScope);
  if (wanted && wanted === ownId && ownReady) return ownScope;
  const registered = SCOPE_ID.test(wanted) ? roots.map((root) => registeredScope(root, wanted)).find(Boolean) : null;
  if (registered) return registered;
  if (SCOPE_ID.test(wanted) && wanted !== ownId) return null;
  return ownReady ? ownScope : onlyRegisteredScope(roots);
}

function runSibling(hook, script, args) {
  const program = path.join(hook.scope, 'bin', script);
  if (isFile(program)) spawnSync(process.execPath, [program, ...args], { stdio: 'inherit', windowsHide: true });
}

function reportStatus(hook, status, title, body) {
  runSibling(hook, 'sp-notify.cjs', [status, title, body]);
}

// What a session may clean up. Each kind says which files it looks at and when
// one belongs to this agent's session. Running a sweep twice changes nothing.
const SWEEPS = {
  requests: {
    pattern: REQUEST_FILE,
    owned(record, hook, session) {
      const payload = typeof record.body === 'string' ? parseJson(record.body) : null;
      return record.agent === hook.agent && !!payload && payload.nativeSessionId === session;
    },
    companions: (match) => [match[1] + '.answer.json'],
  },
  grants: {
    pattern: GRANT_FILE,
    owned: (record, hook, session, match) => record.agent === hook.agent && record.nativeSessionId === session && record.body === match[1],
    companions: () => [],
  },
};

function sweepSession(hook, kinds) {
  const session = hook.event.session_id;
  if (typeof session !== 'string' || !session) return;
  let names = [];
  try {
    names = fs.readdirSync(hook.choices);
  } catch {
    return;
  }
  for (const kind of kinds.map((word) => SWEEPS[word])) {
    for (const [name, match] of names.map((item) => [item, kind.pattern.exec(item)]).filter((pair) => pair[1])) {
      const record = readJson(path.join(hook.choices, name));
      if (!record || !kind.owned(record, hook, session, match)) continue;
      for (const file of [name, ...kind.companions(match)]) removeFile(path.join(hook.choices, file));
    }
  }
}

// Interrupt handling for the wait. JavaScript signal handlers only run on the
// event loop, so the wait sleeps on a timer rather than blocking.
const waiting = { stopped: false, wake: null };

function watchForStop() {
  const stop = () => {
    waiting.stopped = true;
    if (waiting.wake) waiting.wake();
  };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.on(signal, stop);
}

function nap(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    waiting.wake = () => {
      clearTimeout(timer);
      resolve();
    };
  });
}

// The facts a choice needs. Without all of them nothing is asked here and
// Claude's own terminal prompt stays in charge.
function choicePass(hook) {
  const token = process.env.SWARM_AGENT_TOKEN || '';
  const nonce = process.env.SPALE_RESOURCE_NONCE || '';
  const session = hook.event.session_id;
  const sessionFits = typeof session === 'string' && session.length > 0 && session.length <= MAX.session;
  return token && NONCE.test(nonce) && hook.agent.length <= MAX.agent && sessionFits ? { token, nonce, session } : null;
}

function postRequest(hook, pass, ask) {
  const now = Date.now();
  const id = 'choice-' + now + '-' + crypto.randomBytes(8).toString('hex');
  const expiresAt = now + CHOICE_WAIT_MS;
  const { kind, questions, tool, detail } = ask;
  const body = JSON.stringify({ kind, nativeSessionId: pass.session, nonce: pass.nonce, timestamp: now, expiresAt, questions, tool, detail });
  const sig = seal(pass.token, id, hook.agent, OPERATOR, 'choice_request', body);
  const envelope = JSON.stringify({ id, agent: hook.agent, body, sig }) + '\n';
  if (detail.length > MAX.detail || body.length > MAX.body || Buffer.byteLength(envelope) > MAX.fileBytes) return null;
  fs.mkdirSync(hook.choices, { recursive: true });
  const requestFile = path.join(hook.choices, id + '.json');
  writeWhole(requestFile, envelope);
  return { id, requestFile, answerFile: path.join(hook.choices, id + '.answer.json'), expiresAt };
}

function openAnswer(hook, pass, posted, answer) {
  if (!answer || answer.id !== posted.id || typeof answer.body !== 'string') return null;
  const expected = seal(pass.token, posted.id, OPERATOR, hook.agent, 'choice_answer', answer.body);
  return sameSeal(expected, answer.sig) ? parseJson(answer.body) : null;
}

// Null means no decision: expired, withdrawn, interrupted, or an answer that
// does not check out. Unparseable text gets a few rounds, since the file may
// still be mid-write, and then counts as no answer.
async function awaitDecision(hook, pass, posted) {
  for (let misreads = 0; !waiting.stopped && misreads < ANSWER_READ_ROUNDS;) {
    if (fs.existsSync(posted.answerFile)) {
      const answer = readJson(posted.answerFile);
      if (answer) return openAnswer(hook, pass, posted, answer);
      misreads += 1;
    } else if (!fs.existsSync(posted.requestFile)) {
      return null;
    }
    if (Date.now() >= posted.expiresAt) {
      say('no answer from SpaleStudio in time; leaving this to Claude');
      return null;
    }
    await nap(WAIT_ROUND_MS);
  }
  return null;
}

async function askOperator(hook, pass, ask, title) {
  watchForStop();
  const posted = postRequest(hook, pass, ask);
  if (!posted) {
    say('the request is over a SpaleStudio limit; leaving this to Claude');
    return null;
  }
  try {
    reportStatus(hook, 'needs-input', title, ask.tool);
    return await awaitDecision(hook, pass, posted);
  } finally {
    removeFile(posted.requestFile);
    removeFile(posted.answerFile);
  }
}

// One JSON object, and the process only ends after it has left: a pipe on
// Windows is asynchronous, so the write has to finish before exit.
function reply(value) {
  return new Promise((resolve) => {
    process.stdout.write(JSON.stringify(value) + '\n', () => resolve());
  });
}

function permissionReply(behavior, message) {
  const decision = message ? { behavior, message } : { behavior };
  return { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision } };
}

const grantPath = (hook, key) => path.join(hook.choices, 'grant-' + key + '.json');
const grantSeal = (hook, pass, key) => seal(pass.token, key, OPERATOR, hook.agent, 'choice_grant', key);
const grantText = (hook, pass, key, sig) => JSON.stringify({ agent: hook.agent, nativeSessionId: pass.session, body: key, sig }) + '\n';

function saveGrant(hook, pass, key, sig) {
  try {
    writeWhole(grantPath(hook, key), grantText(hook, pass, key, sig));
  } catch (problem) {
    say('could not save the grant: ' + problem.message);
  }
}

const PERMISSION = {
  title: 'Permission requested',
  describe(hook, pass) {
    const { tool_name: tool, tool_input: toolInput } = hook.event;
    if (typeof tool !== 'string' || !tool || tool.length > MAX.tool) return null;
    const scope = JSON.stringify([hook.agent, pass.session, pass.nonce, tool, toolInput]);
    const detail = JSON.stringify(toolInput === undefined ? null : toolInput, null, 2);
    return { kind: 'permission', questions: [], tool, detail, key: crypto.createHash('sha256').update(scope).digest('hex') };
  },
  // A signed grant covers exactly this call. One from before owners were
  // recorded gets its owner filled in, keeping its signature, so the end of the
  // session can find it.
  settled(hook, pass, ask) {
    const grant = readJson(grantPath(hook, ask.key));
    if (!grant || grant.body !== ask.key || !sameSeal(grantSeal(hook, pass, ask.key), grant.sig)) return null;
    if (grant.agent !== hook.agent || grant.nativeSessionId !== pass.session) saveGrant(hook, pass, ask.key, grant.sig);
    return permissionReply('allow');
  },
  respond(decision, ask, hook, pass) {
    if (decision.action === 'allow-session') saveGrant(hook, pass, ask.key, grantSeal(hook, pass, ask.key));
    if (decision.action === 'allow' || decision.action === 'allow-session') return permissionReply('allow');
    return decision.action === 'deny' ? permissionReply('deny', 'The Operator declined this in SpaleStudio.') : null;
  },
};

function shapeOption(option) {
  const label = option ? option.label : undefined;
  const description = option && typeof option.description === 'string' ? option.description : '';
  const fits = typeof label === 'string' && label.length > 0 && label.length <= MAX.label && description.length <= MAX.description;
  return fits ? { label, description } : null;
}

function shapeQuestion(item) {
  if (!item || typeof item.question !== 'string' || !item.question || item.question.length > MAX.question) return null;
  const header = typeof item.header === 'string' ? item.header : '';
  const offered = Array.isArray(item.options) ? item.options : [];
  if (header.length > MAX.header || offered.length < 1 || offered.length > MAX.options) return null;
  const options = offered.map(shapeOption);
  return options.every(Boolean) ? { question: item.question, header, multiSelect: item.multiSelect === true, options } : null;
}

// The rule choice-requests.ts applies before it signs an answer.
function answerFits(question, answer) {
  if (!answer || typeof answer.other !== 'string' || answer.other.length > MAX.freeText) return false;
  const picks = answer.selected;
  if (!Array.isArray(picks) || new Set(picks).size !== picks.length) return false;
  if (!picks.every((pick) => Number.isInteger(pick) && pick >= 0 && pick < question.options.length)) return false;
  const chosen = picks.length + (answer.other.trim() ? 1 : 0);
  return question.multiSelect ? chosen > 0 : chosen === 1;
}

function answerLine(question, answer) {
  const typed = answer.other.trim() ? [answer.other.trim()] : [];
  const labels = answer.selected.map((pick) => question.options[pick].label);
  return question.question + ': ' + [...labels, ...typed].join(', ');
}

const QUESTION = {
  title: 'Question from agent',
  describe(hook) {
    const input = hook.event.tool_input;
    const asked = input && Array.isArray(input.questions) ? input.questions : [];
    if (asked.length < 1 || asked.length > MAX.questions) return null;
    const questions = asked.map(shapeQuestion);
    return questions.every(Boolean) ? { kind: 'question', questions, tool: 'AskUserQuestion', detail: '' } : null;
  },
  settled: () => null,
  respond(decision, ask) {
    const answers = Array.isArray(decision.answers) ? decision.answers : [];
    const { questions } = ask;
    if (decision.action !== 'answer' || answers.length !== questions.length) return null;
    if (!questions.every((question, at) => answerFits(question, answers[at]))) return null;
    const lines = questions.map((question, at) => answerLine(question, answers[at]));
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: 'The Operator answered in SpaleStudio. Continue with these answers:\n' + lines.join('\n'),
      },
    };
  },
};

async function runChoice(hook, flow) {
  const pass = choicePass(hook);
  const ask = pass ? flow.describe(hook, pass) : null;
  if (!ask) return;
  const ready = flow.settled(hook, pass, ask);
  const decision = ready ? null : await askOperator(hook, pass, ask, flow.title);
  const outcome = ready || (decision ? flow.respond(decision, ask, hook, pass) : null);
  if (outcome) await reply(outcome);
}

const statusOr = (status, title) => (given) => [given.status || status, given.title || title, given.body || ''];

// Steps run in this order: sweep, program, report, choice.
const EVENT_RULES = new Map([
  ['session-start', { report: () => ['running', 'Session started', ''] }],
  ['session-end', { sweep: ['requests', 'grants'] }],
  ['user-prompt-submit', { program: ['sp-mail.cjs', 'check', '--inject'] }],
  ['stop', { sweep: ['requests'], report: statusOr('idle', 'Finished working') }],
  ['notification', {
    report: (given, event) => (event.notification_type === 'idle_prompt' ? ['idle', 'At its prompt', ''] : statusOr('needs-input', 'Needs input')(given)),
  }],
  ['pre-tool-use', { choice: (event) => (event.tool_name === 'AskUserQuestion' ? QUESTION : null) }],
  ['permission-request', { choice: () => PERMISSION }],
]);

async function perform(rule, hook, given) {
  if (rule.sweep) sweepSession(hook, rule.sweep);
  if (rule.program) runSibling(hook, rule.program[0], rule.program.slice(1));
  if (rule.report) reportStatus(hook, ...rule.report(given, hook.event));
  const flow = rule.choice ? rule.choice(hook.event) : null;
  if (flow) await runChoice(hook, flow);
}

async function main() {
  const [eventName, status, title, body] = process.argv.slice(2);
  const event = readEvent();
  const agent = process.env.SWARM_AGENT_NAME || '';
  const scope = agent.trim() ? findScope(event) : null;
  const rule = EVENT_RULES.get(String(eventName || '').toLowerCase());
  if (scope && rule) await perform(rule, { event, agent, scope, choices: path.join(scope, 'choices') }, { status, title, body });
}

main()
  .catch((problem) => say(problem && problem.message))
  .finally(() => {
    process.exitCode = 0;
  });
`;
}

export function rawMailScript(): string {
  return String.raw`#!/usr/bin/env node
'use strict';

// Outgoing mail takes one road: a kind in OUTGOING turns the flags into a draft,
// the draft is signed and posted, and the kind says what to print. Reading takes
// one road too: open the letters, arrange them for this kind of read, hand the
// bytes over, and only then settle what happens to each letter.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const inScope = (...parts) => path.join(__dirname, '..', ...parts);
const WHERE = {
  roster: inScope('agents.json'),
  feed: (file) => inScope('transcript', file),
  box: (label, ...rest) => inScope('inbox', label, ...rest),
  flag: (label) => inScope('nudges', label + '.txt'),
};

const OPERATOR = '@operator';
const EVERYONE = '@all';
const MAIL_TYPES = ['message', 'status', 'escalation', 'worker_done', 'swarm_complete', 'resource_yield'];
const BODY_SOURCES = ['body', 'body-file', 'body-stdin'];
const ESCALATION_FIELDS = [
  ['reason', 'Reason'],
  ['blocking-path', 'Blocking path'],
  ['decision', 'Decision requested'],
];

const INJECT_BUDGET = 16 * 1024;
const FULL_MESSAGE_CEILING = 12 * 1024;
const SUMMARY_LINE_CHARS = 120;
const UNREADABLE_GRACE_MS = 5000;
const CLAIM_LEASE_MS = 120000;
const YIELD_NONCE = /^[a-zA-Z0-9_-]{16,128}$/;
const YIELD_MAX_CHARS = 16000;

const CLAIMED_FILE = /^(.+\.json)\.claim-(\d+)-(\d+)$/;
const HEADLINE_ONLY = /^(?:\*\*.+\*\*|#{1,6} .+)$/;
const BUSY_CODES = ['EPERM', 'EACCES', 'EBUSY'];

const SEND_USAGE = [
  'Usage: sp-mail send --to <label|@all|@operator> --body <text> [--type <type>]',
  '       Use --body-file <path>, --body-file - or --body-stdin for text with several lines,',
  '       and --body=<text> for text that starts with --.',
  '       Types: ' + MAIL_TYPES.join(', '),
].join('\n');

process.stdout.on('error', () => {});
process.stderr.on('error', () => {});

${LABEL_RULE}
${SEAL_RULE}
${VERIFICATION_ENGINE}
${STDIN_RULE}
function refuse(message) {
  throw new Error(message);
}

function report(problem) {
  console.error(problem && problem.message ? problem.message : String(problem));
  process.exitCode = 1;
}

// --key value pairs and --key=value. A word starting -- never fills a value, so
// the key before it stays a bare flag and holds true. Other words are ignored.
function readFlags(words) {
  const flags = new Map();
  const record = (key, value) => flags.set(key, (flags.get(key) || []).concat([value]));
  for (let at = 0; at < words.length; at += 1) {
    const word = words[at];
    if (!word.startsWith('--') || word === '--') continue;
    const equals = word.indexOf('=');
    const next = words[at + 1];
    if (equals > 2) {
      record(word.slice(2, equals), word.slice(equals + 1));
    } else if (next === undefined || next.startsWith('--')) {
      record(word.slice(2), true);
    } else {
      record(word.slice(2), next);
      at += 1;
    }
  }
  return flags;
}

function lastFlag(flags, key) {
  return (flags.get(key) || []).slice(-1)[0];
}

// A virus scanner or the app's own read can hold a file for a moment on
// Windows. False means the source is gone, so another process moved it first.
function moveFile(from, to) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      fs.renameSync(from, to);
      return true;
    } catch (problem) {
      if (problem.code === 'ENOENT') return false;
      if (attempt > 8 || !BUSY_CODES.includes(problem.code)) throw problem;
      holdThread(15 * attempt);
    }
  }
}

function discard(target) {
  try {
    fs.unlinkSync(target);
  } catch (problem) {
    if (problem.code !== 'ENOENT') console.error('Could not remove ' + target + ': ' + problem.message);
  }
}

// The file appears whole or not at all, and is flushed before it appears, so a
// crash leaves at worst a .saving temp that no listing reads.
function writeWhole(target, text) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = target + '.' + process.pid + '-' + crypto.randomBytes(3).toString('hex') + '.saving';
  const handle = fs.openSync(temp, 'wx');
  try {
    fs.writeFileSync(handle, text);
    try {
      fs.fsyncSync(handle);
    } catch {
      // Some network filesystems refuse fsync. The rename still protects readers.
    }
  } finally {
    fs.closeSync(handle);
  }
  let placed = false;
  try {
    placed = moveFile(temp, target);
  } finally {
    if (!placed) discard(temp);
  }
  if (!placed) refuse('Could not place ' + target);
}

function withoutBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function loadBody(read, where) {
  try {
    return withoutBom(read().toString('utf8'));
  } catch (problem) {
    return refuse('Could not read message body from ' + where + ': ' + problem.message);
  }
}

// Each source knows how to fetch its text. Only one may be given.
const BODY_READERS = {
  body(value) {
    if (typeof value !== 'string') refuse('--body needs a value. For text that starts with --, write --body=<text>.');
    return withoutBom(value);
  },
  'body-stdin': () => loadBody(readStdinBytes, 'standard input'),
  'body-file'(value) {
    if (typeof value !== 'string' || !value) refuse('--body-file needs a path, or - for standard input.');
    return value === '-' ? loadBody(readStdinBytes, 'standard input') : loadBody(() => fs.readFileSync(value), value);
  },
};

function bodyFrom(flags) {
  const given = BODY_SOURCES.flatMap((key) => (flags.get(key) || []).map((value) => [key, value]));
  if (given.length > 1) refuse('Give exactly one of --body, --body-file or --body-stdin.');
  return given.length ? BODY_READERS[given[0][0]](given[0][1]) : null;
}

const isHeadlineOnly = (text) => HEADLINE_ONLY.test(text.trim());
const endLine = (text) => (text.endsWith('\n') ? text : text + '\n');

// The structured fields go into the body so the signature covers them. A body
// that is only a headline, or a partial set of fields, usually means a shell
// cut the message down: it is delivered anyway, with a warning in it.
function completeEscalation(body, flags) {
  const lines = ESCALATION_FIELDS
    .map(([key, title]) => [title, lastFlag(flags, key)])
    .filter(([, value]) => typeof value === 'string' && value.trim())
    .map(([title, value]) => title + ': ' + value);
  const named = ESCALATION_FIELDS.filter(([key]) => flags.has(key)).length;
  const text = lines.length ? endLine(body) + lines.join('\n') : body;
  if (!isHeadlineOnly(text) && (named === 0 || lines.length === ESCALATION_FIELDS.length)) return text;
  const warning = '[Delivery warning: this escalation may be truncated. Send the full text with --body-file.]';
  console.error(warning);
  return endLine(text) + warning;
}

function readRoster() {
  try {
    const entries = JSON.parse(fs.readFileSync(WHERE.roster, 'utf8'));
    return Array.isArray(entries) ? entries : null;
  } catch {
    return null;
  }
}

function rosterLabels(roster) {
  const labels = new Set();
  for (const entry of roster || []) {
    if (!entry || typeof entry.label !== 'string' || !entry.label.trim()) continue;
    const label = usableLabel(entry.label);
    if (label) labels.add(label);
    else console.error('Skipping a roster label that cannot name a folder: ' + JSON.stringify(entry.label));
  }
  return [...labels];
}

// Agents are woken by a case-insensitive match, so the mail has to land in the
// folder spelled the way the roster spells it.
function rosterSpelling(labels, target) {
  if (labels.includes(target)) return target;
  const lowered = target.toLowerCase();
  const match = labels.find((label) => label.toLowerCase() === lowered);
  return match === undefined ? target : match;
}

function senderLabel() {
  return (process.env.SWARM_AGENT_NAME || '').trim().slice(0, 160).trim() || 'unknown';
}

function draftSend(flags) {
  const recipient = lastFlag(flags, 'to');
  const written = bodyFrom(flags);
  if (typeof recipient !== 'string' || !recipient.trim() || written === null || !written.trim()) refuse(SEND_USAGE);
  const type = flags.has('type') ? lastFlag(flags, 'type') : 'message';
  if (!MAIL_TYPES.includes(type)) refuse('Unknown message type: ' + type + '\nTypes: ' + MAIL_TYPES.join(', '));
  const target = usableLabel(recipient);
  if (!target) refuse('Refusing this recipient: it cannot name a mailbox folder: ' + JSON.stringify(recipient));
  const from = senderLabel();
  const roster = readRoster();
  const labels = rosterLabels(roster);
  const reserved = target === EVERYONE || target === OPERATOR;
  const to = reserved ? target : rosterSpelling(labels, target);
  if (to === EVERYONE && !roster) console.error('No usable agents.json: this mail reached the transcript and no inbox.');
  const targets = to === EVERYONE ? labels.filter((label) => label !== from) : [to];
  const body = type === 'escalation' ? completeEscalation(written, flags) : written;
  const explicitFinal = flags.has('finalized') ? String(lastFlag(flags, 'finalized') || '').trim() : '';
  if (type === 'swarm_complete' && (process.env.SPALE_REQUIRE_EVIDENCE === '1' || explicitFinal)) {
    const ids = explicitFinal ? [explicitFinal] : extractTags(FINALIZED_TAG_RE, body);
    if (ids.length !== 1) refuse('swarm_complete requires exactly one FINALIZED id (via --finalized <id> or FINALIZED: <id> in body).');
    try {
      validateFinalizedId(ids[0], process.cwd(), process.env.SPALE_REQUIRE_CI === '1');
    } catch (problem) {
      refuse('Verification gate blocked swarm_complete: ' + problem.message);
    }
  }
  return { from, to, type, body, targets };
}

function draftYield(flags) {
  const nonce = process.env.SPALE_RESOURCE_NONCE || '';
  if (!YIELD_NONCE.test(nonce)) refuse('sp-mail yield needs the SPALE_RESOURCE_NONCE this terminal was started with.');
  const checkpoint = bodyFrom(flags);
  if (checkpoint === null || !checkpoint.trim()) refuse('sp-mail yield needs a checkpoint: what is done and what comes next.');
  if (checkpoint.length > YIELD_MAX_CHARS) refuse('The checkpoint is over ' + YIELD_MAX_CHARS + ' characters.');
  const body = JSON.stringify({ nonce, checkpoint, at: Date.now() });
  return { from: senderLabel(), to: OPERATOR, type: 'resource_yield', body, targets: [OPERATOR] };
}

const OUTGOING = {
  send: { draft: draftSend, receipt: ({ to }) => ['Sent to ' + to] },
  yield: { draft: draftYield, receipt: () => ['Sent to ' + OPERATOR, 'Checkpoint sent. End your turn now.'] },
};

// Keys stay in this order; sig appears only when a token exists.
function letterFrom({ from, to, type, body }) {
  const now = Date.now();
  const id = String(now).padStart(13, '0') + '-' + crypto.randomBytes(4).toString('hex');
  const letter = { id, from, to, body, type, timestamp: String(Math.floor(now / 1000)) };
  const token = process.env.SWARM_AGENT_TOKEN;
  return token ? { ...letter, sig: seal(token, id, from, to, type, body) } : letter;
}

function leaveNudge(target, from) {
  try {
    fs.mkdirSync(path.dirname(WHERE.flag(target)), { recursive: true });
    fs.writeFileSync(WHERE.flag(target), 'Message from ' + from + '\n');
  } catch (problem) {
    console.error('Could not leave a nudge for ' + target + ': ' + problem.message);
  }
}

// The transcript goes first: a stop that lands mid-send still leaves the
// message in the feed. Then each recipient gets the mail before its nudge, so
// a nudge never promises mail that is not there.
function post(letter, targets) {
  const text = JSON.stringify(letter) + '\n';
  const file = letter.id + '.json';
  writeWhole(WHERE.feed(file), text);
  const missed = targets.filter((target) => {
    try {
      writeWhole(WHERE.box(target, file), text);
      leaveNudge(target, letter.from);
      return false;
    } catch (problem) {
      console.error('Could not deliver to ' + target + ': ' + problem.message);
      return true;
    }
  });
  if (missed.length) refuse('Not delivered to: ' + missed.join(', '));
}

function dispatch(kind, flags) {
  const draft = kind.draft(flags);
  post(letterFrom(draft), draft.targets);
  for (const line of kind.receipt(draft)) console.log(line);
}

// Pid 0 marks a claim by the app, whose process cannot be checked from here, so
// only its lease ends it.
function ownerIsRunning(pid) {
  if (pid === 0) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (problem) {
    return problem.code === 'EPERM';
  }
}

// A consuming read moves each file to a claim name carrying the time and the
// reader's pid. Only one reader can win that rename, and a retraction finds the
// mail gone and backs off.
function claim(folder, file) {
  const held = path.join(folder, file + '.claim-' + Date.now() + '-' + process.pid);
  try {
    return moveFile(path.join(folder, file), held) ? held : null;
  } catch (problem) {
    console.error('Could not claim ' + file + ': ' + problem.message);
    return null;
  }
}

// Puts back mail whose reader died before finishing. A running reader's claim
// is left alone until its lease runs out, which covers a reused pid.
function restoreInterrupted(folder) {
  let names = [];
  try {
    names = fs.readdirSync(folder);
  } catch {
    return;
  }
  for (const [name, file, at, pid] of names.map((item) => CLAIMED_FILE.exec(item)).filter(Boolean)) {
    if (Date.now() - Number(at) < CLAIM_LEASE_MS && ownerIsRunning(Number(pid))) continue;
    try {
      moveFile(path.join(folder, name), path.join(folder, file));
    } catch (problem) {
      console.error('Could not restore ' + file + ': ' + problem.message);
    }
  }
}

// Null means the folder is not there.
function mailFiles(folder) {
  try {
    return fs.readdirSync(folder, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
      .map((entry) => entry.name)
      .sort();
  } catch (problem) {
    if (problem.code === 'ENOENT' || problem.code === 'ENOTDIR') return null;
    throw problem;
  }
}

function plainField(value, fallback) {
  return typeof value === 'string' && value ? value.replace(/\p{Cc}/gu, ' ').slice(0, 160) : fallback;
}

function parseLetter(raw) {
  try {
    const { from, type, body } = JSON.parse(raw.toString('utf8'));
    if (typeof body !== 'string' || !body.trim()) return null;
    return { from: plainField(from, 'unknown'), type: plainField(type, 'message'), body };
  } catch {
    return null;
  }
}

function openLetter(reading, file) {
  const home = path.join(reading.folder, file);
  const held = reading.consuming ? claim(reading.folder, file) : home;
  if (!held) return null;
  try {
    const raw = fs.readFileSync(held);
    return { file, home, held, raw, ageMs: Date.now() - fs.statSync(held).mtimeMs, message: parseLetter(raw) };
  } catch (problem) {
    if (problem.code === 'ENOENT') return null;
    if (reading.consuming) moveFile(held, home);
    throw problem;
  }
}

function blockFor(letter) {
  if (!letter.message) {
    const warning = '[Delivery warning: this message file may be truncated or damaged: ' + letter.home + '. Its raw bytes follow.]\n';
    return Buffer.concat([Buffer.from(warning), letter.raw, Buffer.from('\n\n')]);
  }
  const { from, type, body } = letter.message;
  const headline = type === 'escalation' && isHeadlineOnly(body);
  const warning = headline ? '[Delivery warning: this escalation may be truncated to its headline. Ask the sender to resend it with --body-file.]\n' : '';
  return Buffer.from('From: ' + from + ' | Type: ' + type + '\n' + body + '\n' + warning + '\n');
}

function summaryFor(letter) {
  if (!letter.message) return '- unreadable | ' + letter.file;
  const { from, type, body } = letter.message;
  const first = body.split('\n').map((line) => line.trim()).find(Boolean) || '';
  return '- ' + from + ' | ' + type + ' | ' + first.slice(0, SUMMARY_LINE_CHARS) + ' | ' + letter.file;
}

const isYoungDamage = (letter) => !letter.message && letter.ageMs < UNREADABLE_GRACE_MS;

// A readable letter goes once printed. A damaged one is kept as evidence under
// a name no listing reads, unless it is young enough to still be mid-write.
function finishLetter(letter) {
  if (letter.message) discard(letter.held);
  else moveFile(letter.held, isYoungDamage(letter) ? letter.home : letter.home + '.unreadable');
}

function setAside(letter, reading) {
  if (isYoungDamage(letter)) {
    moveFile(letter.held, letter.home);
    return;
  }
  try {
    fs.mkdirSync(reading.spill, { recursive: true });
    moveFile(letter.held, path.join(reading.spill, letter.file));
  } catch (problem) {
    console.error('Could not set aside ' + letter.file + ': ' + problem.message);
    moveFile(letter.held, letter.home);
  }
}

function setAsideNotice(total, unlisted) {
  const noun = total === 1 ? 'message' : 'messages';
  const count = unlisted > 0 ? ' (' + unlisted + ' not listed here)' : '';
  return '[' + total + ' older ' + noun + ' set aside to stay under the injection budget' + count
    + '; read them in full with sp-mail check --overflow --consume]\n';
}

// How many of the newest blocks go in whole. All of them when they fit the
// budget. Otherwise the walk runs newest first under the lower ceiling, and the
// first that does not fit ends it, so nothing older is slipped in around it.
function wholeFromEnd(blocks, frame) {
  const total = blocks.reduce((sum, block) => sum + block.length, frame);
  if (total <= INJECT_BUDGET) return blocks.length;
  let used = frame;
  let count = 0;
  while (count < blocks.length && used + blocks[blocks.length - 1 - count].length <= FULL_MESSAGE_CEILING) {
    used += blocks[blocks.length - 1 - count].length;
    count += 1;
  }
  return count;
}

function injected(letters) {
  const opening = Buffer.from('\n--- SpaleSwarm Inbox ---\n');
  const closing = Buffer.from('--- End Inbox ---\n');
  const blocks = letters.map(blockFor);
  const whole = wholeFromEnd(blocks, opening.length + closing.length);
  const split = letters.length - whole;
  const aside = letters.slice(0, split);
  const shown = blocks.slice(split);
  const header = [];
  if (aside.length) {
    const spent = shown.reduce((sum, block) => sum + block.length, opening.length + closing.length);
    let room = INJECT_BUDGET - spent - Buffer.byteLength(setAsideNotice(aside.length, aside.length));
    const lines = [];
    for (const line of aside.map((letter) => Buffer.from(summaryFor(letter) + '\n'))) {
      if (line.length > room) break;
      room -= line.length;
      lines.push(line);
    }
    header.push(Buffer.from(setAsideNotice(aside.length, aside.length - lines.length)), ...lines);
  }
  return {
    bytes: Buffer.concat([opening, ...header, ...shown, closing]),
    after: [...aside.map((letter) => [letter, setAside]), ...letters.slice(split).map((letter) => [letter, finishLetter])],
  };
}

function emptyNotice(reading, found) {
  const missing = 'No inbox found for ' + reading.name + '\n';
  if (!reading.overflow) return found ? 'No messages\n' : missing;
  return found || mailFiles(reading.mailbox) !== null ? 'No overflow messages\n' : missing;
}

// What this read prints, and what becomes of each letter once it is out.
function arrange(reading, letters, found) {
  if (!letters.length && !reading.consuming) return { bytes: Buffer.from(emptyNotice(reading, found)), after: [] };
  if (letters.length && reading.injecting) return injected(letters);
  return { bytes: Buffer.concat(letters.map(blockFor)), after: reading.consuming ? letters.map((letter) => [letter, finishLetter]) : [] };
}

function dropNudge(reading) {
  const left = mailFiles(reading.mailbox);
  if (!left || left.length === 0) discard(WHERE.flag(reading.name));
}

// The callback runs once the bytes have left this process. Pipes are
// asynchronous on Windows, so claims are only settled from there.
function handOver(bytes, then) {
  if (bytes.length === 0) then(null);
  else process.stdout.write(bytes, (problem) => then(problem || null));
}

function readerName() {
  const given = process.env.SWARM_AGENT_NAME;
  if (!given || !given.trim()) refuse('SWARM_AGENT_NAME not set');
  return usableLabel(given) || refuse('SWARM_AGENT_NAME cannot name a mailbox: ' + JSON.stringify(given));
}

function readMail(flags) {
  const name = readerName();
  const overflow = flags.has('overflow');
  const spill = WHERE.box(name, 'overflow');
  const reading = {
    name, overflow, spill,
    mailbox: WHERE.box(name),
    folder: overflow ? spill : WHERE.box(name),
    consuming: flags.has('inject') || flags.has('consume'),
    injecting: flags.has('inject') && !overflow,
  };
  restoreInterrupted(reading.folder);
  const files = mailFiles(reading.folder);
  const letters = (files || []).map((file) => openLetter(reading, file)).filter(Boolean);
  const { bytes, after } = arrange(reading, letters, files !== null);
  handOver(bytes, (problem) => {
    try {
      if (problem) {
        if (reading.consuming) for (const letter of letters) moveFile(letter.held, letter.home);
        report(problem);
        return;
      }
      for (const [letter, settle] of after) settle(letter, reading);
      if (reading.consuming && !overflow) dropNudge(reading);
    } catch (failure) {
      report(failure);
    }
  });
}

function printRoster() {
  let roster;
  try {
    roster = fs.readFileSync(WHERE.roster);
  } catch {
    refuse('No agents registered');
  }
  process.stdout.write(roster);
}

const VERBS = new Map([
  ['send', (flags) => dispatch(OUTGOING.send, flags)],
  ['yield', (flags) => dispatch(OUTGOING.yield, flags)],
  ['check', readMail],
  ['agents', printRoster],
]);

try {
  const [verb, ...rest] = process.argv.slice(2);
  const run = VERBS.get(verb) || refuse('Unknown command: ' + (verb === undefined ? '(none)' : verb) + '\nUsage: sp-mail <send|check|agents|yield>');
  run(readFlags(rest));
} catch (problem) {
  report(problem);
}
`;
}

export function rawSwarmScript(): string {
  return String.raw`#!/usr/bin/env node
'use strict';

// Every command is a row in COMMANDS: the options it takes, the subject it acts
// on, and the steps it wants carried out. One pipeline runs them all, and it
// only touches the disk once a row has produced its whole list of steps, so a
// refused command leaves the log as it was.

const path = require('path');
const crypto = require('crypto');

const PLAN_DIR = path.join(__dirname, '..', 'plan');
const EVENTS_DIR = path.join(PLAN_DIR, 'events');
const RESERVED_DIR = path.join(PLAN_DIR, 'reserved');
const ACTOR = (process.env.SWARM_AGENT_NAME || '').trim().slice(0, 160).trim() || 'unknown';

const GOAL_STATES = ['active', 'completed', 'blocked', 'cancelled'];
const TASK_STATES = ['open', 'assigned', 'planning', 'building', 'review', 'done', 'blocked', 'cancelled'];
const REVIEW_STATES = ['queued', 'active', 'returned', 'approved', 'unavailable'];
const ROLE_NAMES = ['coordinator', 'builder', 'scout', 'reviewer', 'verifier', 'custom'];
const VERSIONED_FIELDS = ['goalId', 'title', 'description', 'status', 'ownerAgentLabel', 'ownedFiles', 'acceptanceCriteria', 'dependsOn', 'blockedReason', 'completedAt', 'review'];

const LIMIT = {
  newId: 200, storedId: 240, label: 160, title: 240, description: 2000, note: 1000, reason: 1000,
  entries: 200, file: 1000, criterion: 4000, dependency: 200, notesKept: 20, roleValue: 512,
};
const LATEST_TIME = 8.64e15;
const ROLE_TIMEOUT_MS = 15000;
const RESERVATION_LEASE_MS = 30000;

const USAGE = [
  'Usage: sp-swarm goal create --title <text> [--id <id>] [--description <text>] [--status <status>]',
  '       sp-swarm goal update --id <id|primary> [--title <text>] [--description <text>] [--status <status>]',
  '       sp-swarm task create --title <text> [--id <id>] [--goal <id>] [--owner <label>] [--status <status>]',
  '                [--description <text>] [--files a,b] [--acceptance "one;two"] [--depends a,b]',
  '       sp-swarm task update --id <id> [--status <status>] [--note <text>] [--title <text>] [--owner <label>]',
  '                [--description <text>] [--files a,b] [--acceptance "one;two"] [--depends a,b] [--blockedReason <text>]',
  '       sp-swarm task list [--id <id>] [--goal <id>] [--owner <label>] [--json]',
  '       sp-swarm task review --id <id> [--reviewer <label>] [--state <state>|unassigned]',
  '       sp-swarm state',
  '       sp-swarm role request --target <agent> --role <role>',
  '       sp-swarm role status --id <request>',
  '       sp-swarm merge --agent <builder>',
  '       sp-swarm verify run --kind <test|typecheck|lint|build|check> [--cwd <dir>] -- <command...>',
  '       sp-swarm verify finalize --evidence <id> [--cwd <dir>] [--require-ci]',
].join('\n');

${VERIFICATION_ENGINE}

function fail(message) {
  throw new Error(message);
}

// The role path must never reach the filesystem, so fs loads on first use.
function disk() {
  return require('fs');
}

function mintId(prefix) {
  return [prefix, Date.now().toString(36), crypto.randomUUID().slice(0, 8)].join('-');
}

function isRecord(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

// Readers for what comes off the command line. Each takes one option's text
// and its flag, and returns the value to store or refuses it. Text is trimmed
// and cut the way the app's reader cuts, then trimmed again, because the reader
// would drop a space left at the cut and both sides must hold the same text.
const said = (limit) => (value) => value.trim().slice(0, limit).trim() || undefined;
const flagOnly = () => true;

const oneOf = (allowed) => (value) => {
  const word = value.trim();
  if (word && !allowed.includes(word)) fail('Invalid status: ' + word + '. Use one of: ' + allowed.join(', '));
  return word || undefined;
};

const oneOfOr = (allowed, fallback) => (value) => (allowed.includes(value.trim()) ? value.trim() : fallback);

// A list is stored whole or refused. Nothing is clipped silently.
const listOf = (separator, entryLimit) => (value, flag) => {
  const entries = [];
  for (const entry of value.split(separator).map((piece) => piece.trim()).filter(Boolean)) {
    if (entries.includes(entry)) console.error('Dropped a duplicate --' + flag + ' entry: ' + entry);
    else entries.push(entry);
  }
  if (entries.length > LIMIT.entries) fail('Too many entries: ' + entries.length + ' given, at most ' + LIMIT.entries);
  const long = entries.find((entry) => entry.length > entryLimit);
  if (long) fail('Entry too long: ' + long.length + ' characters in --' + flag + ', at most ' + entryLimit);
  return entries;
};

// --key value pairs and --key=value. A word starting -- never fills a value, so
// the key before it stays bare and holds the string true. Other words are ignored.
function readOptions(words) {
  const options = new Map();
  for (let at = 0; at < words.length; at += 1) {
    const word = words[at];
    if (!word.startsWith('--') || word === '--') continue;
    const equals = word.indexOf('=');
    const next = words[at + 1];
    if (equals > 2) {
      options.set(word.slice(2, equals), { value: word.slice(equals + 1), bare: false });
    } else if (next === undefined || next.startsWith('--')) {
      options.set(word.slice(2), { value: 'true', bare: true });
    } else {
      options.set(word.slice(2), { value: next, bare: false });
      at += 1;
    }
  }
  return options;
}

function takeInput(row, options) {
  const input = {};
  for (const [flag, read] of Object.entries(row.options)) {
    const option = options.get(flag);
    if (!option) continue;
    if (option.bare && read !== flagOnly) fail('--' + flag + ' needs a value. For text that starts with --, write --' + flag + '=<text>.');
    input[flag] = read(option.value, flag);
  }
  for (const flag of row.required || []) {
    if (!input[flag]) fail('sp-swarm ' + row.name + ' needs --' + flag + '.');
  }
  return input;
}

// Readers for what comes back off the disk. They accept what the app's parser
// accepts, so a bad field counts as absent rather than failing the whole log.
const textUpTo = (limit) => (value) => (typeof value === 'string' ? value.trim().slice(0, limit) : '') || undefined;
const memberOf = (allowed) => (value) => (allowed.includes(value) ? value : undefined);
const anyText = textUpTo(Infinity);
const storedId = textUpTo(LIMIT.storedId);
const storedLabel = textUpTo(LIMIT.label);

function numberOr(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function timeOr(value, fallback) {
  return value === undefined ? fallback : numberOr(value, fallback);
}

function uniqueTexts(value) {
  return Array.isArray(value) ? [...new Set(value.map(anyText).filter(Boolean))] : undefined;
}

const isTime = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= LATEST_TIME;

// The state decides which time a review must carry.
function stateTime(raw) {
  if (raw.state === 'active') return raw.startedAt;
  return raw.state === 'returned' || raw.state === 'approved' ? raw.completedAt : 0;
}

// Null clears an assignment. Undefined means the value is invalid and neither
// clears nor sets anything.
function storedReview(raw) {
  if (raw === null) return null;
  if (!isRecord(raw)) return undefined;
  const reviewerAgentLabel = storedLabel(raw.reviewerAgentLabel);
  const updatedBy = storedLabel(raw.updatedBy);
  const valid = reviewerAgentLabel && updatedBy && REVIEW_STATES.includes(raw.state)
    && [raw.assignedAt, raw.updatedAt, stateTime(raw)].every(isTime);
  if (!valid) return undefined;
  return {
    reviewerAgentLabel,
    state: raw.state,
    assignedAt: raw.assignedAt,
    startedAt: isTime(raw.startedAt) ? raw.startedAt : undefined,
    completedAt: isTime(raw.completedAt) ? raw.completedAt : undefined,
    updatedAt: raw.updatedAt,
    updatedBy,
  };
}

function compareStamp(a, b) {
  if (a.at !== b.at) return a.at - b.at;
  if (a.id === b.id) return 0;
  return a.id < b.id ? -1 : 1;
}

function readLog() {
  const fs = disk();
  let names;
  try {
    names = fs.readdirSync(EVENTS_DIR);
  } catch {
    return [];
  }
  const entries = [];
  for (const name of names.filter((item) => item.endsWith('.json'))) {
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(path.join(EVENTS_DIR, name), 'utf8'));
    } catch {
      continue;
    }
    const id = isRecord(raw) ? storedId(raw.id) : undefined;
    if (id && typeof raw.type === 'string') entries.push({ raw, id, at: numberOr(raw.timestamp, Date.now()), by: storedLabel(raw.actorLabel) || 'unknown' });
  }
  return entries.sort(compareStamp);
}

function mergeGoal(plan, entry) {
  const raw = entry.raw.goal;
  const id = isRecord(raw) ? storedId(raw.id) : undefined;
  if (!id) return;
  let goal = plan.goals.find((item) => item.id === id);
  if (!goal) {
    goal = {
      id, title: 'Untitled goal', description: undefined, status: 'active',
      createdAt: timeOr(raw.createdAt, entry.at), updatedAt: 0,
      createdBy: storedLabel(raw.createdBy) || entry.by, updatedBy: entry.by,
    };
    plan.goals.push(goal);
  }
  goal.title = textUpTo(LIMIT.title)(raw.title) || goal.title;
  goal.description = textUpTo(LIMIT.description)(raw.description) || goal.description;
  goal.status = memberOf(GOAL_STATES)(raw.status) || goal.status;
  goal.updatedAt = Math.max(goal.updatedAt, timeOr(raw.updatedAt, entry.at));
  goal.updatedBy = storedLabel(raw.updatedBy) || entry.by;
}

function taskChange(raw, at) {
  return {
    goalId: storedId(raw.goalId),
    title: textUpTo(LIMIT.title)(raw.title),
    description: textUpTo(LIMIT.description)(raw.description),
    status: memberOf(TASK_STATES)(raw.status),
    ownerAgentLabel: storedLabel(raw.ownerAgentLabel),
    review: storedReview(raw.review),
    ownedFiles: uniqueTexts(raw.ownedFiles),
    acceptanceCriteria: uniqueTexts(raw.acceptanceCriteria),
    dependsOn: uniqueTexts(raw.dependsOn),
    blockedReason: textUpTo(LIMIT.reason)(raw.blockedReason),
    completedAt: raw.completedAt === undefined ? undefined : numberOr(raw.completedAt, at),
  };
}

function newTask(plan, id, raw, change, entry) {
  const task = {
    id,
    goalId: change.goalId || firstGoalId(plan),
    title: change.title || 'Untitled task',
    description: change.description,
    status: change.ownerAgentLabel ? 'assigned' : 'open',
    ownerAgentLabel: change.ownerAgentLabel,
    ownedFiles: [],
    acceptanceCriteria: [],
    dependsOn: [],
    notes: [],
    blockedReason: undefined,
    createdAt: timeOr(raw.createdAt, entry.at),
    updatedAt: 0,
    completedAt: undefined,
    createdBy: storedLabel(raw.createdBy) || entry.by,
    updatedBy: entry.by,
  };
  plan.tasks.push(task);
  return task;
}

function mergeAuthors(task, raw, first) {
  if (Array.isArray(raw.authorAgentIds)) {
    const known = task.authorAgentIds || [];
    task.authorAgentIds = [...new Set([...known, ...raw.authorAgentIds.filter((id) => typeof id === 'string')])];
  }
  if (typeof raw.authorHistoryComplete === 'boolean') {
    task.authorHistoryComplete = raw.authorHistoryComplete && (first || task.authorHistoryComplete === true);
  }
}

function mergeTask(plan, entry, raw, created) {
  const id = storedId(raw.id);
  if (!id || plan.removed.includes(id)) return;
  const change = taskChange(raw, entry.at);
  const known = plan.tasks.find((item) => item.id === id);
  const task = known || newTask(plan, id, raw, change, entry);
  if (created && change.status === undefined) change.status = change.ownerAgentLabel ? 'assigned' : 'open';
  if (change.status !== undefined) {
    const finishedAt = change.completedAt === undefined ? entry.at : change.completedAt;
    task.completedAt = change.status === 'done' ? finishedAt : undefined;
    change.completedAt = undefined;
    if (change.status !== 'blocked' && change.blockedReason === undefined) task.blockedReason = undefined;
  }
  for (const field of VERSIONED_FIELDS) {
    if (change[field] !== undefined) task[field] = change[field];
  }
  task.updatedAt = Math.max(task.updatedAt, timeOr(raw.updatedAt, entry.at));
  task.updatedBy = storedLabel(raw.updatedBy) || entry.by;
  mergeAuthors(task, raw, !known);
}

// A note can be read before its task's creation event. It stays on a
// provisional task, which the creation fills in later.
function addNote(plan, entry) {
  const taskId = storedId(entry.raw.taskId);
  const raw = entry.raw.note;
  const text = isRecord(raw) ? textUpTo(LIMIT.note)(raw.text) : undefined;
  if (!taskId || !text || plan.removed.includes(taskId)) return;
  if (!plan.tasks.some((item) => item.id === taskId)) mergeTask(plan, entry, { id: taskId }, false);
  const task = plan.tasks.find((item) => item.id === taskId);
  const id = storedId(raw.id) || entry.id;
  if (task.notes.some((note) => note.id === id)) return;
  task.notes.push({ id, agentLabel: storedLabel(raw.agentLabel) || entry.by, text, timestamp: timeOr(raw.timestamp, entry.at) });
  task.notes.sort((a, b) => compareStamp({ at: a.timestamp, id: a.id }, { at: b.timestamp, id: b.id }));
  task.notes = task.notes.slice(-LIMIT.notesKept);
  if (entry.at >= task.updatedAt) task.updatedBy = entry.by;
  task.updatedAt = Math.max(task.updatedAt, entry.at);
}

function dropTask(plan, entry) {
  const id = storedId(entry.raw.taskId);
  if (!id) return;
  plan.tasks = plan.tasks.filter((task) => task.id !== id);
  if (!plan.removed.includes(id)) plan.removed.push(id);
}

function workflowIsWhole(raw) {
  if (raw.schema !== 1 || typeof raw.commitId !== 'string') return false;
  if (!Array.isArray(raw.roles) || !Array.isArray(raw.taskUpdates)) return false;
  return raw.taskUpdates.every((update) => isRecord(update) && typeof update.id === 'string'
    && update.status === 'assigned' && typeof update.ownerAgentLabel === 'string');
}

function applyWorkflow(plan, entry) {
  const { raw } = entry;
  if (!workflowIsWhole(raw)) return;
  for (const update of raw.taskUpdates) {
    if (plan.tasks.some((task) => task.id === update.id)) mergeTask(plan, entry, update, false);
  }
  const fresh = raw.roles.filter((role) => isRecord(role) && typeof role.id === 'string');
  plan.roles = plan.roles.filter((role) => !fresh.some((item) => item.id === role.id)).concat(fresh);
  plan.workflowRevision = raw.commitId;
}

const REDUCERS = new Map([
  ['goal_created', mergeGoal],
  ['goal_updated', mergeGoal],
  ['task_created', (plan, entry) => isRecord(entry.raw.task) && mergeTask(plan, entry, entry.raw.task, true)],
  ['task_updated', (plan, entry) => isRecord(entry.raw.task) && mergeTask(plan, entry, entry.raw.task, false)],
  ['task_note_added', addNote],
  ['task_removed', dropTask],
  ['workflow_committed', applyWorkflow],
]);

function foldLog() {
  const plan = { goals: [], tasks: [], removed: [], roles: [], workflowRevision: undefined };
  for (const entry of readLog()) {
    const reduce = REDUCERS.get(entry.raw.type);
    if (reduce) reduce(plan, entry);
  }
  return plan;
}

function firstGoalId(plan) {
  return plan.goals.length ? plan.goals[0].id : 'goal-primary';
}

function goalNamed(plan, wanted) {
  return wanted === undefined || wanted === 'primary' ? firstGoalId(plan) : wanted;
}

// Puts a whole file at a name that must not already exist. Temp then hard link:
// the link fails rather than replace, and the content is complete the moment
// the name appears. A filesystem without hard links gets an exclusive create.
// False means the name was taken.
function placeOnce(target, text) {
  const fs = disk();
  const temp = target + '.' + process.pid + '.saving';
  fs.writeFileSync(temp, text, { flag: 'wx' });
  try {
    fs.linkSync(temp, target);
    return true;
  } catch (problem) {
    if (problem.code === 'EEXIST') return false;
    try {
      fs.writeFileSync(target, text, { flag: 'wx' });
      return true;
    } catch (second) {
      if (second.code === 'EEXIST') return false;
      throw second;
    }
  } finally {
    fs.unlinkSync(temp);
  }
}

function readIfThere(file) {
  try {
    return disk().readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

// A reservation is "<pid> <ms>". It is dead once its owner is gone or its lease
// has run out. The creation event follows within milliseconds, so a dead
// reservation with no task behind it means the creator crashed in between.
function reservationIsDead(text) {
  const parts = /^(\d+) (\d+)$/.exec(text || '');
  if (!parts) return false;
  if (Date.now() - Number(parts[2]) >= RESERVATION_LEASE_MS) return true;
  try {
    process.kill(Number(parts[1]), 0);
    return false;
  } catch (problem) {
    return problem.code !== 'EPERM';
  }
}

// Two creators can both fold an id as free, so the id is reserved by exclusive
// create before its event is written and exactly one of them goes on. The
// marker's name does not end .json, so no plan reader ever parses it. Taking
// over a dead one goes through a rename, which only one process can win, and
// the content is checked afterwards in case a live marker replaced it meanwhile.
function reserveTaskId(id) {
  const fs = disk();
  const taken = () => fail('Task id already exists: ' + id + '. Use sp-swarm task update to change it.');
  const marker = path.join(RESERVED_DIR, crypto.createHash('sha256').update(id).digest('hex'));
  const mine = process.pid + ' ' + Date.now();
  fs.mkdirSync(RESERVED_DIR, { recursive: true });
  if (placeOnce(marker, mine)) return;
  const held = readIfThere(marker);
  if (!reservationIsDead(held) || foldLog().tasks.some((task) => task.id === id)) taken();
  const aside = marker + '.' + process.pid + '.stale';
  try {
    fs.renameSync(marker, aside);
  } catch {
    taken();
  }
  if (readIfThere(aside) !== held) {
    fs.renameSync(aside, marker);
    taken();
  }
  fs.unlinkSync(aside);
  if (!placeOnce(marker, mine)) taken();
}

function appendEvent(fields, at) {
  const fs = disk();
  const event = { id: mintId('evt'), type: fields.type, timestamp: at, actorLabel: ACTOR, ...fields };
  fs.mkdirSync(EVENTS_DIR, { recursive: true });
  const target = path.join(EVENTS_DIR, event.id + '.json');
  if (!placeOnce(target, JSON.stringify(event, null, 2) + '\n')) fail('An event with this id already exists: ' + event.id);
}

function reviewAfter(task, input, now) {
  const prior = task.review || undefined;
  const label = input.reviewer || (prior ? prior.reviewerAgentLabel : undefined);
  if (!label) fail('No reviewer named, and task ' + task.id + ' has none.');
  if (input.state === 'active' && task.status !== 'review') fail('A review can only start while the task status is review.');
  const sameReviewer = !!prior && prior.reviewerAgentLabel.toLowerCase() === label.toLowerCase();
  const reopened = input.state === 'active' && !!prior && (prior.state === 'approved' || prior.state === 'returned');
  const carried = sameReviewer && input.state !== 'queued' && !reopened ? prior : {};
  const completes = input.state === 'approved' || input.state === 'returned';
  return {
    reviewerAgentLabel: label,
    state: input.state,
    assignedAt: carried.assignedAt === undefined ? now : carried.assignedAt,
    startedAt: input.state === 'active' && carried.startedAt === undefined ? now : carried.startedAt,
    completedAt: completes ? now : undefined,
    updatedAt: now,
    updatedBy: ACTOR,
  };
}

function taskLine(task) {
  const owner = '@' + (task.ownerAgentLabel || 'unassigned');
  const review = task.review ? ' [review ' + task.review.state + ' @' + task.review.reviewerAgentLabel + ']'
    : task.status === 'review' ? ' [awaiting reviewer]' : '';
  return task.id + ' [' + task.status + '] ' + owner + ' ' + task.title + review;
}

const TASK_OPTIONS = {
  title: said(LIMIT.title),
  description: said(LIMIT.description),
  owner: said(LIMIT.label),
  files: listOf(',', LIMIT.file),
  acceptance: listOf(/[\n;]/, LIMIT.criterion),
  depends: listOf(',', LIMIT.dependency),
  status: oneOf(TASK_STATES),
};

const storedTaskFields = ({ title, description, status, owner, files, acceptance, depends }) => ({
  title, description, status, ownerAgentLabel: owner, ownedFiles: files, acceptanceCriteria: acceptance, dependsOn: depends,
});

const COMMANDS = new Map(Object.entries({
  'goal create': {
    blind: true,
    required: ['title'],
    options: { title: said(LIMIT.title), id: said(LIMIT.newId), description: said(LIMIT.description), status: oneOfOr(GOAL_STATES, 'active') },
    steps({ input, now }) {
      const id = input.id || mintId('goal');
      const goal = { id, title: input.title, description: input.description, status: input.status || 'active', createdAt: now, updatedAt: now, createdBy: ACTOR, updatedBy: ACTOR };
      return [{ event: { type: 'goal_created', goal }, say: 'Created goal ' + id + ': ' + input.title }];
    },
  },
  'goal update': {
    subject: 'goal',
    required: ['id'],
    options: { id: said(LIMIT.storedId), title: said(LIMIT.title), description: said(LIMIT.description), status: oneOf(GOAL_STATES) },
    steps({ input, subject, now }) {
      const { title, description, status } = input;
      if (!title && !description && !status) fail('No goal update provided');
      return [{ event: { type: 'goal_updated', goal: { id: subject.id, title, description, status, updatedAt: now, updatedBy: ACTOR } }, say: 'Updated goal ' + subject.id }];
    },
  },
  'task create': {
    required: ['title'],
    options: { ...TASK_OPTIONS, id: said(LIMIT.newId), goal: said(LIMIT.storedId) },
    steps({ input, plan, now }) {
      const chosen = input.id;
      if (chosen && (plan.removed.includes(chosen) || plan.tasks.some((task) => task.id === chosen))) {
        fail('Task id already exists: ' + chosen + '. Use sp-swarm task update to change it.');
      }
      const id = chosen || mintId('task');
      const status = input.status || (input.owner ? 'assigned' : 'open');
      const task = { ...storedTaskFields(input), id, status, goalId: goalNamed(plan, input.goal), createdAt: now, updatedAt: now, createdBy: ACTOR, updatedBy: ACTOR };
      const creation = { event: { type: 'task_created', task }, say: 'Created task ' + id + ': ' + input.title };
      return chosen ? [{ reserve: chosen }, creation] : [creation];
    },
  },
  'task update': {
    subject: 'task',
    required: ['id'],
    options: { ...TASK_OPTIONS, id: said(LIMIT.storedId), note: said(LIMIT.note), blockedReason: said(LIMIT.reason), blocked: said(LIMIT.reason), evidence: said(LIMIT.reason) },
    steps({ input, subject, now }) {
      if (input.status === 'done' && (process.env.SPALE_REQUIRE_EVIDENCE === '1' || input.evidence)) {
        const fromFlag = input.evidence ? input.evidence.split(',').map((s) => s.trim()).filter(Boolean) : [];
        const fromNote = extractTags(EVIDENCE_TAG_RE, input.note);
        const ids = [...new Set([...fromFlag, ...fromNote])];
        if (!ids.length) fail('Marking a task done requires passing verification evidence (--evidence <id> or EVIDENCE: <id> in --note).');
        validateEvidenceIds(ids, process.cwd());
      }
      const noteAsReason = input.status === 'blocked' ? input.note : undefined;
      const change = { ...storedTaskFields(input), blockedReason: input.blockedReason || input.blocked || noteAsReason };
      const steps = [];
      if (input.note) {
        const note = { id: mintId('note'), agentLabel: ACTOR, text: input.note, timestamp: now };
        steps.push({ event: { type: 'task_note_added', taskId: subject.id, note }, say: 'Added note to task ' + subject.id });
      }
      if (Object.values(change).some((value) => value !== undefined)) {
        steps.push({ event: { type: 'task_updated', task: { ...change, id: subject.id, updatedAt: now, updatedBy: ACTOR } }, say: 'Updated task ' + subject.id });
      }
      if (!steps.length) fail('No task update provided');
      return steps;
    },
  },
  'task list': {
    options: { id: said(LIMIT.storedId), goal: said(LIMIT.storedId), owner: said(LIMIT.label), json: flagOnly },
    steps({ input, plan }) {
      const owner = (input.owner || '').toLowerCase();
      const shown = plan.tasks.filter((task) => (!input.id || task.id === input.id)
        && (!input.goal || task.goalId === goalNamed(plan, input.goal))
        && (!owner || (task.ownerAgentLabel || '').toLowerCase() === owner));
      if (input.json) return [{ say: JSON.stringify(shown, null, 2) }];
      return [{ say: shown.length ? shown.map(taskLine).join('\n') : 'No tasks' }];
    },
  },
  'task review': {
    subject: 'task',
    required: ['id'],
    options: { id: said(LIMIT.storedId), reviewer: said(LIMIT.label), state: said(LIMIT.label) },
    steps({ input, subject, now }) {
      const state = input.state || (input.reviewer ? 'queued' : undefined);
      const clearing = state === 'unassigned';
      if (!clearing && !REVIEW_STATES.includes(state)) fail('Give --reviewer, or --state as one of: ' + REVIEW_STATES.join(', ') + ', unassigned');
      if (clearing && input.reviewer) fail('--state unassigned clears the reviewer, so it cannot name one.');
      const review = clearing ? null : reviewAfter(subject, { reviewer: input.reviewer, state }, now);
      const event = { type: 'task_updated', task: { id: subject.id, review, updatedAt: now, updatedBy: ACTOR } };
      return [{ event, say: clearing ? 'Cleared reviewer for task ' + subject.id : 'Review ' + state + ' for task ' + subject.id + ' @' + review.reviewerAgentLabel }];
    },
  },
  state: {
    options: {},
    steps({ plan }) {
      const view = { goals: plan.goals, tasks: plan.tasks };
      if (plan.removed.length) view.removed = plan.removed;
      if (plan.roles.length) view.roles = plan.roles;
      if (plan.workflowRevision !== undefined) view.workflowRevision = plan.workflowRevision;
      return [{ say: JSON.stringify(view, null, 2) }];
    },
  },
  'role request': { busFlags: ['--target', '--role'], busArgs: (pairs) => ['roles', 'request', pairs.get('--target'), pairs.get('--role')] },
  'role status': { busFlags: ['--id'], busArgs: (pairs) => ['roles', 'status', pairs.get('--id')] },
  'merge': { busFlags: ['--agent'], busArgs: (pairs) => ['branches', 'merge', pairs.get('--agent')], usage: 'Usage: sp-swarm merge --agent <builder>' },
  'verify run': { verify: 'run' },
  'verify finalize': { verify: 'finalize' },
}));

function subjectFor(row, input, plan) {
  if (!row.subject) return undefined;
  const wanted = row.subject === 'goal' ? goalNamed(plan, input.id) : input.id;
  const found = plan[row.subject + 's'].find((item) => item.id === wanted);
  return found || fail('Unknown ' + row.subject + ' id: ' + wanted);
}

function carryOut(step, now) {
  if (step.reserve) reserveTaskId(step.reserve);
  if (step.event) appendEvent(step.event, now);
  if (step.say !== undefined) console.log(step.say);
}

function runPlanCommand(row, words) {
  const input = takeInput(row, readOptions(words));
  const plan = row.blind ? undefined : foldLog();
  const subject = subjectFor(row, input, plan);
  const now = Date.now();
  for (const step of row.steps({ input, plan, subject, now })) carryOut(step, now);
}

const roleValueFits = (value) => typeof value === 'string' && value.length > 0 && value.length <= LIMIT.roleValue
  && !value.startsWith('--') && !/\p{Cc}/u.test(value);

// Exact flag and value pairs, each flag once. Anything else is refused.
function strictPairs(words, allowed) {
  const pairs = new Map();
  for (let at = 0; at < words.length; at += 2) {
    const flag = words[at];
    if (!allowed.includes(flag) || pairs.has(flag) || !roleValueFits(words[at + 1])) return null;
    pairs.set(flag, words[at + 1]);
  }
  return pairs.size === allowed.length ? pairs : null;
}

// Role changes travel only through the authenticated bus helper. This path
// reads and writes no swarm file, and there is no way to approve from here.
function runBusCommand(row, words) {
  const pairs = strictPairs(words, row.busFlags);
  if (!pairs || (pairs.has('--role') && !ROLE_NAMES.includes(pairs.get('--role')))) {
    fail(row.usage || 'Usage: sp-swarm role request --target <agent> --role <' + ROLE_NAMES.join('|') + '>\n       sp-swarm role status --id <request>');
  }
  const { SPALE_BUS_HELPER: helper, SPALE_BUS_URL: url, SPALE_BUS_TOKEN: token, SPALE_AGENT_ID: agent } = process.env;
  const absolute = !!helper && (path.win32.isAbsolute(helper) || path.posix.isAbsolute(helper));
  if (!absolute || !url || !token || !agent) fail((row.usage ? 'Merging needs' : 'Role requests need') + ' the SpaleStudio bus, which this terminal does not have.');
  const { spawnSync } = require('child_process');
  const result = spawnSync(process.execPath, [helper, ...row.busArgs(pairs)], { shell: false, windowsHide: true, stdio: 'inherit', timeout: ROLE_TIMEOUT_MS });
  if (result.error || result.signal || typeof result.status !== 'number') fail(row.usage ? 'The bus helper did not answer, so it is not known whether the merge was asked for.' : 'The role helper did not finish, so the outcome is unknown. Check it with sp-swarm role status.');
  process.exitCode = result.status;
}

function runVerifyCommand(action, words) {
  if (action === 'run') {
    const sep = words.indexOf('--');
    const flagWords = sep === -1 ? words : words.slice(0, sep);
    const cmd = sep === -1 ? [] : words.slice(sep + 1);
    let kind = 'check';
    let cwd = process.cwd();
    for (let i = 0; i < flagWords.length; i += 1) {
      if (flagWords[i] === '--kind' && flagWords[i + 1]) { kind = flagWords[++i]; }
      else if (flagWords[i] === '--cwd' && flagWords[i + 1]) { cwd = flagWords[++i]; }
      else fail('Unknown verify run option: ' + flagWords[i]);
    }
    const rec = runVerifiedCheck(kind, cmd, cwd);
    console.log('EVIDENCE: ' + rec.id + ' (exit ' + rec.exitCode + '; tree ' + rec.treeHash.slice(0, 12) + ')');
    process.exitCode = rec.exitCode;
    return;
  }
  const ids = [];
  let cwd = process.cwd();
  let requireCi = false;
  for (let i = 0; i < words.length; i += 1) {
    if (words[i] === '--evidence' && words[i + 1]) { ids.push(words[++i]); }
    else if (words[i] === '--cwd' && words[i + 1]) { cwd = words[++i]; }
    else if (words[i] === '--require-ci') { requireCi = true; }
    else fail('Unknown verify finalize option: ' + words[i]);
  }
  const rec = finalizeEvidence(ids, cwd, requireCi);
  console.log('FINALIZED: ' + rec.id);
  console.log('Commit: ' + rec.head);
  console.log('Tree: ' + rec.treeHash);
}

function main(words) {
  const key = COMMANDS.has(words[0]) ? words[0] : words.slice(0, 2).join(' ');
  const row = COMMANDS.get(key);
  if (!row) fail(USAGE);
  row.name = key;
  const rest = words.slice(key.split(' ').length);
  if (row.verify) runVerifyCommand(row.verify, rest);
  else if (row.busFlags) runBusCommand(row, rest);
  else runPlanCommand(row, rest);
}

try {
  main(process.argv.slice(2));
} catch (problem) {
  console.error(problem.message);
  process.exitCode = 1;
}
`;
}

export function rawNotifyScript(): string {
  return String.raw`#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');

process.stderr.on('error', () => {});

function complain(text) {
  process.stderr.write('[sp-notify] ' + text + '\n');
}

${LABEL_RULE}
// Ways to put the status in place, best first. Temp then rename means the app
// never reads half a record. Windows can refuse that rename while the app has
// the file open, and a plain write still gets the status through.
const WRITERS = [
  (target, text) => {
    const temp = target + '.' + process.pid + '.saving';
    try {
      fs.writeFileSync(temp, text);
      fs.renameSync(temp, target);
    } catch (problem) {
      fs.rmSync(temp, { force: true });
      throw problem;
    }
  },
  (target, text) => fs.writeFileSync(target, text),
];

function publish(target, text) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  let failure = null;
  for (const write of WRITERS) {
    try {
      write(target, text);
      return null;
    } catch (problem) {
      failure = problem;
    }
  }
  return failure;
}

const given = process.env.SWARM_AGENT_NAME || 'unknown';
const agent = usableLabel(given);
const [status, title, body] = process.argv.slice(2);
try {
  const record = { status: status || 'idle', title: title || '', body: body || '', agent, timestamp: Date.now() };
  const failure = agent
    ? publish(path.join(__dirname, '..', 'status', agent + '.json'), JSON.stringify(record) + '\n')
    : new Error('refusing an agent name that cannot name a status file: ' + JSON.stringify(given));
  if (failure) complain(failure.message);
} catch (problem) {
  complain(problem.message);
}
`;
}

export function rawCodexNotifyScript(): string {
  return `#!/usr/bin/env node
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
${codexNotifyReaderCode()}
const payloadArg = process.argv[process.argv.length - 1] || '';
let payload = null;
try { payload = JSON.parse(payloadArg); } catch { payload = null; }
const type = payload && typeof payload.type === 'string' ? payload.type : '';

// The end of a turn is the one thing the swarm needs to hear.
if (type === 'agent-turn-complete') {
  try {
    spawnSync(process.execPath, [path.join(__dirname, 'sp-notify.cjs'), 'idle', 'Turn complete', ''], { stdio: 'ignore', windowsHide: true, timeout: 5000 });
  } catch {}
}

// The person's own notify, read from their config, never this script again.
try {
  const home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  const previous = readNotifyArray(fs.readFileSync(path.join(home, 'config.toml'), 'utf8'));
  if (Array.isArray(previous) && previous.length > 0 && previous[0].length > 0
    && !previous.some((x) => x.includes('\\0') || x.toLowerCase().includes('sp-codex-notify'))) {
    const child = spawn(previous[0], [...previous.slice(1), payloadArg], { stdio: 'ignore', windowsHide: true });
    child.on('error', () => {});
  }
} catch {}
`;
}

function codexNotifyReaderCode(): string {
  return String.raw`
// Read only a root notify array, before the first table. This is a narrow
// reader, not a TOML document parser. Skip other complete root statements
// lexically, so text inside multiline strings/arrays cannot become a key.
// Command arguments support single-line basic/literal strings; unsupported
// values, malformed arrays and duplicate notify entries fail closed.
function readNotifyArray(text) {
  if (typeof text !== 'string') return null;
  function array(value) {
    let i = 0;
    const skip = () => {
      while (i < value.length) {
        if (/[ \t\r\n]/.test(value[i])) { i++; continue; }
        if (value[i] !== '#') break;
        while (i < value.length && value[i] !== '\n') i++;
      }
    };
    const string = () => {
      const quote = value[i++];
      if (quote !== '"' && quote !== "'") return null;
      if (value.slice(i, i + 2) === quote + quote) return null;
      let out = '';
      while (i < value.length) {
        const ch = value[i++];
        if (ch === quote) return out;
        if ((ch.charCodeAt(0) < 32 && ch !== '\t') || ch === '\x7f') return null;
        if (quote === '"' && ch === '\\') {
          const escape = value[i++];
          const simple = { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', '"': '"', '\\': '\\' };
          if (Object.prototype.hasOwnProperty.call(simple, escape)) { out += simple[escape]; continue; }
          const size = escape === 'u' ? 4 : escape === 'U' ? 8 : 0;
          if (!size) return null;
          const hex = value.slice(i, i + size);
          if (hex.length !== size || !/^[0-9a-f]+$/i.test(hex)) return null;
          const code = parseInt(hex, 16);
          if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return null;
          out += String.fromCodePoint(code); i += size;
        } else out += ch;
      }
      return null;
    };
    skip();
    if (value[i++] !== '[') return null;
    const result = [];
    skip();
    while (value[i] !== ']') {
      const item = string();
      if (item === null) return null;
      result.push(item); skip();
      if (value[i] === ']') break;
      if (value[i++] !== ',') return null;
      skip();
    }
    i++; skip();
    return i === value.length ? result : null;
  }
  let i = 0, result = null, found = false;
  while (i < text.length) {
    while (i < text.length && /[ \t\r\n]/.test(text[i])) i++;
    if (text[i] === '#') { while (i < text.length && text[i] !== '\n') i++; continue; }
    if (i === text.length || text[i] === '[') return result;
    const start = i, stack = [];
    let quote = null, triple = false;
    for (; i < text.length; i++) {
      const ch = text[i];
      if (quote) {
        if (!triple && (ch === '\n' || ch === '\r')) return null;
        if (quote === '"' && ch === '\\') { i++; continue; }
        if (ch === quote) {
          if (!triple) quote = null;
          else if (text.slice(i, i + 3) === quote.repeat(3)) {
            // Four/five closing quotes include one/two quote characters.
            let count = 3;
            while (count < 5 && text[i + count] === quote) count++;
            i += count - 1; quote = null;
          }
        }
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch; triple = text.slice(i, i + 3) === ch.repeat(3);
        if (triple) i += 2;
        continue;
      }
      if (ch === '#') { while (i < text.length && text[i] !== '\n') i++; }
      if (i === text.length || (text[i] === '\n' && stack.length === 0)) break;
      if (ch === '[' || ch === '{') stack.push(ch);
      if (ch === ']' || ch === '}') {
        if (stack.pop() !== (ch === ']' ? '[' : '{')) return null;
      }
    }
    if (quote || stack.length) return null;
    const statement = text.slice(start, i);
    const key = /^(?:notify|"notify"|'notify')[ \t]*=[ \t]*/.exec(statement);
    if (key) {
      if (found) return null;
      found = true; result = array(statement.slice(key[0].length));
      if (result === null) return null;
    }
    i++;
  }
  return result;
}
`;
}

export const OPENCODE_PLUGIN_MARKER = 'spale-swarm — written by SpaleSwarm';

export function rawOpencodePluginScript(): string {
  return `// ${OPENCODE_PLUGIN_MARKER} for the OpenCode agents it runs in this folder.
// Inert in any other OpenCode session (it needs SWARM_AGENT_NAME). Safe to delete.
import fs from 'node:fs';
import path from 'node:path';

export const SpaleSwarm = async ({ directory }) => {
  const name = process.env.SWARM_AGENT_NAME || '';
  const scope = process.env.SPALESTUDIO_SWARM_SCOPE_ID || '';
  if (!name || !/^[0-9a-f]{14}$/.test(scope)) return {};
  const root = directory || process.cwd();
  const statusDir = path.join(root, '.spale', 'swarms', scope, 'status');
  // Temp + rename, like sp-notify: SpaleStudio keys these files on mtime.
  const write = (file, value) => {
    try {
      fs.mkdirSync(statusDir, { recursive: true });
      const p = path.join(statusDir, file);
      const text = JSON.stringify(value) + '\\n';
      const tmp = p + '.' + process.pid + '.saving';
      try { fs.writeFileSync(tmp, text); fs.renameSync(tmp, p); }
      catch { try { fs.rmSync(tmp, { force: true }); } catch {} fs.writeFileSync(p, text); }
    } catch {}
  };
  const status = (status, title, body) => write(name + '.json', { status, title, body: body || '', agent: name, timestamp: Date.now() });
  let mine = null;
  return {
    event: async ({ event }) => {
      const t = (event && event.type) || '';
      const p = (event && event.properties) || {};
      const info = p.info || {};
      if (t === 'session.created' || t === 'session.updated') {
        // The first top-level session this process opens is this agent's;
        // anything with a parent is a sub-agent it spawned for itself.
        if (!mine && info.id && !info.parentID) {
          mine = info.id;
          write(name + '.session.json', { cli: 'opencode', id: mine, agent: name, timestamp: Date.now() });
        }
        return;
      }
      const sid = p.sessionID || info.sessionID || info.id || '';
      if (mine && sid && sid !== mine) return;
      if (t === 'message.updated' && info.role === 'user') status('running', 'Working', '');
      else if (t === 'session.idle') status('idle', 'Finished working', '');
      else if (t === 'session.error') status('error', 'Error', String((p.error && p.error.name) || ''));
      else if (t === 'permission.asked') status('needs-input', 'Needs input', String(p.title || p.type || ''));
    },
  };
};
`;
}