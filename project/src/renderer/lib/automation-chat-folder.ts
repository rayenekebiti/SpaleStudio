import type {AutomationContext} from './automation-extended';
import {withinRoot} from './automation-contract';
import type {ChatPreferenceChange} from './chat-preferences';

type Snapshot={folder:string;order:number};
export interface ChatFolderPorts {
  snapshot:()=>Snapshot;
  pending:()=>boolean;
  begin:()=>unknown;
  latest:(change:unknown)=>boolean;
  remember:(path:string,change:unknown)=>void;
  saved:()=>{folder?:string;error:string};
  active:()=>Promise<void>;
  call:(method:string,...args:any[])=>Promise<any>;
}
const plans=new Map<string,{session:string;root:string;snapshot:Snapshot;expires:number}>();
const same=(a:Snapshot,b:Snapshot)=>a.folder===b.folder&&a.order===b.order;
function revision():string{return Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>n.toString(16).padStart(2,'0')).join('');}
function owner(p:ChatFolderPorts):Snapshot {if(p.pending())throw Error('Finish or cancel the open Chat folder picker before changing its default.');return p.snapshot();}
export async function runChatFolder(p:ChatFolderPorts,job:AutomationContext['job']):Promise<unknown>{
  const first=owner(p);await p.active();if(!same(owner(p),first))throw Error('Chat preferences changed while checking access.');
  if(job.operation==='chat_default_folder'){
    let folder:string|null=null;
    if(first.folder&&withinRoot(first.folder,job.rootPath)){
      await p.call('automationCheckPaths',job.sessionId,job.requestId,[first.folder]);
      if(!same(owner(p),first))throw Error('Chat preferences changed while checking the saved folder.');
      folder=first.folder;
    }
    for(const [key,row]of plans)if(row.expires<Date.now())plans.delete(key);
    if(plans.size>=32)plans.delete(plans.keys().next().value!);
    const key=revision();plans.set(key,{session:job.sessionId,root:job.rootPath,snapshot:first,expires:Date.now()+120_000});
    return {folder,configured:!!first.folder,withinApprovedProject:folder!==null,revision:key};
  }
  if(job.operation!=='chat_default_folder_set')throw Error('Unsupported Chat folder operation.');
  const plan=plans.get(job.input.expectedRevision);
  if(!plan||plan.expires<Date.now()||plan.session!==job.sessionId||plan.root!==job.rootPath||!same(plan.snapshot,first))throw Error('Read chat_default_folder again; the preference owner or revision changed.');
  if(typeof job.input.path!=='string'||!withinRoot(job.input.path,job.rootPath))throw Error('Choose a folder inside this approved project.');
  const change=p.begin();plans.delete(job.input.expectedRevision);
  const result=await p.call('automationNativeExecute',job.sessionId,job.requestId);
  if(result?.approved!==true||result.path!==job.input.path)throw Error('Native Chat folder approval was not acknowledged.');
  if(p.pending()||!p.latest(change)||p.snapshot().folder!==first.folder)throw Error('A newer Chat choice won; the default folder was not changed.');
  p.remember(result.path,change);
  const saved=p.saved();
  if(saved.error||saved.folder!==result.path)throw Error(saved.error||'The Chat default folder was not saved.');
  return {saved:true,path:result.path,existingThreadsChanged:false,trustGranted:false};
}
export async function executeChatFolder(c:AutomationContext):Promise<unknown>{
  const preferences=await import('./chat-preferences');const folder=await import('./chat-folder');
  return runChatFolder({
    snapshot:()=>({order:preferences.chatPreferenceOrder(),folder:folder.chatFolder()}),pending:folder.chatFolderSelectionPending,
    begin:preferences.beginChatPreferenceChange,latest:change=>preferences.isLatestChatPreferenceChange(change as ChatPreferenceChange),
    remember:(path,change)=>preferences.rememberChatFolder(path,change as ChatPreferenceChange),
    saved:()=>{const s=preferences.useChatPreferencesStore.getState();return {folder:s.preferences.folder,error:s.error};},active:c.active,call:c.call,
  },c.job);
}
