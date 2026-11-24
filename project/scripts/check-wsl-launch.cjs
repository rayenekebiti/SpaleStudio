const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
function moduleAt(file) {
  const exports = {};
  const source = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  vm.runInNewContext(source, { exports, structuredClone, window: { spalestudio: {} } }, { filename: file });
  return exports;
}
const { prepareWslSwarmLaunch, renderWslGeneratedPath, validateWslLaunchPlan, validateWslSwarmChoices } = moduleAt('src/renderer/lib/wsl-launch.ts');
const { shWrapper } = moduleAt('src/renderer/lib/swarm/scripts.ts');
const sha = 'a'.repeat(64), scopeId = '1234567890abcd';
function fixture() {
  return {
    plan: { planId: 'native-fixture-plan', revision: sha, provider: 'codex', distro: 'Ubuntu Fixture',
      path: 'D:\\Fixture Root', linuxPath: '/custom-drives/d/Fixture Root', providerPath: '/usr/local/bin/codex',
      providerHash: sha, nodePath: '/usr/bin/node', nodeHash: sha, permissionMode: 'on-request', modelFlag: true, effortFlag: true },
    config: { agentType: 'codex', label: 'Builder 1', autoApprove: false, launchMode: 'normal', model: 'model.v1', effort: 'high' },
    root: 'd:/Fixture Root', scopeId, workspaceId: 'workspace-fixture', helpersRevision: sha,
    promptFile: { path: `D:\\Fixture Root\\.spalecontest\\swarms\\${scopeId}\\prompt-Builder_1-1.md`, sha256: sha },
  };
}
function envelope() { return { wslLaunch: { planId: 'native-fixture-plan', revision: sha },
  launch: { file: 'C:\\Windows\\System32\\wsl.exe', args: ['--distribution', 'Ubuntu Fixture', '--exec', '/bin/sh', '-c', 'app-owned bootstrap'] },
  env: { OPENCODE_PERMISSION: '{"*":"ask"}' },
  reviewedSwarm: { root: 'D:\\Fixture Root', workspaceId: 'workspace-fixture', scopeId, helpersRevision: sha },
  publicReview: { provider: 'codex', permissions: 'normal', linuxPath: '/custom-drives/d/Fixture Root' } }; }
let passed = 0;
async function check(name, run) { await run(); passed++; console.log('PASS ' + name); }
async function refusal(change, pattern) {
  const input = fixture(); change(input); let calls = 0;
  await assert.rejects(prepareWslSwarmLaunch(input, async () => { calls++; return envelope(); }), pattern);
  assert.equal(calls, 0, 'rejected input must not reach native preparation');
}
async function main() {
  await check('native request contains only semantic choices and the exact reviewed revision', async () => {
    const input = fixture(); let request;
    const result = await prepareWslSwarmLaunch(input, async value => { request = value; return envelope(); });
    assert.deepEqual(structuredClone(request), { planId: input.plan.planId, expectedRevision: input.plan.revision,
      model: input.config.model, effort: input.config.effort,
      swarm: { root: input.plan.path, workspaceId: input.workspaceId, scopeId, label: input.config.label,
        helpersRevision: sha, promptFile: input.promptFile } });
    assert.ok(Object.isFrozen(request) && Object.isFrozen(request.swarm) && Object.isFrozen(request.swarm.promptFile));
    assert.ok(Object.isFrozen(result) && Object.isFrozen(result.launch.args));
  });
  await check('input and native-output changes cannot replace a pending or returned envelope', async () => {
    const input = fixture(), returned = envelope(); let resolve, request;
    const pending = prepareWslSwarmLaunch(input, value => { request = value; return new Promise(done => { resolve = done; }); });
    input.plan.revision = 'b'.repeat(64); input.config.model = 'changed'; input.promptFile.sha256 = 'b'.repeat(64);
    assert.equal(request.expectedRevision, sha); assert.equal(request.model, 'model.v1'); assert.equal(request.swarm.promptFile.sha256, sha);
    resolve(returned); const actual = await pending;
    returned.launch.args[1] = 'other'; returned.publicReview.permissions = 'bypass';
    assert.equal(actual.launch.args[1], 'Ubuntu Fixture'); assert.equal(actual.publicReview.permissions, 'normal');
  });
  await check('custom native mapping renders only the chosen path reference', () => {
    const { plan } = fixture();
    assert.equal(renderWslGeneratedPath(plan, '.spalecontest\\swarms\\scope\\Board.md'), '.spalecontest/swarms/scope/Board.md');
    assert.equal(renderWslGeneratedPath(plan, 'd:/Fixture Root/source/file.ts', true), '/custom-drives/d/Fixture Root/source/file.ts');
    assert.equal(renderWslGeneratedPath(plan, plan.path, true), plan.linuxPath);
    assert.equal(renderWslGeneratedPath(plan, plan.path), '.');
  });
  await check('root siblings, traversal and UNC references are rejected', () => {
    const { plan } = fixture();
    for (const value of ['D:/Fixture Root other/file', '../escape', 'child/../../escape', '/etc/passwd', '\\\\server\\share', 'child//file', 'child\\..\\file', 'C:/other']) {
      assert.throws(() => renderWslGeneratedPath(plan, value));
    }
  });
  await check('changed provider or root is refused before native preparation', async () => {
    await refusal(v => { v.config.agentType = 'claude'; }, /reviewed provider/);
    await refusal(v => { v.root = 'D:/other'; }, /root changed/);
  });
  await check('permission changes, service tier and resume are outside the finite contract', async () => {
    for (const change of [v => { v.config.autoApprove = true; }, v => { v.config.launchMode = 'plan'; }, v => { v.config.serviceTier = 'fast'; }, v => { v.config.resume = 'old'; }, v => { v.resume = { nativeId: 'old' }; }]) await refusal(change, /normal permissions|Unexpected WSL/);
  });
  await check('credentials and raw launch options cannot enter helper configuration', async () => {
    for (const change of [v => { v.config.mailToken = 'private fixture'; }, v => { v.env = { KEY: 'value' }; }, v => { v.config.command = 'anything'; }, v => { v.plan.env = {}; }]) await refusal(change, /normal permissions|Unexpected WSL|complete native/);
  });
  await check('model and effort require bounded identifiers and advertised flags', async () => {
    for (const change of [v => { v.plan.modelFlag = false; }, v => { v.plan.effortFlag = false; }, v => { v.config.model = 'model;command'; }, v => { v.config.effort = 'high\ncommand'; }, v => { v.config.model = 'x'.repeat(97); }, v => { v.config.model = '--help'; }, v => { v.config.effort = '-high'; }, v => { v.config.model = '../model'; }]) await refusal(change, /advertise a valid/);
  });
  await check('unset choices do not invent native arguments', async () => {
    const input = fixture(); input.config.model = ''; delete input.config.effort;
    await prepareWslSwarmLaunch(input, async request => { assert.equal(Object.hasOwn(request, 'model'), false); assert.equal(Object.hasOwn(request, 'effort'), false); return envelope(); });
  });
  await check('prompt scope, canonical absolute path and content hash are required', async () => {
    for (const change of [v => { v.promptFile.path = v.promptFile.path.replace(scopeId, 'abcdef01234567'); }, v => { v.promptFile.path = `D:/Fixture Root/.spalecontest/swarms/${scopeId}/../prompt-a.md`; }, v => { v.promptFile.path = `.spalecontest/swarms/${scopeId}/prompt-a.md`; }, v => { v.promptFile.sha256 = 'bad'; }]) await refusal(change, /reviewed Swarm|canonical|absolute Windows|SHA-256/);
  });
  await check('invalid or credential-bearing native plans are refused', () => {
    for (const change of [v => { v.provider = 'unknown'; }, v => { v.distro = '--root'; }, v => { v.providerHash = 'bad'; }, v => { v.nodePath = 'node'; }, v => { v.linuxPath = '/mapped/../other'; }, v => { v.permissionMode = 'bypass'; }, v => { v.token = 'private'; }]) {
      const plan = fixture().plan; change(plan); assert.throws(() => validateWslLaunchPlan(plan));
    }
  });
  await check('normal permission modes are explicit for each finite provider', () => {
    for (const [provider, modes] of [['claude', ['manual', 'default']], ['codex', ['on-request']], ['opencode', ['ask']]]) {
      for (const permissionMode of modes) { const plan = fixture().plan; Object.assign(plan, { provider, permissionMode }); assert.equal(validateWslLaunchPlan(plan).permissionMode, permissionMode); }
    }
  });
  await check('native disclosure metadata is recognized and remains tied to the distro and normal user', () => {
    const { plan } = fixture(); Object.assign(plan, { userId: '1000', home: '/home/fixture', host: 'C:/Windows/System32/wsl.exe',
      distroIdentity: { id: 'distro-fixture', name: plan.distro, baseIdentity: sha, defaultUid:1000, version:2 }, helpRevision: sha, permissions: 'Normal provider permissions', expiresInSeconds: 900 });
    assert.equal(validateWslLaunchPlan(plan).userId, '1000');
    for (const change of [v => { v.userId = '0'; }, v => { v.expiresInSeconds = 901; }, v => { v.distroIdentity.name = 'other'; }, v => { v.distroIdentity.defaultUid = '1000'; }, v => { v.distroIdentity.version = -1; }, v => { v.host = 'wsl.exe'; }]) {
      const changed = structuredClone(plan); change(changed); assert.throws(() => validateWslLaunchPlan(changed));
    }
  });
  await check('a standalone plan may lack Node but Swarm creation and preparation cannot', async () => {
    const input = fixture(); input.plan.nodePath = null; input.plan.nodeHash = null;
    assert.equal(validateWslLaunchPlan(input.plan).nodePath, null);
    assert.throws(() => validateWslSwarmChoices(input.plan, input.config, input.root), /installed Linux Node/);
    let called = false; await assert.rejects(prepareWslSwarmLaunch(input, async () => { called = true; return envelope(); }), /installed Linux Node/); assert.equal(called, false);
  });
  await check('mailbox identities reject path and device names', async () => {
    for (const label of ['../Builder', '@operator', 'CON', 'Builder.', 'Builder/Other', ' Builder']) await refusal(v => { v.config.label = label; }, /Swarm identity/);
  });
  await check('native stale-plan refusal propagates without retry', async () => {
    let calls = 0; await assert.rejects(prepareWslSwarmLaunch(fixture(), async () => { calls++; throw Error('Plan revision changed'); }), /revision changed/); assert.equal(calls, 1);
  });
  await check('unsupported binaries fail visibly without a legacy fallback', async () => {
    await assert.rejects(prepareWslSwarmLaunch(fixture()), /does not support reviewed WSL/);
  });
  await check('native credential leaks are rejected before returning the envelope', async () => {
    for (const change of [v => { v.env.SWARM_AGENT_TOKEN = 'private fixture'; }, v => { v.wslLaunch.secret = 'private fixture'; }, v => { v.publicReview.nested = { apiKey: 'private fixture' }; }]) {
      const result = envelope(); change(result); await assert.rejects(prepareWslSwarmLaunch(fixture(), async () => result), /must not return credentials/);
    }
  });
  await check('public credential-presence booleans contain no credential material', async () => {
    const result = envelope(); result.publicReview.mailCredentialPresent = true;
    assert.equal((await prepareWslSwarmLaunch(fixture(), async () => result)).publicReview.mailCredentialPresent, true);
  });
  await check('incomplete or unexpected native envelopes fail closed', async () => {
    for (const change of [v => { delete v.launch; }, v => { v.command = 'unexpected'; }, v => { v.launch.args = ['bad\0argument']; }, v => { v.env = { BAD: {} }; }]) {
      const result = envelope(); change(result); await assert.rejects(prepareWslSwarmLaunch(fixture(), async () => result), /incomplete|environment/);
    }
  });
  await check('POSIX helper uses exact native WSL Node with the existing node default', () => {
    const wrapper = shWrapper('sp-mail');
    assert.ok(wrapper.includes('"${SPALESTUDIO_WSL_NODE:-node}" "$SCRIPT_DIR/sp-mail.cjs" "$@"'));
    assert.ok(wrapper.startsWith('#!/bin/sh\n')); assert.equal(wrapper.includes('\r'), false);
  });
  console.log(`PASS ${passed} WSL launch contract checks; no WSL or provider executed.`);
}
main().catch(error => { console.error(error); process.exitCode = 1; });
