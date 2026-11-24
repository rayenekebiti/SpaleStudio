const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
async function main(){
  const root=path.resolve(__dirname,'..');
  const built=await require('esbuild').build({entryPoints:[path.join(root,'src/renderer/lib/automation-mcp.ts')],bundle:true,write:false,platform:'node',format:'cjs'});
  const events=[];const sandbox={module:{exports:{}},exports:{},console,Event:class Event{constructor(type){this.type=type;}},window:{dispatchEvent:event=>events.push(event.type)}};sandbox.exports=sandbox.module.exports;vm.runInNewContext(built.outputFiles[0].text,sandbox);const api=sandbox.module.exports;
  let calls=[],revoked=false,result={ok:true};const c=operation=>({job:{operation,input:{},sessionId:'fixture-session',requestId:'fixture-request'},active:async()=>{if(revoked)throw Error('revoked');},call:async(...args)=>{calls.push(args);assert.equal(api.getMcpAutomationBusy(),true);return result;}});
  await api.executeMcp(c('mcp_source_create_plan'));assert.deepEqual(calls,[['automationNativeExecute','fixture-session','fixture-request']]);assert.equal(events.length,0);assert.equal(api.getMcpAutomationBusy(),false);
  const unregister=api.registerMcpSourceEditor();calls=[];await assert.rejects(api.executeMcp(c('mcp_source_add')),/unsaved draft/);assert.equal(calls.length,0);unregister();
  revoked=true;await assert.rejects(api.executeMcp(c('mcp_sync')),/revoked/);assert.equal(api.getMcpAutomationBusy(),false);revoked=false;
  result={ok:false,error:'fixture refusal'};await assert.rejects(api.executeMcp(c('mcp_source_remove')),/fixture refusal/);assert.equal(api.getMcpAutomationBusy(),false);
  result={ok:false,partial:true,completed:[{path:'fixture-config'}],error:'fixture partial'};assert.equal((await api.executeMcp(c('mcp_sync'))).partial,true);assert.equal(events.at(-1),api.MCP_CONFIGURATION_CHANGED);
  result={ok:true};await api.executeMcp(c('mcp_source_toggle'));assert.equal(events.length,2);
  for(const name of ['mcp_raw_json','mcp_sync_plan_plan','mcp_source_add_plan_plan']){calls=[];await assert.rejects(api.executeMcp(c(name)),/Unsupported/);assert.equal(calls.length,0);}
  const rows=JSON.parse(fs.readFileSync(path.join(root,'src/shared/automation-additions-mcp.json'),'utf8'));assert.equal(rows.length,12);
  for(const row of rows){assert.equal(row.inputSchema.additionalProperties,false);assert.equal(Boolean(row.native),false);assert.equal(row.effect,row.name.endsWith('_plan')?'read':'mutate');if(!row.name.endsWith('_plan'))assert.equal(row.confirmation,'always');calls=[];await api.executeMcp(c(row.name));assert.equal(calls.length,1);}
  console.log('PASS MCP adapters: 12 finite operations, native receipts only, draft exclusion and in-flight reservation, revocation, refusal, partial result preservation, refresh events and explicit approvals.');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
