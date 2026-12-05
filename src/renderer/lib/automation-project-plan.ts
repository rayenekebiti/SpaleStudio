import { AGENT_CLI_BY_ID } from '../../shared/agent-clis';
import type { AgentCliCapabilities, CliOptionCapability } from '../../shared/types';
import { validateModel, withinRoot } from './automation-contract';

export interface SpaceAgentSlot { kind:'agent'; name:string; cli:string; model:string; effort:string; serviceTier:string }
export interface SpaceShellSlot { kind:'shell'; name:string }
export interface PortableSpacePlan { version:1; name:string; path:string; preset:'solo'|'pair'|'workbench'|'swarm'|'custom'; slots:Array<SpaceAgentSlot|SpaceShellSlot> }
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const exact=(v:Record<string,unknown>,keys:string[])=>Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const text=(v:unknown,max:number)=>typeof v==='string'&&v.trim().length>0&&v.length<=max&&!/[\x00-\x1f\x7f]/.test(v);

export function parseSpacePlan(value:unknown):PortableSpacePlan {
  if(!object(value)||!exact(value,['version','name','path','preset','slots'])||value.version!==1||!text(value.name,120)||!text(value.path,1024)||!['solo','pair','workbench','swarm','custom'].includes(String(value.preset))||!Array.isArray(value.slots)||value.slots.length<1||value.slots.length>12)throw Error('Use the closed version 1 portable Space plan returned by space_plan; raw saved-workspace JSON is not accepted.');
  for(const slot of value.slots){
    if(!object(slot)||!text(slot.name,80))throw Error('Every Space slot needs a bounded name.');
    if(slot.kind==='shell'){if(!exact(slot,['kind','name']))throw Error('Shell slots cannot import commands, arguments or environment.');}
    else if(slot.kind==='agent'){
      if(!exact(slot,['kind','name','cli','model','effort','serviceTier'])||!text(slot.cli,40)||!text(slot.model,96)||typeof slot.effort!=='string'||slot.effort.length>96||typeof slot.serviceTier!=='string'||slot.serviceTier.length>96)throw Error('Agent slots require exact provider/model/effort/serviceTier choices only.');
    }else throw Error('Unknown Space slot kind.');
  }
  const plan=value as unknown as PortableSpacePlan,agents=plan.slots.filter(s=>s.kind==='agent');
  if(new Set(plan.slots.map(s=>s.name.trim().toLowerCase())).size!==plan.slots.length)throw Error('Space slot names must be distinct.');
  if(plan.preset==='solo'&&(plan.slots.length!==1||agents.length!==1)||plan.preset==='pair'&&(plan.slots.length!==2||agents.length!==2||agents[0].cli!==agents[1].cli)||plan.preset==='workbench'&&(plan.slots.length!==2||agents.length!==1)||plan.preset==='swarm'&&(plan.slots.length!==4||agents.length!==4))throw Error('Slot allocation does not match the named preset. Use custom for a different allocation.');
  return structuredClone(plan);
}

export function spaceAgentLaunch(slot:SpaceAgentSlot,caps:AgentCliCapabilities|null):{args:string[];env:Record<string,string>} {
  validateModel({agentType:slot.cli,model:slot.model,effort:slot.effort||undefined,serviceTier:slot.serviceTier||undefined,autoApprove:false,launchMode:'normal',label:slot.name,role:'builder'},caps);
  const {args,env}=normalAgentProfile(slot.cli,caps);
  const add=(value:string,cap:CliOptionCapability|null|undefined)=>{
    if(!value)return;if(!cap?.flag)throw Error('The selected choice has no supported CLI argument.');
    if(cap.via==='env-config'){
      if(slot.cli!=='opencode'||value!==slot.effort)throw Error('Unsupported provider configuration transport.');
      env.OPENCODE_CONFIG_CONTENT=JSON.stringify({agent:{build:{model:slot.model,variant:value},plan:{model:slot.model,variant:value}}});return;
    }
    if(!/^--?[A-Za-z][A-Za-z0-9-]*$/.test(cap.flag)||cap.configKey&&!/^[A-Za-z][A-Za-z0-9_.]*$/.test(cap.configKey))throw Error('Malformed advertised CLI option.');
    const payload=cap.configKey?`${cap.configKey}=${value}`:value;
    if(cap.separator==='=')args.push(`${cap.flag}=${payload}`);else args.push(cap.flag,payload);
  };
  add(slot.model,caps?.model);add(slot.effort,caps?.effort);
  if(slot.serviceTier){if(!['fast','priority'].includes(slot.serviceTier))throw Error('Unsupported service tier.');args.push('-c',`service_tier=${slot.serviceTier}`,'-c','features.fast_mode=true');}
  return {args,env};
}
export function normalAgentProfile(provider:string,caps:AgentCliCapabilities|null):{args:string[];env:Record<string,string>}{
  const cli=AGENT_CLI_BY_ID[provider];
  if(!caps?.installed||caps.pending||caps.partial||caps.cli!==provider)throw Error('Installed provider capabilities are not ready.');
  if(!cli||(!cli.manualApproveFlag&&!cli.manualApproveEnv))throw Error(`${provider} has no explicit normal permission profile in this app; use its interactive launch flow.`);
  const args:string[]=cli.defaultArgs?.split(/\s+/).filter(Boolean)??[];
  if(provider==='claude'){
    const mode=caps?.permissionModes?.includes('manual')?'manual':caps?.permissionModes?.includes('default')?'default':null;
    if(!mode)throw Error('Claude did not advertise a normal permission mode.');
    args.push('--permission-mode',mode);
  }else if(cli.manualApproveFlag)args.push(...cli.manualApproveFlag.split(/\s+/));
  const env={...cli.manualApproveEnv};
  return {args,env};
}
export function normalResumeLaunch(provider:string,id:string,caps:AgentCliCapabilities|null){
  if(!['claude','codex','opencode'].includes(provider)||!/^\w[\w.:-]{0,127}$/.test(id))throw Error('Unsupported exact conversation identity.');
  const cli=AGENT_CLI_BY_ID[provider],profile=normalAgentProfile(provider,caps);
  const words=cli.resumeTemplate?.split(' ');
  if(cli.resumeStrategy!=='native-id'||!words||words[0]!=='{command}'||words.filter(w=>w==='{id}').length!==1||words.some(w=>!['{command}','{id}'].includes(w)&&!/^[-a-z]+$/.test(w)))throw Error('Provider has no closed argv resume template.');
  return {args:[...words.slice(1).map(w=>w==='{id}'?id:w),...profile.args],env:profile.env};
}

export async function savedSpaceRevision(value:unknown):Promise<string>{
  const encoder=new TextEncoder();let visited=0;
  const keyOrder=(a:string,b:string)=>{const x=encoder.encode(a),y=encoder.encode(b);for(let i=0;i<Math.min(x.length,y.length);i++)if(x[i]!==y[i])return x[i]-y[i];return x.length-y.length;};
  const normalize=(v:any,depth=0):any=>{
    if(++visited>100000||depth>32)throw Error('Saved Space structure exceeds inspection limits.');
    if(typeof v==='number'){const b=new Uint8Array(8);new DataView(b.buffer).setFloat64(0,v,false);return'n:'+Array.from(b,n=>n.toString(16).padStart(2,'0')).join('');}
    if(typeof v==='string')return's:'+v;
    if(Array.isArray(v))return['a',v.map(x=>normalize(x,depth+1))];
    if(v&&typeof v==='object')return['o',Object.keys(v).sort(keyOrder).map(k=>[k,normalize(v[k],depth+1)])];
    return v;
  };
  const encoded=new TextEncoder().encode(JSON.stringify(normalize(value)));
  if(encoded.length>16*1024*1024)throw Error('Saved Space is too large for bounded automation inspection.');
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',encoded)),b=>b.toString(16).padStart(2,'0')).join('');
}
export function savedSpacePaths(value:unknown):string[]{
  const paths=new Set<string>();let visited=0;
  const walk=(v:any,key='',depth=0)=>{
    if(++visited>100000||depth>32)throw Error('Saved Space structure exceeds inspection limits.');
    if(typeof v==='string'&&/(?:path|paths|cwd|folder)$/i.test(key)&&v)paths.add(v);
    else if(Array.isArray(v))for(const item of v)walk(item,key,depth+1);
    else if(v&&typeof v==='object')for(const [k,item]of Object.entries(v))walk(item,k,depth+1);
  };walk(value);if(paths.size>100)throw Error('Saved Space has more than 100 distinct paths; open it interactively.');return[...paths];
}
export function savedSpaceManifest(value:any,root:string){
  const terminals=Array.isArray(value.terminalConfigs)?value.terminalConfigs:Array.isArray(value.terminals)?value.terminals:[];
  return{terminalCount:terminals.length,terminals:terminals.slice(0,64).map((t:any)=>({name:typeof t.name==='string'?t.name.slice(0,120):'',type:typeof t.type==='string'?t.type.slice(0,40):'terminal',cli:typeof t.cliId==='string'?t.cliId.slice(0,80):null,cwd:typeof t.cwd==='string'&&withinRoot(t.cwd,root)?t.cwd:null,hasHistory:!!(t.historyKey||t.archiveId||t.conversationId),autoAccept:t.autoAccept===true,storedLaunchMetadata:!!(t.command||t.env||t.launch||t.autoApprove)})),coldRestoreSupported:false,restoreBlocker:'Saved Space restoration can resolve provider history to another folder or restore permission modes and persistent integrations. Use space_plan/space_launch for an explicit normal-permission allocation, or open the saved Space in the app. space_open can focus the already-current live Space without restoring processes.'};
}
