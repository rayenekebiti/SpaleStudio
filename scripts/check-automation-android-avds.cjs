const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict'),ts=require('typescript');
let android,terminals,native,calls,current;
function reset(){android={isBuildRunning:false,buildProgress:{isRunning:false},stoppingEmulator:false,avdLaunchIds:{},emulatorOwnerStates:{}};terminals=[];native={terminalList:[],resourceSnapshot:{queue:[]}};calls=[];current=true;}
function load(file,require){const exports={};const js=ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;vm.runInNewContext('(function(exports,require){'+js+'\n})',{Promise,Error,Object,Array})(exports,require);return exports;}
const setup=load('src/renderer/lib/automation-android-setup.ts',name=>name.endsWith('android-store')?{useAndroidStore:{getState:()=>android}}:name.endsWith('terminal-store')?{useTerminalStore:{getState:()=>({sessions:terminals})}}:(()=>{throw Error('Unexpected '+name);})());
const adapter=load('src/renderer/lib/automation-android-avds.ts',name=>{assert.equal(name,'./automation-android-setup');return setup;});
const ops=['android-avds','android-avd-create'].flatMap(name=>JSON.parse(fs.readFileSync('src/shared/automation-additions-'+name+'.json','utf8')));
for(const name of ['android_system_images','android_device_profiles'])ops.push({name,effect:'read',inputSchema:{additionalProperties:false}});
const context=operation=>({job:{operation,sessionId:'fixture-session',requestId:'fixture-receipt',input:{name:'never forwarded',shell:'never forwarded'}},active:async()=>{if(!current)throw Error('revoked');},call:async(...args)=>{calls.push(args);return args[0]==='automationNativeExecute'?{accepted:true}:native[args[0]];}});
async function main(){
 for(const op of ops){reset();assert.equal(op.inputSchema.additionalProperties,false);await adapter.executeAndroidAvds(context(op.name));assert.deepEqual(calls.at(-1),['automationNativeExecute','fixture-session','fixture-receipt']);if(op.effect==='read')assert.equal(calls.length,1);else{assert.equal(op.confirmation,'always');assert(op.inputSchema.required.includes('expectedRevision'));assert.equal(calls.length,4);}reset();current=false;await assert.rejects(adapter.executeAndroidAvds(context(op.name)),/revoked/);assert(!calls.some(c=>c[0]==='automationNativeExecute'));}
 const busy=[()=>{android.isBuildRunning=true;},()=>{android.avdLaunchIds.avd='launch';},()=>{android.emulatorOwnerStates.owner={emulatorBoot:{status:'ready'}};},()=>{terminals=[{}];},()=>{native.terminalList=[{}];},()=>{native.resourceSnapshot.queue=[{}];},()=>{native.terminalList={};},()=>{native.resourceSnapshot={};}];
 for(const op of ops.filter(op=>op.effect==='mutate'))for(const change of busy){reset();change();await assert.rejects(adapter.executeAndroidAvds(context(op.name)));assert(!calls.some(c=>c[0]==='automationNativeExecute'));}
 reset();await assert.rejects(adapter.executeAndroidAvds(context('android_avd_arbitrary_command')),/Unsupported/);assert.equal(calls.length,0);
 console.log('PASS 9 AVD adapters, 24 busy/malformed-state refusals, exact receipt routing, revocation and always-confirmed mutations. No SDK, emulator, host settings or live app accessed.');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
