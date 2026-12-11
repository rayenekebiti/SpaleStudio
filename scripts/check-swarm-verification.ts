#!/usr/bin/env tsx

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import { mailScript, swarmScript } from '../src/renderer/lib/swarm/scripts';
import {
  extractEvidenceIds,
  extractFinalizedIds,
  isValidEvidenceId,
  validateEvidenceAgainstSnapshot,
  validateFinalAgainstSnapshot,
} from '../src/renderer/lib/swarm/verification';

let passed = 0;
function check(name: string, fn: () => void) {
  fn();
  passed += 1;
  console.log('PASS ' + name);
}

const temps: string[] = [];
function tempDir(tag: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spale-verify-' + tag + '-'));
  temps.push(dir);
  return dir;
}

function git(cwd: string, args: string[]) {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
}

function setupRepoAndScope() {
  const root = tempDir('repo');
  const repo = path.join(root, 'proj');
  const verifyDir = path.join(root, 'external-verify');
  fs.mkdirSync(repo, { recursive: true });
  git(repo, ['init']);
  git(repo, ['config', 'user.email', 'test@example.com']);
  git(repo, ['config', 'user.name', 'Test']);
  fs.writeFileSync(path.join(repo, 'app.js'), 'module.exports = () => 42;\n');
  git(repo, ['add', 'app.js']);
  git(repo, ['commit', '-m', 'init']);

  const scopeDir = path.join(repo, '.spale', 'swarms', 's1');
  const bin = path.join(scopeDir, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'sp-swarm.cjs'), swarmScript());
  fs.writeFileSync(path.join(bin, 'sp-mail.cjs'), mailScript());
  fs.writeFileSync(path.join(scopeDir, 'agents.json'), JSON.stringify([
    { label: 'Coordinator 1', role: 'coordinator', status: 'ready' },
    { label: 'Builder 1', role: 'builder', status: 'ready' },
  ]));
  // Ignore .spale so git status stays clean
  fs.writeFileSync(path.join(repo, '.gitignore'), '.spale/\n');
  git(repo, ['add', '.gitignore']);
  git(repo, ['commit', '-m', 'ignore .spale']);

  const runSwarm = (args: string[], extraEnv: Record<string, string> = {}) =>
    spawnSync(process.execPath, [path.join(bin, 'sp-swarm.cjs'), ...args], {
      cwd: repo,
      encoding: 'utf8',
      windowsHide: true,
      env: { ...process.env, SWARM_AGENT_NAME: 'Builder 1', SPALE_VERIFICATION_DIR: verifyDir, ...extraEnv },
    });

  const runMail = (args: string[], extraEnv: Record<string, string> = {}) =>
    spawnSync(process.execPath, [path.join(bin, 'sp-mail.cjs'), ...args], {
      cwd: repo,
      encoding: 'utf8',
      windowsHide: true,
      env: { ...process.env, SWARM_AGENT_NAME: 'Coordinator 1', SPALE_VERIFICATION_DIR: verifyDir, ...extraEnv },
    });

  return { repo, verifyDir, runSwarm, runMail };
}

try {
  check('pure verification helpers extract and validate ids', () => {
    const id = 'a'.repeat(32);
    assert.equal(isValidEvidenceId(id), true);
    assert.equal(isValidEvidenceId('short'), false);
    assert.deepEqual(extractEvidenceIds(`ok\nEVIDENCE: ${id}\nEVIDENCE: ${id}`), [id]);
    assert.deepEqual(extractFinalizedIds(`FINALIZED: ${id}`), [id]);
    const snap = { root: '/r', head: 'abc', clean: true, treeHash: 'h1' };
    const goodRec = {
      version: 1 as const,
      recordType: 'check' as const,
      id,
      kind: 'test' as const,
      command: ['npm', 'test'],
      createdAt: '2026-01-01T00:00:00Z',
      ...snap,
      exitCode: 0,
      worktreeChanged: false,
    };
    assert.equal(validateEvidenceAgainstSnapshot([goodRec], snap), null);
    assert.match(validateEvidenceAgainstSnapshot([{ ...goodRec, worktreeChanged: true }], snap) ?? '', /modified the worktree/);
    assert.match(validateEvidenceAgainstSnapshot([{ ...goodRec, exitCode: 1 }], snap) ?? '', /non-zero exit code/);
    assert.match(validateEvidenceAgainstSnapshot([goodRec], { ...snap, treeHash: 'h2' }) ?? '', /stale/);

    const fin = {
      version: 1 as const,
      recordType: 'final' as const,
      id: 'b'.repeat(32),
      createdAt: '2026-01-01T00:00:00Z',
      evidence: [id],
      ciRequired: false,
      ci: null,
      ...snap,
    };
    assert.equal(validateFinalAgainstSnapshot(fin, [goodRec], snap, false), null);
    assert.match(validateFinalAgainstSnapshot(fin, [goodRec], snap, true) ?? '', /--require-ci/);
  });

  check('sp-swarm verify run records external exit-0 evidence and gates task done', () => {
    const { repo, verifyDir, runSwarm } = setupRepoAndScope();
    assert.equal(runSwarm(['task', 'create', '--id', 't1', '--title', 'Implement feature']).status, 0);

    // Without evidence, SPALE_REQUIRE_EVIDENCE=1 blocks marking task done
    const blocked = runSwarm(['task', 'update', '--id', 't1', '--status', 'done', '--note', 'tests passed'], {
      SPALE_REQUIRE_EVIDENCE: '1',
    });
    assert.equal(blocked.status, 1);
    assert.match(blocked.stderr, /requires passing verification evidence/);

    // Failing check produces non-zero exit code and cannot unlock task done
    const badCheck = runSwarm(['verify', 'run', '--kind', 'test', '--', process.execPath, '-e', 'process.exit(1)']);
    assert.equal(badCheck.status, 1);
    const badId = extractEvidenceIds(badCheck.stdout)[0];
    assert.ok(badId);
    assert.ok(fs.existsSync(path.join(verifyDir, badId + '.json')));

    const rejectFail = runSwarm(['task', 'update', '--id', 't1', '--status', 'done', '--evidence', badId], {
      SPALE_REQUIRE_EVIDENCE: '1',
    });
    assert.equal(rejectFail.status, 1);
    assert.match(rejectFail.stderr, /non-zero exit code/);

    // Check that mutates the worktree during execution is rejected as worktreeChanged
    const mutating = runSwarm([
      'verify', 'run', '--kind', 'test', '--', process.execPath, '-e',
      "require('fs').writeFileSync('dirty.txt', 'mutated')",
    ]);
    assert.equal(mutating.status, 0);
    const mutId = extractEvidenceIds(mutating.stdout)[0];
    const rejectMut = runSwarm(['task', 'update', '--id', 't1', '--status', 'done', '--evidence', mutId], {
      SPALE_REQUIRE_EVIDENCE: '1',
    });
    assert.equal(rejectMut.status, 1);
    assert.match(rejectMut.stderr, /modified the worktree/);
    fs.unlinkSync(path.join(repo, 'dirty.txt'));

    // Real passing check unlocks task done
    const goodCheck = runSwarm(['verify', 'run', '--kind', 'test', '--', process.execPath, '-e', 'process.exit(0)']);
    assert.equal(goodCheck.status, 0);
    const goodId = extractEvidenceIds(goodCheck.stdout)[0];
    assert.ok(goodId);

    const doneOk = runSwarm(['task', 'update', '--id', 't1', '--status', 'done', '--note', `Verified.\nEVIDENCE: ${goodId}`], {
      SPALE_REQUIRE_EVIDENCE: '1',
    });
    assert.equal(doneOk.status, 0, doneOk.stderr);

    // Editing a tracked file makes the earlier evidence stale
    fs.writeFileSync(path.join(repo, 'app.js'), 'module.exports = () => 99;\n');
    const stale = runSwarm(['task', 'update', '--id', 't1', '--status', 'done', '--evidence', goodId], {
      SPALE_REQUIRE_EVIDENCE: '1',
    });
    assert.equal(stale.status, 1);
    assert.match(stale.stderr, /stale/);
  });

  check('sp-swarm verify finalize gates sp-mail swarm_complete and rejects stale or dirty --require-ci', () => {
    const { repo, runSwarm, runMail } = setupRepoAndScope();

    const goodCheck = runSwarm(['verify', 'run', '--kind', 'test', '--', process.execPath, '-e', 'process.exit(0)']);
    assert.equal(goodCheck.status, 0);
    const evId = extractEvidenceIds(goodCheck.stdout)[0];

    const fin = runSwarm(['verify', 'finalize', '--evidence', evId]);
    assert.equal(fin.status, 0, fin.stderr);
    const finId = extractFinalizedIds(fin.stdout)[0];
    assert.ok(finId);

    // Missing FINALIZED blocked under SPALE_REQUIRE_EVIDENCE=1
    const noFin = runMail(['send', '--to', '@operator', '--type', 'swarm_complete', '--body', 'All done!'], {
      SPALE_REQUIRE_EVIDENCE: '1',
    });
    assert.equal(noFin.status, 1);
    assert.match(noFin.stderr, /requires exactly one FINALIZED id/);

    // Valid FINALIZED passes
    const okMail = runMail(['send', '--to', '@operator', '--type', 'swarm_complete', '--body', `Done.\nFINALIZED: ${finId}`], {
      SPALE_REQUIRE_EVIDENCE: '1',
    });
    assert.equal(okMail.status, 0, okMail.stderr);

    // Untracked file makes FINALIZED stale and blocks --require-ci
    fs.writeFileSync(path.join(repo, 'untracked.txt'), 'hi\n');
    const staleMail = runMail(['send', '--to', '@operator', '--type', 'swarm_complete', '--finalized', finId, '--body', 'Done'], {
      SPALE_REQUIRE_EVIDENCE: '1',
    });
    assert.equal(staleMail.status, 1);
    assert.match(staleMail.stderr, /stale/);

    const dirtyCi = runSwarm(['verify', 'finalize', '--evidence', evId, '--require-ci']);
    assert.equal(dirtyCi.status, 1);
    assert.match(dirtyCi.stderr, /clean worktree/);
  });

  console.log(`${passed} swarm verification checks passed`);
} finally {
  for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
}
