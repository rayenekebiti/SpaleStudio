const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
(async()=>{
 const root=path.resolve(__dirname,'..');
 const built=await require('esbuild').build({stdin:{contents:"export {executeMcpProbe} from './src/renderer/lib/automation-mcp-probe'; export {registerMcpSourceEditor,getMcpAutomationBusy,MCP_CONFIGURATION_CHANGED} from './src/renderer/lib/automation-mcp';",resolveDir:root,sourcefile:'fixture.ts',loader:'ts'},bundle:true,write:false,platform:'node',format:'cjs'});
 const events=[],sandbox={module:{exports:{}},exports:{},console,Event:class Event{constructor(type){this.type=type}},window:{dispatchEvent:e=>events.push(e)}};sandbox.exports=sandbox.module.exports;vm.runInNewContext(built.outputFiles[0].text,sandbox);const api=sandbox.module.exports;
 let calls=[],result={revision:'fixture'},revoked=false;
 const ctx=operation=>({job:{operation,sessionId:'session',requestId:'receipt',input:{name:'fixture'}},active:async()=>{if(revoked)throw Error('revoked')},call:async(...args)=>{calls.push(args);assert.equal(api.getMcpAutomationBusy(),true);return result;}});
 await api.executeMcpProbe(ctx('mcp_connection_plan'));assert.deepEqual(calls,[['automationNativeExecute','session','receipt']]);assert.equal(events.length,0);assert.equal(api.getMcpAutomationBusy(),false);
 const close=api.registerMcpSourceEditor();calls=[];await assert.rejects(api.executeMcpProbe(ctx('mcp_connection_check')),/unsaved draft/);assert.equal(calls.length,0);close();
 revoked=true;await assert.rejects(api.executeMcpProbe(ctx('mcp_connection_check')),/revoked/);assert.equal(api.getMcpAutomationBusy(),false);revoked=false;
 for(const operation of ['mcp_connection_plan_plan','mcp_raw_probe','mcp_source_create']){calls=[];await assert.rejects(api.executeMcpProbe(ctx(operation)),/Unsupported/);assert.equal(calls.length,0);}
 result={ok:false,error:'changed source'};await assert.rejects(api.executeMcpProbe(ctx('mcp_connection_check')),/changed source/);
 result={ok:true,outcome:'uncertain',requestFullyWritten:false,httpStatus:null,initializationHttpAccepted:false,mcpReadyVerified:false};assert.equal((await api.executeMcpProbe(ctx('mcp_connection_check'))).outcome,'uncertain');assert.equal(events.length,0);
 result={ok:true,outcome:'answered',httpStatus:503,initializationHttpAccepted:false,mcpReadyVerified:false};assert.equal((await api.executeMcpProbe(ctx('mcp_connection_check'))).httpStatus,503);
 const ops=JSON.parse(fs.readFileSync(path.join(root,'src/shared/automation-additions-mcp-probe.json'),'utf8'));assert.equal(ops.length,2);for(const op of ops){assert.equal(op.inputSchema.additionalProperties,false);assert.equal(Boolean(op.native),false);assert.deepEqual(Object.keys(op.inputSchema.properties),op.name.endsWith('_plan')?['name']:['name','expectedRevision']);}assert.equal(ops[1].confirmation,'always');
 console.log('PASS 8 isolated MCP connection fixture groups: fixed receipts, closed source editor, busy/revocation cleanup, finite names, refusal, uncertain/HTTP failure preservation, no configuration events and exact two schemas.');
})().catch(error=>{console.error(error);process.exitCode=1;});
