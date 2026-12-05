import type {AutomationContext} from './automation-extended';
import {useTerminalStore,terminalInstances} from '../stores/terminal-store';
import {useSwarmStore} from '../stores/swarm-store';
import {withinRoot,pathKey} from './automation-contract';
import {buildConversationSummarySource,summaryTextFromResult} from './swarm-chat-summary';
import {terminalTransferTarget,insertTerminalTransfer} from './automation-terminal-transfer-controller';

const hash=async(value:unknown)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(value))))).map(n=>n.toString(16).padStart(2,'0')).join('');
const clean=(text:string)=>text.replace(/\r\n?/g,'\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g,'');
const label=(text:string)=>clean(text).replace(/\s+/g,' ').trim().slice(0,80)||'Conversation';
function terminal(id:string,root:string){const row=useTerminalStore.getState().sessions.find(t=>t.id===id);if(!row?.cwd||!withinRoot(row.cwd,root))throw Error('Terminal is unavailable or outside the approved project.');return row;}
function identity(id:string,root:string){const t=terminal(id,root);return JSON.stringify([t.id,t.pid,t.createdAt,t.cwd,t.archiveId,t.historyKey,t.cliId,t.runtimeProcessId,t.isActive]);}
function source(a:Record<string,any>,root:string,project:string,prompts?:any){
  if(a.sourceKind==='swarm-conversation'){
    const store=useSwarmStore.getState(),s=store.swarms[a.sourceId];
    if(!store.hydrated||store.hydratedFor!==project||!s||s.projectId!==project||!withinRoot(s.rootPath,root))throw Error('Conversation is outside this approved project or is not loaded.');
    const ids=a.messageIds??[];if(!Array.isArray(ids)||ids.length>100||new Set(ids).size!==ids.length)throw Error('Select at most 100 distinct existing messages.');
    if(ids.some((id:string)=>!s.messages.some(m=>m.id===id)))throw Error('Selected messages changed or are not loaded.');
    const chosen=ids.length?s.messages.filter(m=>ids.includes(m.id)):s.messages;
    if(!chosen.length)throw Error('No conversation messages are available.');
    const rows=chosen.slice(-500),built=buildConversationSummarySource(s.name,rows);
    const partial=rows.length!==chosen.length||rows.some(m=>m.historyLarge)||built.text.startsWith('[Partial conversation:');
    if(a.mode==='copy'&&partial)throw Error('Full conversation handover exceeds the bounded loaded-message limit; select fewer complete messages.');
    return {sourcePath:s.rootPath,sourceLabel:built.sourceLabel,sourceText:built.text,partial,identity:JSON.stringify([s.workspaceId,s.createdAt,s.projectId,chosen.length,rows.map(m=>[m.id,m.timestamp,m.content.length,m.historyLarge]),built])};
  }
  if(a.messageIds?.length)throw Error('Message selection is only available for Swarm conversations.');
  if(a.sourceId===a.targetSessionId)throw Error('Choose a different source and target terminal.');
  const t=terminal(a.sourceId,root),key=identity(a.sourceId,root);
  if(a.sourceKind==='terminal-prompts'){
    if(!prompts||typeof prompts.text!=='string')throw Error('Recorded prompt snapshot is unavailable.');
    return {sourcePath:t.cwd!,sourceLabel:label(t.name),sourceText:prompts.text,partial:false,identity:JSON.stringify([key,prompts.revision])};
  }
  if(a.sourceKind!=='terminal-buffer')throw Error('Unsupported source kind.');
  const term=terminalInstances.get(t.id);if(!term)throw Error('Mount the source terminal before reading its available buffer.');
  const buf=term.buffer.active,lines:string[]=[];let size=0,partial=false;
  for(let i=buf.length-1;i>=0;i--){const line=buf.getLine(i)?.translateToString(true)??'';if(!lines.length&&!line)continue;lines.unshift(line);size+=line.length+1;if(size>20_000||lines.length>=1000){partial=i>0||size>20_000;break;}}
  const text=clean(lines.join('\n').slice(-20_000)).trim();
  if(a.mode==='copy'&&partial)throw Error('Full buffer handover exceeds 20,000 characters/1,000 lines; use a summary or select a smaller conversation.');
  return {sourcePath:t.cwd!,sourceLabel:label(t.name),sourceText:text,partial,identity:JSON.stringify([key,text,partial])};
}
function target(id:string,root:string){const t=terminal(id,root),draft=terminalTransferTarget(id);if(pathKey(t.cwd!)!==pathKey(draft.cwd))throw Error('Target draft folder differs from its terminal.');return draft;}
function checked(result:any){if(!result||result.ok===false||result.error)throw Error(result?.reason??result?.error??'Native transfer was refused.');return result;}
function agrees(row:any,id:string,root:string,archive?:string){const local=terminal(id,root);if(!row||row.id!==id||pathKey(row.cwd??'')!==pathKey(local.cwd!)||(archive??local.archiveId)!==row.archiveId||local.pid!==row.pid||local.createdAt!==row.createdAt)throw Error('The mounted terminal differs from its native process/archive. Reopen the panel and request a new plan.');}
export async function executeTerminalTransfer({job,active,call}:AutomationContext):Promise<unknown>{
  const a=job.input,root=job.rootPath,isPlan=job.operation==='terminal_transfer_plan';
  if(!isPlan&&job.operation!=='terminal_transfer_apply')throw Error('Unsupported terminal transfer operation.');
  await active();const before=target(a.targetSessionId,root),targetIdentity=identity(a.targetSessionId,root);
  if(!isPlan&&before.revision!==a.expectedTargetRevision)throw Error('Target draft changed; request a fresh transfer plan.');
  let native:any;
  if(isPlan)native=checked(await call('automationNativeExecute',job.sessionId,job.requestId));
  else native=checked(await call('automationTerminalTransferSource',job.sessionId,job.requestId));
  await active();
  agrees(native.target,a.targetSessionId,root,before.archiveId);if(a.sourceKind!=='swarm-conversation')agrees(native.source,a.sourceId,root);
  const selected=source(a,root,job.projectId,native.prompts),sourceRevision=await hash([selected.identity,selected.sourceLabel,selected.sourceText,selected.partial]);
  if(!selected.sourceText.trim()||selected.sourceText.length>20_000)throw Error('No bounded source text is available.');
  if(a.mode==='copy'&&new TextEncoder().encode(selected.sourceText).length>12_000)throw Error('Local handover exceeds 12,000 bytes; select fewer complete messages or summarize.');
  const scope=await call('automationCheckPaths',job.sessionId,job.requestId,[selected.sourcePath,before.cwd]);if(scope===false||scope?.ok===false||scope?.error)throw Error('Transfer scope was refused.');await active();
  if(identity(a.targetSessionId,root)!==targetIdentity||target(a.targetSessionId,root).revision!==before.revision||source(a,root,job.projectId,native.prompts).identity!==selected.identity)throw Error('Source or target changed while checking the transfer.');
  if(isPlan)return {mode:a.mode,sourceKind:a.sourceKind,sourceId:a.sourceId,targetSessionId:a.targetSessionId,messageIds:a.messageIds??[],...selected,identity:undefined,sourceRevision,expectedTargetRevision:before.revision,sourcePath:selected.sourcePath,targetPath:before.cwd,expectedNativeTargetRevision:native.targetRevision,expectedNativeSourceRevision:native.sourceRevision,expectedProviderRevision:native.provider.revision,provider:native.provider,targetDraft:{kind:before.kind,bytes:new TextEncoder().encode(before.text).length,archiveId:before.archiveId},note:'Review this exact source text. Apply appends into the unchanged draft only; no terminal input or submission. A summary transmits this text to the reviewed configured provider and may incur costs.'};
  if(sourceRevision!==a.sourceRevision||selected.sourceText!==a.sourceText||selected.sourceLabel!==a.sourceLabel||pathKey(selected.sourcePath)!==pathKey(a.sourcePath)||pathKey(before.cwd)!==pathKey(a.targetPath)||native.targetRevision!==a.expectedNativeTargetRevision||native.sourceRevision!==a.expectedNativeSourceRevision)throw Error('Source text/session or target native identity changed; nothing was transmitted.');
  const result=checked(await call('automationNativeExecute',job.sessionId,job.requestId));await active();
  if(identity(a.targetSessionId,root)!==targetIdentity||target(a.targetSessionId,root).revision!==before.revision)throw Error('Target changed while transfer was running. The result was not inserted; any accepted provider request may have completed.');
  const text=a.mode==='summary'?summaryTextFromResult(result):result.text;if(typeof text!=='string')throw Error('No usable summary was returned. The draft was kept.');
  return {...insertTerminalTransfer(a.targetSessionId,before.revision,text),summarized:a.mode==='summary',partialSource:selected.partial};
}
