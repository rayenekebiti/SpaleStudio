const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript');
const fragment=JSON.parse(fs.readFileSync('src/shared/automation-additions-android-wifi.json','utf8')).operations;
const source=ts.transpileModule(fs.readFileSync('src/renderer/lib/automation-android-wifi.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
function fixture(options={}){
  const calls=[],module={exports:{}};let checks=0;
  vm.runInNewContext(source,{module,exports:module.exports,require:name=>{assert.equal(name,'./automation-android-disconnect');return{assertAndroidDisconnectIdle:()=>{calls.push('idle');if(++checks===options.busyAt)throw Error('busy');}};}});
  return{calls,run:(operation='android_wifi_pair')=>module.exports.executeAndroidWifi({job:{operation,sessionId:'grant',requestId:'receipt',input:{code:'MUST NOT FORWARD',service:'MUST NOT FORWARD'}},active:async()=>{calls.push('active');if(options.revoked)throw Error('revoked');},call:async(...args)=>{calls.push(args);return{outcome:'cancelled',requestSent:false};}})};
}
(async()=>{
  let checks=0;assert.equal(fragment.length,7);
  for(const op of fragment){const cached=op.name==='android_wifi_mdns_cached',restart=op.name.startsWith('android_adb_restart_');assert.equal(op.domain,'android');assert.equal(op.adapter,'android-wifi');assert.equal(op.inputSchema.additionalProperties,false);assert.deepEqual(Object.keys(op.inputSchema.properties),cached?[]:restart?(op.effect==='read'?[]:['expectedRevision']):op.effect==='read'?['endpoint']:['endpoint','expectedRevision']);if(op.effect==='mutate')assert.equal(op.confirmation,'always');const f=fixture();assert.equal((await f.run(op.name)).outcome,'cancelled');assert.deepEqual(f.calls,cached?['active',['automationNativeExecute','grant','receipt']]:['idle','active','idle',['automationNativeExecute','grant','receipt']]);checks++;}
  for(const options of [{busyAt:1},{busyAt:2},{revoked:true}]){const f=fixture(options);await assert.rejects(f.run);assert.equal(f.calls.some(Array.isArray),false);checks++;}
  const f=fixture();await assert.rejects(()=>f.run('androidRawService'));assert.equal(f.calls.length,0);checks++;
  console.log(`${checks} isolated Wi-Fi receipt/schema checks passed; no native prompt, server or device was used.`);
})().catch(error=>{console.error(error);process.exitCode=1;});
