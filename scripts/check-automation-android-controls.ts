import assert from 'node:assert/strict';
import type {AutomationContext} from '../src/renderer/lib/automation-extended';
async function main(){
  const storage=new Map<string,string>();(globalThis as any).localStorage={getItem:(k:string)=>storage.get(k)??null,setItem:(k:string,v:string)=>storage.set(k,v)};
  const {androidBuildProjection,androidBuildRevision,validateAndroidBuildChanges,executeAndroidControls}=await import('../src/renderer/lib/automation-android-controls');
  const {useAndroidStore}=await import('../src/renderer/stores/android-store');
  const config={projectRoot:'D:/fixture',module:'app',outputType:'apk',buildVariant:'debug',signingMode:'debug',cleanBefore:false,rebuildFromScratch:false,useGradleDaemon:true,parallelBuild:true,verboseLogs:false,autoInstall:false,openFolderAfterBuild:false,renameOutput:false,outputNameTemplate:'{module}-{variant}-{date}',keystorePassword:'never-expose',keyPassword:'nor-this',keystorePath:'C:/private/key.jks'} as const;
  const safe=androidBuildProjection(config);assert(!JSON.stringify(safe).includes('never-expose'));assert(!JSON.stringify(safe).includes('C:/private'));assert.equal(safe.hasSigningConfiguration,true);
  assert.deepEqual(validateAndroidBuildChanges({outputDir:'D:/fixture/dist',renameOutput:true},'D:/fixture'),{outputDir:'D:/fixture/dist',renameOutput:true});
  for(const changes of [{outputDir:'D:/elsewhere'},{module:'../outside'},{outputNameTemplate:'../{module}'},{outputNameTemplate:'{secret}'},{keystorePassword:'new'},{autoInstall:'yes'}])assert.throws(()=>validateAndroidBuildChanges(changes,'D:/fixture'));
  useAndroidStore.setState({buildConfig:{...config},buildPresets:[],buildProgress:{...useAndroidStore.getState().buildProgress,isRunning:false}});
  const calls:string[]=[];
  const context=(operation:string,input:any):AutomationContext=>({job:{operation,input,rootPath:'D:/fixture',projectId:'fixture',sessionId:'grant',requestId:'test'} as any,signal:new AbortController().signal,active:async()=>{},call:async(method,...args)=>{calls.push(method);if(method==='automationCheckPaths')return true;throw Error('Unexpected native action '+method);},swarm:()=>{throw Error('Unexpected Swarm access')},chat:async()=>{throw Error('Unexpected Chat access')}});
  let snapshot:any=await executeAndroidControls(context('android_build_config',{path:'D:/fixture'}));assert.equal(snapshot.selected,true);assert.equal(snapshot.config.hasSigningConfiguration,true);
  await assert.rejects(()=>executeAndroidControls(context('android_build_config_update',{path:'D:/fixture',expectedRevision:'stale',changes:{verboseLogs:true}})),/changed/);
  snapshot=await executeAndroidControls(context('android_build_config_update',{path:'D:/fixture',expectedRevision:snapshot.revision,changes:{verboseLogs:true,outputDir:'D:/fixture/dist'}}));assert.equal(snapshot.config.verboseLogs,true);assert.equal(useAndroidStore.getState().buildConfig.keystorePassword,'never-expose');
  snapshot=await executeAndroidControls(context('android_build_preset_save',{path:'D:/fixture',expectedRevision:snapshot.revision,name:'Reviewed'}));assert.equal(snapshot.presets.length,1);assert(!storage.get('adp_buildPresets')?.includes('never-expose'));assert(!storage.get('adp_buildPresets')?.includes('key.jks'));
  useAndroidStore.setState({buildProgress:{...useAndroidStore.getState().buildProgress,isRunning:true}});
  const busy:any=await executeAndroidControls(context('android_build_config',{path:'D:/fixture'}));await assert.rejects(()=>executeAndroidControls(context('android_build_config_select',{path:'D:/fixture',expectedRevision:busy.revision})),/active Android build/);
  useAndroidStore.setState({buildProgress:{...useAndroidStore.getState().buildProgress,isRunning:false}});
  snapshot=await executeAndroidControls(context('android_build_config',{path:'D:/fixture'}));const revoked=context('android_build_config_update',{path:'D:/fixture',expectedRevision:snapshot.revision,changes:{verboseLogs:false}});revoked.active=async()=>{throw Error('revoked')};await assert.rejects(()=>executeAndroidControls(revoked),/revoked/);assert.equal(useAndroidStore.getState().buildConfig.verboseLogs,true);
  snapshot=await executeAndroidControls(context('android_build_config_select',{path:'D:/fixture',expectedRevision:snapshot.revision}));assert.equal(snapshot.config.hasSigningConfiguration,false);assert.equal(useAndroidStore.getState().buildConfig.keystorePassword,undefined);
  assert(calls.every(method=>method==='automationCheckPaths'));assert.notEqual(await androidBuildRevision({a:1}),await androidBuildRevision({a:2}));
  console.log('PASS Android controls: scoped configuration, no secret projection/persistence, stale/busy/revoked refusal, selected-project reset, no build/device actions');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
