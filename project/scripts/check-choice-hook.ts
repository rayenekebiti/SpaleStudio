import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { claudeHookScript, notifyScript } from '../src/renderer/lib/swarm/scripts';
import { mailToken } from '../src/renderer/lib/swarm/mail-sign';
import { parseChoiceRequest, signedChoiceAnswer, validChoiceAnswer, verifyChoiceRequest, type ChoiceAnswer } from '../src/renderer/lib/swarm/choice-requests';

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function main() {
  const root = await mkdtemp(join(tmpdir(), 'spale-choice-hook-'));
  const scope = '11112222333344';
  const dir = join(root, '.spalecontest', 'swarms', scope);
  const bin = join(dir, 'bin');
  const choices = join(dir, 'choices');
  const secret = 'test-secret';
  const agent = 'Builder 2';
  const token = await mailToken(secret, agent);
  const nonce = 'a'.repeat(32);
  const hook = join(bin, 'sp-claude-hook.cjs');
  const source = claudeHookScript();
  try {
    await mkdir(bin, { recursive: true });
    await writeFile(join(bin, 'sp-mail.cjs'), '');
    await writeFile(join(bin, 'sp-notify.cjs'), notifyScript());
    const run = async (event: string, input: object, answer?: ChoiceAnswer, corrupt = false, quick = false) => {
      await writeFile(hook, quick ? source.replace('const CHOICE_WAIT_MS = 120_000;', 'const CHOICE_WAIT_MS = 200;') : source);
      const child = spawn(process.execPath, [hook, event], { cwd: root, env: { ...process.env,
        SWARM_AGENT_NAME: agent, SWARM_AGENT_TOKEN: token, SPALE_RESOURCE_NONCE: nonce, SPALESTUDIO_SWARM_SCOPE_ID: scope } });
      let output = ''; let errors = '';
      child.stdout.on('data', (data) => { output += data; });
      child.stderr.on('data', (data) => { errors += data; });
      let closed = false;
      const exited = new Promise<void>((resolve, reject) => {
        child.on('error', reject);
        child.on('exit', (code) => { closed = true; code === 0 ? resolve() : reject(new Error(`exit ${code}: ${errors}`)); });
      });
      child.stdin.end(JSON.stringify({ cwd: root, session_id: 'fixture-session', ...input }));
      try {
        if (answer) {
          let responded = false;
          for (let attempt = 0; attempt < 200 && !closed; attempt++) {
            const files = await readdir(choices).catch(() => []);
            const name = files.find((name) => /^choice-\d+-[a-f0-9]{16}\.json$/.test(name));
            if (name) {
              const request = parseChoiceRequest(JSON.parse(await readFile(join(choices, name), 'utf8')));
              assert.ok(request);
              assert.ok(await verifyChoiceRequest(secret, request), 'request signed by the real hook');
              assert.equal(request.nonce, nonce);
              assert.ok(validChoiceAnswer(request, answer));
              assert.equal(parseChoiceRequest({ ...JSON.parse(await readFile(join(choices, name), 'utf8')), id: '../escape' }), null);
              const response = await signedChoiceAnswer(secret, request, answer);
              if (corrupt) response.sig = '0'.repeat(64);
              await writeFile(join(choices, name.replace('.json', '.answer.json')), JSON.stringify(response));
              responded = true; break;
            }
            await pause(10);
          }
          assert.ok(responded, 'hook published a request before waiting for its answer');
        }
        await Promise.race([exited, pause(4000).then(() => { if (!closed) throw new Error('fixture hook did not exit'); })]);
      } finally { if (!closed) { child.kill(); await exited.catch(() => {}); } }
      assert.equal((await readdir(choices).catch(() => [])).filter((n) => n.startsWith('choice-')).length, 0, 'request and answer cleaned up');
      return output ? JSON.parse(output) : null;
    };
    const input = { tool_name: 'AskUserQuestion', tool_input: { questions: [
      { question: 'Which platforms?', header: 'Platforms', options: [{ label: 'Windows', description: 'Desktop' }, { label: 'Linux', description: 'Server' }], multiSelect: true },
      { question: 'What name?', header: 'Name', options: [{ label: 'Default', description: '' }], multiSelect: false },
    ] } };
    const answered = await run('pre-tool-use', input, { action: 'answer', answers: [{ selected: [0, 1], other: '' }, { selected: [], other: 'My project' }] });
    assert.equal(answered.hookSpecificOutput.hookEventName, 'PreToolUse');
    assert.equal(answered.hookSpecificOutput.permissionDecision, 'deny');
    assert.match(answered.hookSpecificOutput.permissionDecisionReason, /Windows, Linux/);
    assert.match(answered.hookSpecificOutput.permissionDecisionReason, /My project/);
    const permission = { tool_name: 'Bash', tool_input: { command: 'npm test' } };
    assert.equal((await run('permission-request', permission, { action: 'allow' })).hookSpecificOutput.decision.behavior, 'allow');
    assert.equal((await run('permission-request', permission, { action: 'deny' })).hookSpecificOutput.decision.behavior, 'deny');
    assert.equal((await run('permission-request', permission, { action: 'allow-session' })).hookSpecificOutput.decision.behavior, 'allow');
    assert.equal((await run('permission-request', permission)).hookSpecificOutput.decision.behavior, 'allow', 'session consent covers the same tool and arguments');
    assert.equal(await run('permission-request', { tool_name: 'Bash', tool_input: { command: 'different command' } }, undefined, false, true), null, 'different arguments are not granted');
    assert.equal(await run('pre-tool-use', input, { action: 'dismiss' }), null, 'dismiss leaves the TUI as fallback');
    assert.equal(await run('pre-tool-use', input, { action: 'answer', answers: [{ selected: [0], other: '' }, { selected: [0], other: '' }] }, true), null, 'forged answers cannot approve or answer');
    assert.equal(await run('pre-tool-use', input, undefined, false, true), null, 'timeout exits successfully without swallowing the TUI question');
    assert.equal(await run('pre-tool-use', { tool_name: 'Read', tool_input: {} }), null, 'unrelated tools are unchanged');
    const ownId = 'choice-1-1111111111111111';
    const otherId = 'choice-1-2222222222222222';
    for (const [id, owner] of [[ownId, agent], [otherId, 'Builder 1']]) {
      await writeFile(join(choices, `${id}.json`), JSON.stringify({ id, agent: owner, body: JSON.stringify({ nativeSessionId: 'fixture-session' }) }));
      await writeFile(join(choices, `${id}.answer.json`), '{}');
    }
    const stopped = spawnSync(process.execPath, [hook, 'stop'], { cwd: root, encoding: 'utf8',
      input: JSON.stringify({ cwd: root, session_id: 'fixture-session' }), env: { ...process.env, SWARM_AGENT_NAME: agent, SPALESTUDIO_SWARM_SCOPE_ID: scope } });
    assert.equal(stopped.status, 0, stopped.stderr);
    const retained = await readdir(choices);
    assert.ok(!retained.includes(`${ownId}.json`) && !retained.includes(`${ownId}.answer.json`), 'Stop retires this session requests');
    assert.ok(retained.includes(`${otherId}.json`) && retained.includes(`${otherId}.answer.json`), 'Stop leaves another agent requests alone');
    console.log('PASS: generated Claude hook, signed request/answer, multi-select/free text, allow/deny/session scope, forgery, cleanup and timeout fallback.');
  } finally { await rm(root, { recursive: true, force: true }); }
}
void main().catch((error) => { console.error(error); process.exitCode = 1; });
