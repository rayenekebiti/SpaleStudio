import type {AutomationContext} from './automation-extended';
import {AGENT_CLIS} from '../../shared/agent-clis';
import {useCliInstallStore, type CliInstall, type CliInstallPhase} from '../stores/cli-install-store';
import {cliInstallPreparationPending} from './install-agent-cli';

const PROVIDERS = new Set(['claude','codex','opencode','grok-build','gemini','cline','qwen-coder','copilot']);
const PHASES = ['preparing','downloading','installing','ready','publishing','published','failed','partial'] as const;
type Phase = typeof PHASES[number];
export interface NativeCliInstallJob {
  jobId:string; provider:string; phase:Phase; sequence:number; startedAt:number; blocksLaunch:boolean; error?:string;
}
export interface NativeCliInstallSnapshot {scope:string|null;jobs:NativeCliInstallJob[]}
const mappedPhase:Record<Phase,CliInstallPhase> = {
  preparing:'starting', downloading:'downloading', installing:'linking', ready:'staged',
  publishing:'linking', published:'done', failed:'failed', partial:'failed',
};
const progress:Record<Phase,number> = {preparing:0.05,downloading:0.3,installing:0.7,ready:0.9,publishing:0.95,published:1,failed:0,partial:0};
function object(value:unknown):value is Record<string,unknown>{return !!value&&typeof value==='object'&&!Array.isArray(value);}
function text(value:unknown,max:number):value is string{return typeof value==='string'&&value.length>0&&value.length<=max&&!/[\u0000-\u001f\u007f]/.test(value);}
export function parseCliInstallSnapshot(value:unknown):NativeCliInstallSnapshot {
  if(!object(value)||(value.scope!==null&&!text(value.scope,128))||!Array.isArray(value.jobs)||value.jobs.length>64||(value.scope===null&&value.jobs.length!==0)||Object.keys(value).some(k=>!['scope','jobs'].includes(k)))throw Error('Invalid native CLI installation snapshot.');
  const seen=new Set<string>();
  const jobs=value.jobs.map(row=>{
    if(!object(row)||Object.keys(row).some(k=>!['jobId','provider','phase','sequence','startedAt','blocksLaunch','error'].includes(k))||
      !text(row.jobId,128)||seen.has(row.jobId)||typeof row.provider!=='string'||!PROVIDERS.has(row.provider)||
      typeof row.phase!=='string'||!PHASES.includes(row.phase as Phase)||!Number.isSafeInteger(row.sequence)||Number(row.sequence)<0||
      !Number.isSafeInteger(row.startedAt)||Number(row.startedAt)<0||typeof row.blocksLaunch!=='boolean'||
      (row.error!=null&&!text(row.error,500)))throw Error('Invalid native CLI installation job.');
    seen.add(row.jobId);return {...row,error:row.error??undefined} as unknown as NativeCliInstallJob;
  });
  return {scope:value.scope,jobs};
}
let nativeScope:string|null=null;
export function applyCliInstallSnapshot(value:unknown):void {
  const snapshot=parseCliInstallSnapshot(value);
  useCliInstallStore.setState(state=>{
    const installs={...state.installs};
    if(nativeScope!==null&&nativeScope!==snapshot.scope){for(const [id,row]of Object.entries(installs))if(row.source==='native')delete installs[id];}
    nativeScope=snapshot.scope;
    for(const job of snapshot.jobs){
      const old=installs[job.provider];
      if(old&&old.source!=='native'&&old.startedAt>=job.startedAt)continue;
      if(old&&old.source!=='native'&&old.phase!=='done'&&old.phase!=='failed')continue;
      if(old?.source==='native'&&old.nativeJobId?.startsWith('request:'))continue;
      if(old?.source==='native'&&old.nativeJobId===job.jobId&&(old.nativeSequence??-1)>=job.sequence)continue;
      if(old?.source==='native'&&old.nativeJobId!==job.jobId&&old.startedAt>job.startedAt)continue;
      installs[job.provider]={cliId:job.provider,cliName:AGENT_CLIS.find(c=>c.id===job.provider)?.name??job.provider,
        sessionId:'',source:'native',nativeJobId:job.jobId,nativeSequence:job.sequence,nativeBlocksLaunch:job.blocksLaunch,
        phase:mappedPhase[job.phase],progress:progress[job.phase],error:job.error,
        startedAt:job.startedAt,lastOutputAt:Date.now()};
    }
    const keys=Object.keys(installs);
    if(keys.length===Object.keys(state.installs).length&&keys.every(id=>installs[id]===state.installs[id]))return state;
    return {installs};
  });
}
export function reserveCliInstall(provider:string,requestId:string):()=>void {
  if(!PROVIDERS.has(provider))throw Error('Choose a supported npm provider.');
  const store=useCliInstallStore.getState();
  if(cliInstallPreparationPending(provider)||store.isInstalling(provider))throw Error('This provider already has an installation in progress.');
  const old=store.installs[provider],id=`request:${requestId}`,now=Date.now();
  const reservation:CliInstall={cliId:provider,cliName:AGENT_CLIS.find(c=>c.id===provider)?.name??provider,sessionId:'',source:'native',nativeJobId:id,
    nativeBlocksLaunch:true,phase:'starting',progress:0,startedAt:now,lastOutputAt:now};
  useCliInstallStore.setState(state=>({installs:{...state.installs,[provider]:reservation}}));
  return ()=>useCliInstallStore.setState(state=>{
    if(state.installs[provider]?.nativeJobId!==id)return state;
    const installs={...state.installs};if(old)installs[provider]=old;else delete installs[provider];return {installs};
  });
}
export interface CliInstallPorts {
  active:()=>Promise<void>;
  call:(method:string,...args:any[])=>Promise<any>;
  reserve:(provider:string,requestId:string)=>()=>void;
  refresh:()=>Promise<void>;
}
let snapshotOrder=0,appliedOrder=0;
export async function refreshCliInstallSnapshot(call:CliInstallPorts['call']):Promise<void>{
  const order=++snapshotOrder,result=await call('automationCliInstallSnapshot');
  if(order<=appliedOrder)return;
  const parsed=parseCliInstallSnapshot(result);
  appliedOrder=order;applyCliInstallSnapshot(parsed);
}
const OPERATIONS=new Set(['cli_install_plan','cli_install_start','cli_install_status','cli_install_publish_plan','cli_install_publish']);
export async function runCliInstall(p:CliInstallPorts,job:AutomationContext['job']):Promise<unknown> {
  if(!OPERATIONS.has(job.operation))throw Error('Unsupported reviewed CLI installation operation.');
  await p.active();
  const mutating=job.operation==='cli_install_start'||job.operation==='cli_install_publish';
  const release=mutating?p.reserve(job.input.provider,job.requestId):()=>{};
  try {
    return await p.call('automationNativeExecute',job.sessionId,job.requestId);
  } finally {
    release();
    try{await p.refresh();}catch{}
  }
}
export const executeCliInstall=(c:AutomationContext)=>runCliInstall({active:c.active,call:c.call,reserve:reserveCliInstall,refresh:()=>refreshCliInstallSnapshot(c.call)},c.job);

export function installCliInstallObserver():()=>void {
  let stopped=false,busy=false;
  const poll=async()=>{
    if(stopped||busy)return;busy=true;
    try {
      const api=window.spalestudio as unknown as {automationCliInstallSnapshot?:()=>Promise<unknown>};
      if(api.automationCliInstallSnapshot)await refreshCliInstallSnapshot(async()=>{const result=await api.automationCliInstallSnapshot!();if(stopped)throw Error('Observer stopped.');return result;});
    }catch{}finally{busy=false;}
  };
  void poll();const timer=setInterval(()=>void poll(),1000);
  return ()=>{stopped=true;clearInterval(timer);};
}
