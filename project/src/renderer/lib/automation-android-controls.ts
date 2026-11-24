import {useAndroidStore,type BuildConfig} from '../stores/android-store';
import {pathKey,withinRoot} from './automation-contract';
import type {AutomationContext} from './automation-extended';
const fields=['module','outputType','buildVariant','signingMode','outputDir','cleanBefore','rebuildFromScratch','useGradleDaemon','parallelBuild','verboseLogs','autoInstall','openFolderAfterBuild','renameOutput','outputNameTemplate'] as const;
export function androidBuildProjection(config:Partial<BuildConfig>):Record<string,unknown>{
  const value:Record<string,unknown>={projectRoot:config.projectRoot??''};
  for(const key of fields)if(config[key]!==undefined)value[key]=config[key];
  value.hasSigningConfiguration=!!(config.keystorePath||config.keystoreAlias||config.keystorePassword||config.keyPassword);
  return value;
}
export async function androidBuildRevision(value:unknown):Promise<string>{return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(value))))).map(v=>v.toString(16).padStart(2,'0')).join('');}
export function validateAndroidBuildChanges(changes:Record<string,unknown>,root:string):Partial<BuildConfig>{
  for(const key of Object.keys(changes))if(!fields.includes(key as any))throw Error('Unsupported Android build configuration field.');
  for(const key of ['module','buildVariant'])if(changes[key]!==undefined&&!/^[A-Za-z0-9_-]{1,80}$/.test(String(changes[key])))throw Error('Select an exact simple Android module and variant.');
  if(changes.outputType!==undefined&&!['apk','aab'].includes(String(changes.outputType)))throw Error('Unsupported output type.');
  if(changes.signingMode!==undefined&&!['debug','release'].includes(String(changes.signingMode)))throw Error('Unsupported signing mode.');
  if(changes.outputDir!==undefined&&changes.outputDir!==''&&!withinRoot(String(changes.outputDir),root))throw Error('Output folder is outside the approved project.');
  if(changes.outputNameTemplate!==undefined&&!/^[A-Za-z0-9 _.-]*(?:\{(?:module|variant|type|date|time|timestamp)\}[A-Za-z0-9 _.-]*)*$/.test(String(changes.outputNameTemplate)))throw Error('Output template has an unsupported variable or path character.');
  for(const key of ['cleanBefore','rebuildFromScratch','useGradleDaemon','parallelBuild','verboseLogs','autoInstall','openFolderAfterBuild','renameOutput'])if(changes[key]!==undefined&&typeof changes[key]!=='boolean')throw Error('Build flags must be booleans.');
  return changes as Partial<BuildConfig>;
}
function defaultConfig(path:string):BuildConfig{return {projectRoot:path,module:'app',outputType:'apk',buildVariant:'debug',signingMode:'debug',cleanBefore:false,rebuildFromScratch:false,useGradleDaemon:true,parallelBuild:true,verboseLogs:false,autoInstall:false,openFolderAfterBuild:false,renameOutput:false,outputNameTemplate:'{module}-{variant}-{date}'};}
export async function executeAndroidControls({job,call,active}:AutomationContext):Promise<unknown>{
  const {operation:name,input:a,rootPath:root}=job;
  if(['android_artifact_inspect','android_artifact_copy','android_artifact_delete'].includes(name))return call('automationNativeExecute',job.sessionId,job.requestId);
  const state=()=>useAndroidStore.getState();
  const snapshot=()=>({config:androidBuildProjection(state().buildConfig),presets:state().buildPresets.map(p=>({id:p.id,name:p.name,config:androidBuildProjection(p.config)})),building:state().buildProgress.isRunning});
  if(!withinRoot(a.path,root))throw Error('Android project is outside the approved root.');
  await call('automationCheckPaths',job.sessionId,job.requestId,[a.path]);await active();
  const before=snapshot(),revision=await androidBuildRevision(before);
  const selected=pathKey(state().buildConfig.projectRoot)===pathKey(a.path);
  if(name==='android_build_config')return {revision,selected,config:selected?before.config:null,presets:before.presets,building:before.building};
  if(revision!==a.expectedRevision)throw Error('Android configuration changed; read it again.');
  if(before.building)throw Error('Wait for the active Android build to finish before changing its configuration.');
  const current=()=>{if(JSON.stringify(snapshot())!==JSON.stringify(before))throw Error('Android configuration changed while checking scope.');};
  if(name==='android_build_config_select'){
    current();state().updateBuildConfig(defaultConfig(a.path));
    useAndroidStore.setState(s=>({buildConfig:{...s.buildConfig,keystorePath:undefined,keystoreAlias:undefined,keystorePassword:undefined,keyPassword:undefined}}));
  }else{
    if(!selected)throw Error('Select this project with android_build_config_select first.');
    if(name==='android_build_config_update'||name==='android_build_preset_apply'){
      let changes=a.changes;
      if(name==='android_build_preset_apply'){
        const preset=state().buildPresets.find(p=>p.id===a.id);if(!preset)throw Error('Unknown saved preset.');
        if(androidBuildProjection(preset.config).hasSigningConfiguration)throw Error('This preset carries signing configuration; select its protected signing fields in the app.');
        changes=Object.fromEntries(fields.filter(key=>preset.config[key]!==undefined).map(key=>[key,preset.config[key]]));
      }
      const safe=validateAndroidBuildChanges(changes,root);
      if(safe.outputDir)await call('automationCheckPaths',job.sessionId,job.requestId,[safe.outputDir]);
      await active();current();state().updateBuildConfig(safe);
    }else if(name==='android_build_preset_save'){
      current();
      const config:Partial<BuildConfig>={projectRoot:a.path};for(const key of fields)if(state().buildConfig[key]!==undefined)(config as any)[key]=state().buildConfig[key];
      validateAndroidBuildChanges(Object.fromEntries(fields.filter(k=>config[k]!==undefined).map(k=>[k,config[k]])),root);
      if(config.outputDir)await call('automationCheckPaths',job.sessionId,job.requestId,[config.outputDir]);
      await active();current();state().savePreset(a.name,config);
    }else if(name==='android_build_preset_delete'){
      current();if(!state().buildPresets.some(p=>p.id===a.id))throw Error('Unknown saved preset.');state().deletePreset(a.id);
    }else throw Error('Unsupported Android configuration operation.');
  }
  const result=snapshot();return {revision:await androidBuildRevision(result),config:result.config,presets:result.presets,startedBuild:false};
}
