const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const fragment = JSON.parse(fs.readFileSync('src/shared/automation-additions-admin-console.json', 'utf8'));
const source = ts.transpileModule(fs.readFileSync('src/renderer/lib/automation-admin-console.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const moduleFixture = { exports: {} };
vm.runInNewContext(source, { module: moduleFixture, exports: moduleFixture.exports, require: name => { throw Error(`Unexpected runtime dependency: ${name}`); } });
function fixture(operation, revoked = false, outcome = 'requested') {
  const calls = [];
  const result = { outcome, elevationVerified: false, automationAttached: false };
  return {
    calls, result,
    run: () => moduleFixture.exports.executeAdminConsole({
      job: { operation, sessionId: 'approved-grant', requestId: 'one-use-exact-receipt',
        input: { executable: 'MUST NOT FORWARD', command: 'MUST NOT FORWARD', env: { TOKEN: 'MUST NOT FORWARD' } } },
      active: async () => { calls.push(['active']); if (revoked) throw Error('Fixture revoked'); },
      call: async (...args) => { calls.push(args); return result; },
    }),
  };
}
(async () => {
  let passed = 0;
  assert.equal(fragment.operations.length, 2);
  for (const op of fragment.operations) {
    assert.equal(op.domain, 'terminals'); assert.equal(op.adapter, 'admin-console');
    assert.equal(op.inputSchema.additionalProperties, false);
    assert.deepEqual(op.inputSchema.properties.shell.enum, ['cmd', 'windows-powershell']);
    assert.equal(op.inputSchema.properties.path['x-project-path'], true);
    assert.deepEqual(op.inputSchema.required, op.effect === 'read' ? ['path', 'shell'] : ['path', 'shell', 'expectedRevision']);
    assert.deepEqual(Object.keys(op.inputSchema.properties), op.inputSchema.required);
    if (op.effect === 'mutate') assert.equal(op.confirmation, 'always');
  } passed++;
  for (const operation of fragment.operations.map(op => op.name)) {
    const f = fixture(operation); assert.equal(await f.run(), f.result);
    assert.deepEqual(f.calls, [['active'], ['automationNativeExecute', 'approved-grant', 'one-use-exact-receipt']]); passed++;
    const revoked = fixture(operation, true); await assert.rejects(revoked.run, /revoked/);
    assert.deepEqual(revoked.calls, [['active']]); passed++;
  }
  for (const outcome of ['cancelled', 'unconfirmed']) {
    const f = fixture('terminal_admin_console_open', false, outcome);
    assert.equal((await f.run()).outcome, outcome); assert.equal(f.calls.length, 2); passed++;
  }
  { const f = fixture('terminalOpenElevated'); await assert.rejects(f.run, /Unsupported/); assert.equal(f.calls.length, 0); passed++; }
  console.log(`${passed} isolated administrator-console schema/receipt checks passed; no UAC or process launch.`);
})().catch(error => { console.error(error); process.exitCode = 1; });
