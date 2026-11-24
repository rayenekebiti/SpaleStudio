const fs = require('node:fs'), vm = require('node:vm'), assert = require('node:assert/strict'), ts = require('typescript');
const source = fs.readFileSync('src/renderer/lib/automation-android-signing.ts', 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
const output = {};
vm.runInNewContext('(function(exports){' + compiled + '\n})', { Promise, Error })(output);
const operations = JSON.parse(fs.readFileSync('src/shared/automation-additions-android-signing.json', 'utf8'));
async function main() {
  const calls = [];
  assert.deepEqual(operations.map(o => o.name), ['android_apk_sign_plan', 'android_apk_sign']);
  for (const op of operations) {
    assert.equal(op.native, true);
    assert.equal(op.domain, 'android');
    assert.equal(op.confirmation, 'always');
    assert.equal(op.inputSchema.additionalProperties, false);
    assert.equal(op.effect, op.name.endsWith('_plan') ? 'read' : 'mutate');
    const fields = Object.keys(op.inputSchema.properties);
    assert(!fields.some(name => /password|secret|command|environment|javaHome/i.test(name)));
    assert.deepEqual(op.inputSchema.properties.storeType.enum, ['JKS', 'PKCS12']);
    assert.equal(op.inputSchema.properties.keystorePath['x-project-path'], undefined, 'native specialized key scope must not weaken generic protected paths');
    assert.equal(op.inputSchema.properties.path['x-project-path'], true);
    assert.equal(op.inputSchema.properties.destination['x-project-path'], true);
    assert.equal(op.inputSchema.required.includes('expectedRevision'), op.effect === 'mutate');
    let active = true;
    const context = { job: { operation: op.name, sessionId: 'fixture-session', requestId: 'fixture-receipt', input: { password: 'never forwarded', command: 'never forwarded' } },
      active: async () => { if (!active) throw Error('revoked'); }, call: async (...args) => { calls.push(args); return { synthetic: true }; } };
    await output.executeAndroidSigning(context);
    assert.deepEqual(calls.at(-1), ['automationNativeExecute', 'fixture-session', 'fixture-receipt']);
    active = false;
    await assert.rejects(output.executeAndroidSigning(context), /revoked/);
  }
  assert.equal(calls.length, 2);
  await assert.rejects(output.executeAndroidSigning({ job: { operation: 'sign_anything' }, active: async () => {}, call: async () => { throw Error('must not call'); } }), /Unsupported/);
  const helper = fs.readFileSync('src-tauri/src/automation_android_signing_helper.java', 'utf8');
  assert(helper.includes('password(System.in)'));
  assert(!helper.includes('readLine('));
  assert(!helper.includes('printStackTrace'));
  assert(helper.includes('setDebuggableApkPermitted(false)'));
  assert(helper.includes('setV4SigningEnabled(false)'));
  console.log('PASS 2 APK signing adapters: finite secret-free schemas, receipt-only routing, revocation and APK-only scope. No Java/SDK/prompt/signing execution.');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
