const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict'),ts=require('typescript');
const source=fs.readFileSync('src/renderer/lib/automation-assist-models.ts','utf8');
const compiled=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
const exported={};vm.runInNewContext('(function(exports){'+compiled+'\n})',{Error})(exported);
const ops=JSON.parse(fs.readFileSync('src/shared/automation-additions-assist-models.json','utf8'));
async function main(){
  for(const op of ops){
    const calls=[];let active=true;const context={job:{operation:op.name,sessionId:'fixture-session',requestId:'fixture-receipt',input:{model:'never forwarded'}},active:async()=>{if(!active)throw Error('revoked');},call:async(...args)=>{calls.push(args);return {fixture:true};}};
    assert.equal(op.inputSchema.additionalProperties,false);await exported.executeAssistModels(context);assert.deepEqual(calls,[['automationNativeExecute','fixture-session','fixture-receipt']]);active=false;await assert.rejects(exported.executeAssistModels(context),/revoked/);assert.equal(calls.length,1);
  }
  const set=ops.find(op=>op.effect==='mutate');assert.equal(set.confirmation,'always');assert.deepEqual(set.inputSchema.required,['expectedRevision','model']);const model=new RegExp(set.inputSchema.properties.model.pattern);for(const value of ['','opus','claude-fixture'])assert(model.test(value));for(const value of ['--skip-permissions','a/b','model;run'])assert(!model.test(value));
  await assert.rejects(exported.executeAssistModels({job:{operation:'arbitrary_probe'},active:async()=>{},call:async()=>{throw Error('must not call');}}),/Unsupported/);
  console.log('PASS 2 stored Assist model adapters: exact receipts, revocation, closed identifier schema and native confirmation; no probes/provider calls.');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
