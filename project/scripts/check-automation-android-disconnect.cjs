const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const ts=require('typescript');
function fixture(){
  const android={isBuildRunning:false,buildProgress:{isRunning:false},stoppingEmulator:false};
  const files={loading:false,tasks:[]},terminals={sessions:[]};
  const modules={
    '../stores/android-store':{useAndroidStore:{getState:()=>android}},
    '../stores/android-files-store':{useAndroidFilesStore:{getState:()=>files}},
    '../stores/terminal-store':{useTerminalStore:{getState:()=>terminals}},
  };
  const exports={};
  const source=fs.readFileSync('src/renderer/lib/automation-android-disconnect.ts','utf8');
  vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,{exports,require:name=>{assert.ok(modules[name],name);return modules[name];}});
  const calls=[];let activity=async()=>{};
  const result={outcome:'disconnected',retrySafe:false};
  const context={job:{operation:'android_wifi_disconnect',sessionId:'session',requestId:'request',input:{device:'192.168.1.7:37123',expectedRevision:'a'.repeat(64)}},
    active:async()=>activity(),call:async(...args)=>{calls.push(args);return result;}};
  return {android,files,terminals,calls,context,result,run:()=>exports.executeAndroidDisconnect(context),setActivity:fn=>{activity=fn;}};
}
let passed=0;
async function check(name,run){await run();passed++;console.log('PASS '+name);}
async function main(){
  await check('one reviewed operation reaches only its native receipt executor',async()=>{
    const f=fixture();assert.equal(await f.run(),f.result);assert.deepEqual(f.calls,[['automationNativeExecute','session','request']]);
  });
  await check('plans use the same idle checks and never invoke pairing or connection',async()=>{
    const f=fixture();f.context.job.operation='android_wifi_disconnect_plan';await f.run();assert.deepEqual(f.calls,[['automationNativeExecute','session','request']]);
  });
  await check('active build and device transitions prevent native execution',async()=>{
    for(const change of [f=>{f.android.isBuildRunning=true;},f=>{f.android.buildProgress.isRunning=true;},f=>{f.android.stoppingEmulator=true;}]){
      const f=fixture();change(f);await assert.rejects(f.run(),/Finish Android/);assert.deepEqual(f.calls,[]);
    }
  });
  await check('loading, transfer and retained terminal work are preserved',async()=>{
    for(const change of [f=>{f.files.loading=true;},f=>{f.files.tasks=[{status:'running'}];},f=>{f.terminals.sessions=[{id:'existing'}];}]){
      const f=fixture();change(f);await assert.rejects(f.run(),/before disconnecting/);assert.deepEqual(f.calls,[]);
    }
  });
  await check('work beginning during receipt validation is rechecked',async()=>{
    const f=fixture();f.setActivity(async()=>{f.files.tasks.push({status:'running'});});await assert.rejects(f.run(),/transfers/);assert.deepEqual(f.calls,[]);
  });
  await check('uncertain native outcomes are returned once without retry or UI mutation',async()=>{
    const f=fixture();f.result.outcome='unconfirmed';assert.equal(await f.run(),f.result);assert.equal(f.calls.length,1);assert.deepEqual(f.files.tasks,[]);assert.deepEqual(f.terminals.sessions,[]);
  });
  await check('unsupported capabilities never reach native execution',async()=>{
    const f=fixture();f.context.job.operation='android_wifi_connect';await assert.rejects(f.run(),/Unsupported/);assert.deepEqual(f.calls,[]);
  });
  await check('catalog requires exact reviewed mutation and closes all input shapes',()=>{
    const rows=JSON.parse(fs.readFileSync('src/shared/automation-additions-android-disconnect.json','utf8'));
    assert.equal(rows.length,2);
    for(const row of rows){assert.equal(row.adapter,'android-disconnect');assert.equal(row.inputSchema.additionalProperties,false);}
    const mutation=rows.find(row=>row.effect==='mutate');assert.equal(mutation.confirmation,'always');assert.deepEqual(mutation.inputSchema.required,['device','expectedRevision']);
  });
  console.log(`PASS ${passed} Android disconnect renderer/catalog checks; no ADB or device executed.`);
}
main().catch(error=>{console.error(error);process.exitCode=1;});
