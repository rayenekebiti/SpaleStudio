const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict'),ts=require('typescript');
const source=fs.readFileSync('src/renderer/lib/automation-android-setup.ts','utf8');
const compiled=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
const ops=JSON.parse(fs.readFileSync('src/shared/automation-additions-android-setup.json','utf8'));
let android,terminals,native,calls,current;
function reset(){android={isBuildRunning:false,buildProgress:{isRunning:false},stoppingEmulator:false,avdLaunchIds:{},emulatorOwnerStates:{}};terminals=[];native={terminalList:[],resourceSnapshot:{queue:[]},routinesList:{ok:true,snapshot:{routines:[]}}};calls=[];current=true;}
const exported={};vm.runInNewContext('(function(exports,require){'+compiled+'\n})',{Promise,Error,Object,Array})
  (exported,name=>name.endsWith('android-store')?{useAndroidStore:{getState:()=>android}}:name.endsWith('terminal-store')?{useTerminalStore:{getState:()=>({sessions:terminals})}}:(()=>{throw Error('Unexpected fixture import '+name);})());
const context=operation=>({job:{operation,sessionId:'fixture-session',requestId:'fixture-receipt',input:{shell:'never forwarded',path:'never forwarded'}},active:async()=>{if(!current)throw Error('revoked');},call:async(...args)=>{calls.push(args);return args[0]==='automationNativeExecute'?{accepted:true}:native[args[0]];}});
async function main(){
  for(const op of ops){
    reset();assert.equal(op.inputSchema.additionalProperties,false);if(op.effect==='mutate')assert.equal(op.confirmation,'always');
    await exported.executeAndroidSetup(context(op.name));assert.deepEqual(calls.at(-1),['automationNativeExecute','fixture-session','fixture-receipt']);
    reset();current=false;await assert.rejects(exported.executeAndroidSetup(context(op.name)),/revoked/);assert(!calls.some(call=>call[0]==='automationNativeExecute'));
  }
  const refusals=[
    ()=>{android.isBuildRunning=true;},()=>{android.buildProgress.isRunning=true;},()=>{android.stoppingEmulator=true;},()=>{android.avdLaunchIds.avd='pending';},
    ...['starting','booting','ready'].map(status=>()=>{android.emulatorOwnerStates.row={emulatorBoot:{status}};}),
    ()=>{terminals=[{id:'parked'}];},()=>{native.terminalList=[{id:'unstarted'}];},()=>{native.resourceSnapshot.queue=[{id:'queued'}];},()=>{native.routinesList.snapshot.routines=[{id:'routine',pendingRunId:'pending'}];},
    ()=>{native.terminalList={};},()=>{native.resourceSnapshot={};},()=>{native.routinesList={ok:false};}
  ];
  for(const change of refusals){reset();change();await assert.rejects(exported.executeAndroidSetup(context('android_gradle_cache_repair')));assert(!calls.some(call=>call[0]==='automationNativeExecute'));}
  reset();android.emulatorOwnerStates.row={emulatorBoot:{status:'failed'}};native.routinesList.snapshot.routines=[{id:'idle',pendingRunId:null}];await exported.executeAndroidSetup(context('android_gradle_cache_repair'));
  reset();await assert.rejects(exported.executeAndroidSetup(context('arbitrary_launch')),/Unsupported/);assert.equal(calls.length,0);
  for(const name of ['android_emulator_preferences_save','android_project_scaffold_create','android_gradle_cache_repair'])assert(ops.find(op=>op.name===name).inputSchema.required.includes('expectedRevision'));
  console.log('PASS 6 Android setup adapters; 14 idle/malformed-state refusals; exact receipts, revocation, closed schemas and always-confirmed writes. No host or app actions.');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
