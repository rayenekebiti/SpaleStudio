const fs = require('node:fs'), vm = require('node:vm'), assert = require('node:assert/strict'), ts = require('typescript');
const source = fs.readFileSync('src/renderer/lib/automation-host-settings.ts', 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
const output = {};
vm.runInNewContext('(function(exports){' + compiled + '\n})', { Promise, Error })(output);
const operations = JSON.parse(fs.readFileSync('src/shared/automation-additions-host-settings.json', 'utf8'));
async function main() {
  const calls = [];
  for (const operation of operations) {
    assert.equal(operation.native, true);
    assert.equal(operation.inputSchema.additionalProperties, false);
    assert.equal(operation.domain, 'android');
    if (operation.effect === 'mutate') {
      assert.equal(operation.name, 'android_host_settings_open');
      assert.equal(operation.confirmation, 'always');
      assert(operation.inputSchema.required.includes('expectedRevision'));
    } else assert.equal(operation.effect, 'read');
    let active = true;
    const context = { job: { operation: operation.name, sessionId: 'fixture-session', requestId: 'fixture-receipt', input: { program: 'never forwarded', uri: 'never forwarded', password: 'never forwarded' } },
      active: async () => { if (!active) throw Error('revoked'); }, call: async (...args) => { calls.push(args); return { synthetic: true }; } };
    await output.executeHostSettings(context);
    assert.deepEqual(calls.at(-1), ['automationNativeExecute', 'fixture-session', 'fixture-receipt']);
    active = false;
    await assert.rejects(output.executeHostSettings(context), /revoked/);
  }
  assert.equal(calls.length, 4);
  for (const name of ['android_host_settings_plan', 'android_host_settings_open']) {
    assert.deepEqual(operations.find(o => o.name === name).inputSchema.properties.page.enum, ['windows-features', 'graphics']);
  }
  for (const name of ['android_gpu_adapters', 'android_emulator_graphics_path']) {
    assert.deepEqual(operations.find(o => o.name === name).inputSchema.properties, {});
  }
  await assert.rejects(output.executeHostSettings({ job: { operation: 'arbitrary_uri' }, active: async () => {}, call: async () => { throw Error('must not call'); } }), /Unsupported/);
  const native = fs.readFileSync('src-tauri/src/automation_host_settings.rs', 'utf8');
  assert(native.includes('SetTargetApplicationPackageFamilyName'));
  assert(native.includes('GetSystemDirectoryW'));
  assert(!native.includes('ShellExecute'));
  assert(!native.includes('emulator_graphics_settings(true)'));
  console.log('PASS 4 host-settings adapters: finite schemas, native receipts, revocation and exact-page review. Synthetic only; no GPU/OS/host actions.');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
