import type {AutomationContext} from './automation-extended';
import {useSettingsStore} from '../stores/settings-store';
import {useSpaleSettingsStore} from '../stores/spale-settings-store';

const editors=new Set<symbol>();const listeners=new Set<()=>void>();let busy=0;
const emit=()=>{for(const listener of listeners)listener();};
export const getProviderAutomationBusy=():boolean=>busy>0;
export const subscribeProviderAutomation=(listener:()=>void):(()=>void)=>{listeners.add(listener);return()=>{listeners.delete(listener);};};
export function registerProviderSettingsEditor():()=>void{const id=Symbol('provider settings');editors.add(id);return()=>{editors.delete(id);};}
function closed():void{if(editors.size)throw Error('Close AI Providers settings before reviewing or changing its configuration; local endpoint, model and key drafts were preserved.');}
const operations=new Set(['settings_provider_configuration','settings_provider_configuration_plan','settings_provider_configuration_set','settings_provider_key_plan','settings_provider_key_apply']);
export async function executeProviderSettings({job,active,call}:AutomationContext):Promise<unknown>{
  if(!operations.has(job.operation))throw Error('Unsupported provider settings operation.');
  if(job.operation==='settings_provider_configuration'){await active();return call('automationNativeExecute',job.sessionId,job.requestId);}
  closed();busy++;emit();
  try{
    await active();closed();
    const before=useSettingsStore.getState().settings.providers;
    const keysBefore=useSpaleSettingsStore.getState().keyStatus;
    const result=await call('automationNativeExecute',job.sessionId,job.requestId);
    if(result?.saved!==true)return result;
    const incomplete=()=>({...result,partial:true,rendererApplied:false});
    try{await active();}catch{return incomplete();}
    if(editors.size)return incomplete();
    if(job.operation==='settings_provider_configuration_set'){
      if(!result.applied||['ai','localEndpoint','localModel'].some(key=>typeof result.applied[key]!=='string'||result.applied[key]!==job.input[key]))throw Error('Provider preferences were saved but the acknowledgment was invalid; reload Settings.');
      const current=useSettingsStore.getState().settings;
      if(current.providers!==before)return incomplete();
      useSettingsStore.setState({settings:{...current,providers:{...current.providers,ai:result.applied.ai,localEndpoint:result.applied.localEndpoint,localModel:result.applied.localModel}}});
    }else if(job.operation==='settings_provider_key_apply'){
      if(!['anthropicApiKey','openaiApiKey'].includes(result.name)||result.name!==job.input.name||result.status!==(job.input.action==='replace'?'set':'unset'))throw Error('The stored key changed but its acknowledgment was invalid; inspect Settings.');
      const current=useSpaleSettingsStore.getState().keyStatus;if(current!==keysBefore)return incomplete();
      useSpaleSettingsStore.setState({keyStatus:{...current,[result.name]:result.status}});
    }else return result;
    return {...result,rendererApplied:true};
  }finally{busy--;emit();}
}
