const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict'),ts=require('typescript');
const root=path.resolve(__dirname,'..'),file='src/renderer/lib/automation-setup-metadata.ts',exportsObject={};
const code=ts.transpileModule(fs.readFileSync(path.join(root,file),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
vm.runInNewContext('(function(exports){'+code+'\n})',{Promise,Error})(exportsObject);
async function main(){
  const run=exportsObject.executeSetupMetadata,calls=[];let valid=true,after=()=>{};
  const context=operation=>({job:{operation,sessionId:'lease',requestId:'receipt',input:{path:'must-not-forward'}},active:async()=>{if(!valid)throw Error('revoked');},call:async(...args)=>{calls.push(args);after();return {fixed:true};}});
  for(const operation of ['setup_installed_metadata','addons_hooks_metadata']){
    assert.deepEqual(await run(context(operation)),{fixed:true});
    assert.deepEqual(calls.at(-1),['automationNativeExecute','lease','receipt']);
  }
  await assert.rejects(run(context('setupRun')),/Unsupported/);assert.equal(calls.length,2);
  valid=false;await assert.rejects(run(context('setup_installed_metadata')),/revoked/);assert.equal(calls.length,2);
  valid=true;after=()=>{valid=false;};await assert.rejects(run(context('addons_hooks_metadata')),/revoked/);assert.equal(calls.length,3);
  const rows=JSON.parse(fs.readFileSync(path.join(root,'src/shared/automation-additions-setup-metadata.json'),'utf8'));
  assert.equal(rows.length,2);for(const row of rows){assert.equal(row.effect,'read');assert.equal(row.adapter,'setup-metadata');assert.deepEqual(row.inputSchema.properties,{});assert.equal(row.inputSchema.additionalProperties,false);assert.match(row.description,/OS-profile metadata beyond this project/);}
  console.log('PASS setup metadata: 6 checks (two receipt routes, unknown-operation refusal, pre/post revocation, closed scope-labelled schemas).');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
