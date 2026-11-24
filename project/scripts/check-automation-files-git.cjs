const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict'),ts=require('typescript');
const source=fs.readFileSync('src/renderer/lib/automation-files-git.ts','utf8');
const compiled=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
const out={};vm.runInNewContext('(function(exports){'+compiled+'\n})',{Promise,Error})(out);
const ops=JSON.parse(fs.readFileSync('src/shared/automation-additions-files-git.json','utf8'));
async function main(){
  let calls=0,live=true;
  const call=async(...args)=>{assert.deepEqual(args,['automationNativeExecute','session-fixture','receipt-fixture']);calls++;return {accepted:true};};
  for(const op of ops){
    assert.equal(op.inputSchema.additionalProperties,false);
    const context={job:{operation:op.name,sessionId:'session-fixture',requestId:'receipt-fixture',input:{command:'never forwarded',password:'never forwarded'}},active:async()=>{if(!live)throw Error('revoked');},call};
    await out.executeFilesGit(context);live=false;await assert.rejects(out.executeFilesGit(context),/revoked/);live=true;
  }
  assert.equal(calls,ops.length);
  for(const [plan,action] of [['git_transport_plan','git_clone_reviewed'],['git_checkout_plan','git_checkout_reviewed'],['git_worktree_plan','git_worktree_create_reviewed'],['git_submodules_plan','git_submodule_materialize']]){
    const read=ops.find(op=>op.name===plan),write=ops.find(op=>op.name===action);
    assert.equal(read.effect,'read');assert.equal(write.effect,'mutate');assert.equal(read.confirmation,'always');assert.equal(write.confirmation,'always');
    assert(write.inputSchema.required.includes('expectedRevision'));
    assert(!Object.keys(write.inputSchema.properties).some(k=>/password|token|command|args|privateKey/i.test(k)));
  }
  await assert.rejects(out.executeFilesGit({job:{operation:'arbitrary_git'},active:async()=>{},call}),/Unsupported/);
  console.log('PASS '+ops.length+' file/Git adapters: closed schemas, opaque receipt-only dispatch, revocation and exact reviewed native plans. No network or credentials used.');
}
main().catch(e=>{console.error(e);process.exitCode=1;});
