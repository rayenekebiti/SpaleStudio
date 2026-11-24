const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript');
const source=ts.transpileModule(fs.readFileSync('src/renderer/lib/automation-history.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const moduleFixture={exports:{}};vm.runInNewContext(source,{module:moduleFixture,exports:moduleFixture.exports});
const fragment=JSON.parse(fs.readFileSync('src/shared/automation-additions-history.json','utf8'));
(async()=>{
  let count=0;
  for(const op of fragment.operations){
    assert.equal(op.domain,'history');assert.equal(op.inputSchema.additionalProperties,false);
    if(op.effect==='mutate')assert.equal(op.confirmation,'always');
    if(op.name.startsWith('history_resume'))continue;
    const calls=[];const input={path:'outside',command:'never forward',id:'not a path'};
    const result=await moduleFixture.exports.executeHistory({job:{operation:op.name,sessionId:'receipt-owner',requestId:'receipt-id',input},active:async()=>calls.push(['active']),call:async(...args)=>{calls.push(args);return {ok:true};}});
    assert.deepEqual(calls,[['active'],['automationNativeExecute','receipt-owner','receipt-id']]);assert.equal(result.ok,true);count++;
  }
  await assert.rejects(()=>moduleFixture.exports.executeHistory({job:{operation:'terminalCreate'},active:async()=>{},call:async()=>{throw Error('should not dispatch');}}));count++;
  let called=false;await assert.rejects(()=>moduleFixture.exports.executeHistory({job:{operation:'agent_log_delete'},active:async()=>{throw Error('revoked');},call:async()=>{called=true;}}));assert.equal(called,false);count++;
  assert.equal(fragment.operations.find(op=>op.name==='agent_log_clear').inputSchema.properties.targets.maxItems,20);count++;
  console.log(`${count} Studio history/log receipt checks passed`);
})().catch(error=>{console.error(error);process.exitCode=1;});
