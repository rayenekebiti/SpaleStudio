const fs = require('node:fs'), vm = require('node:vm'), assert = require('node:assert/strict'), ts = require('typescript');
const compiled = ts.transpileModule(fs.readFileSync('src/renderer/lib/automation-android-signing.ts', 'utf8'), {compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
const output = {};
vm.runInNewContext('(function(exports){'+compiled+'\n})',{Promise,Error})(output);
async function main() {
  const operations=JSON.parse(fs.readFileSync('src/shared/automation-additions-android-aab-signing.json','utf8'));
  assert.deepEqual(operations.map(o=>o.name),['android_aab_sign_plan','android_aab_sign']);
  for(const op of operations) {
    assert.equal(op.native,true);assert.equal(op.confirmation,'always');assert.equal(op.domain,'android');
    assert.equal(op.inputSchema.additionalProperties,false);assert.equal(op.effect,op.name.endsWith('_plan')?'read':'mutate');
    assert.deepEqual(Object.keys(op.inputSchema.properties),['path','destination','keystorePath','keyAlias','storeType',...(op.effect==='mutate'?['expectedRevision']:[])]);
    assert.deepEqual(op.inputSchema.required,Object.keys(op.inputSchema.properties));
    assert.equal(op.inputSchema.properties.path['x-project-path'],true);assert.equal(op.inputSchema.properties.destination['x-project-path'],true);
    assert.equal(op.inputSchema.properties.keystorePath['x-project-path'],undefined,'specialized native key scope, no broad protected path authority');
    const calls=[];let active=true;
    const context={job:{operation:op.name,sessionId:'fixture-session',requestId:'fixture-receipt',input:{password:'never forwarded',command:'never forwarded'}},active:async()=>{if(!active)throw Error('revoked');},call:async(...args)=>{calls.push(args);return {fixture:true};}};
    await output.executeAndroidSigning(context);assert.deepEqual(calls,[['automationNativeExecute','fixture-session','fixture-receipt']]);active=false;
    await assert.rejects(output.executeAndroidSigning(context),/revoked/);assert.equal(calls.length,1);
  }
  console.log('PASS 2 AAB signing adapters: exact secret-free schemas, receipt-only forwarding, revocation, project path scopes. No native signer/key/prompt execution.');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
