const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict'),ts=require('typescript');
const source=fs.readFileSync('src/renderer/lib/automation-os.ts','utf8');
const compiled=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
const exportsObject={};vm.runInNewContext('(function(exports){'+compiled+'\n})',{Promise,Error})(exportsObject);
const ops=JSON.parse(fs.readFileSync('src/shared/automation-additions-os.json','utf8'));
async function main(){
  const calls=[];let current=true;
  for(const op of ops){
    assert.equal(op.inputSchema.additionalProperties,false);
    if(op.effect==='mutate')assert.equal(op.confirmation,'always');
    const job={operation:op.name,sessionId:'fixture-session',requestId:'fixture-request',input:{program:'never forwarded',token:'never forwarded'}};
    const context={job,active:async()=>{if(!current)throw Error('revoked');},call:async(...args)=>{calls.push(args);return {fixture:true};}};
    await exportsObject.executeOs(context);
    assert.deepEqual(calls.at(-1),['automationNativeExecute','fixture-session','fixture-request']);
    current=false;await assert.rejects(exportsObject.executeOs(context),/revoked/);current=true;
  }
  assert.equal(calls.length,ops.length);
  for(const name of ['document_open_external','url_open_external'])assert(ops.find(op=>op.name===name).inputSchema.required.includes('expectedRevision'));
  for(const name of ['document_external_plan','url_external_plan'])assert.equal(ops.find(op=>op.name===name).effect,'read');
  await assert.rejects(exportsObject.executeOs({job:{operation:'arbitrary_program'},active:async()=>{},call:async()=>{throw Error('must not call');}}),/Unsupported/);
  console.log('PASS '+ops.length+' OS adapters: closed schemas, exact receipts, per-action confirmation, revocation and no caller command forwarding; no applications or sites opened.');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
