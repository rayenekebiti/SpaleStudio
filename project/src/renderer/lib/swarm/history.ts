import type { SwarmMessage, SwarmRecord } from './types';
import { OPERATOR_LABEL } from './types';
import { currentGoal, tasksWithLists } from './plan-fold';
import { mergeWorkflowReceipts, workflowBinding } from './workflow-receipts';
import { ownerMismatch, refuseForeignHistory } from '../entity-isolation';
import { foreignHistoryMessage } from '../../../shared/entity-names';

type Result = { ok: boolean; error?: string; [key: string]: unknown };
const writes = new Map<string, Promise<void>>();
const deleted=new Set<string>();
const recreated=new Set<string>();
export const historyProject = (projectId: string | null | undefined): string => projectId ?? '';

export async function historyCall(op: string, input: Record<string, unknown>): Promise<Result> {
  const call = window.spalestudio.swarmHistory;
  if (!call) throw new Error('This shell cannot save durable swarm history. History remains in memory.');
  const result = await call(op,input);
  if (!result?.ok) throw new Error(result?.error ?? 'Could not save swarm history');
  return result;
}

export function saveSwarm(record: SwarmRecord, options?: { legacyImport?: boolean }): Promise<void> {
  const legacyImport = options?.legacyImport === true;
  if (record.historyCold) return Promise.resolve();
  const projectId = historyProject(record.projectId);
  const key = `${projectId}\n${record.workspaceId}`;
  if(deleted.has(key)) return Promise.resolve();
  const allowForgotten=recreated.delete(key);
  const previous = writes.get(key) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(async () => {
    if(deleted.has(key)) return;
    try { await historyCall('put',{projectId,workspaceId:record.workspaceId,record,allowForgotten,legacyImport}); }
    catch (error) {
      if (!(error instanceof Error) || error.message !== 'workflow_revision_conflict') throw error;
      const receipts = await window.spalestudio.swarmWorkflowReceipts?.(workflowBinding(record));
      if (!Array.isArray(receipts)) throw error;
      const reconciled = mergeWorkflowReceipts(record, receipts);
      if (deleted.has(key)) return;
      await historyCall('put',{projectId,workspaceId:record.workspaceId,record:reconciled,allowForgotten,legacyImport});
    }
  });
  writes.set(key,next);
  void next.finally(() => { if(writes.get(key)===next) writes.delete(key); }).catch(() => {});
  return next;
}

export async function readSwarmIndex(projectId: string | null): Promise<SwarmRecord[]> {
  const records: SwarmRecord[]=[];
  for (let offset=0;;) {
    const page=await historyCall('list',{projectId:historyProject(projectId),offset});
    records.push(...page.records as SwarmRecord[]);
    if(!page.more) return records;
    offset=Number(page.nextOffset??offset+(page.records as SwarmRecord[]).length);
  }
}

export interface HistoryPage { messages: SwarmMessage[]; before?: number; more: boolean; count: number }
export async function readHistory(projectId:string|null|undefined,workspaceId:string,before?:number):Promise<HistoryPage> {
  const page=await historyCall('messages',{projectId:historyProject(projectId),workspaceId,before,limit:100}) as unknown as HistoryPage;
  if(page.messages?.some(m=>m.workspaceId&&m.workspaceId!==workspaceId)) {
    refuseForeignHistory('swarm',workspaceId,'a message belongs to another swarm','saved history page');
    throw new SwarmHistoryOwnerError(foreignHistoryMessage('swarm'));
  }
  return page;
}
export class SwarmHistoryOwnerError extends Error { readonly code = 'SWARM_HISTORY_OWNER'; }
export function assertOwnSwarmHistory(workspaceId: string, loaded: SwarmRecord, messages: readonly SwarmMessage[], where: string): void {
  const reason = ownerMismatch('swarm', workspaceId, loaded, 'workspaceId')
    ?? (messages.some(m => m.workspaceId && m.workspaceId !== workspaceId) ? 'a message belongs to another swarm' : null);
  if (!reason) return;
  refuseForeignHistory('swarm', workspaceId, reason, where);
  throw new SwarmHistoryOwnerError(foreignHistoryMessage('swarm'));
}

export async function loadSwarm(record: SwarmRecord): Promise<SwarmRecord> {
  const result=await historyCall('load',{projectId:historyProject(record.projectId),workspaceId:record.workspaceId});
  if (!result.record) throw new Error('The saved swarm snapshot is missing; its history has not been discarded.');
  const page=await readHistory(record.projectId,record.workspaceId);
  assertOwnSwarmHistory(record.workspaceId,result.record as SwarmRecord,page.messages,'saved swarm');
  const loaded = result.record as SwarmRecord;
  return {...loaded,messages:page.messages,historyCold:false,historyBefore:page.before,historyMore:page.more,historyCount:page.count,
    goals:Array.isArray(loaded.goals)?loaded.goals:[],tasks:tasksWithLists(loaded.tasks)};
}

export function coldSwarm(record: SwarmRecord): SwarmRecord {
  return {
    workspaceId:record.workspaceId,projectId:record.projectId,name:record.name.slice(0,256),rootPath:record.rootPath,
    goal:(currentGoal(record.goals)?.title ?? record.goal).slice(0,2000),status:record.status,createdAt:record.createdAt,completedAt:record.completedAt,
    shape:record.shape,boardProjectId:record.boardProjectId,historyCold:true,
    historyTaskCount:record.historyCold?record.historyTaskCount:record.tasks.length,historyCount:record.historyCount,
    historyError:record.historyError,
    historyGoalsTruncated:record.historyGoalsTruncated,
    messages:[],goals:record.goals.map(goal=>({...goal,revisions:goal.revisions?.map(revision=>({...revision}))})),tasks:[],planEventIds:[],removedTaskIds:[],supportingKnowledge:[],selectedSkills:[],
    agents:record.agents.map(a=>({
      id:a.id,workspaceId:a.workspaceId,label:a.label.slice(0,160),role:a.role,agentType:a.agentType,
      autoApprove:a.autoApprove,launchMode:a.launchMode,approvalMode:a.approvalMode,status:a.status,paneId:a.paneId,
      model:a.model,effort:a.effort,roleBrief:a.roleBrief,swarmScopeId:a.swarmScopeId,cwd:a.cwd,
      currentTaskId:a.currentTaskId,currentGoalId:a.currentGoalId,
      createdAt:a.createdAt,lastActivityAt:a.lastActivityAt,startedAt:a.startedAt,finishedAt:a.finishedAt,
      sessionId:a.sessionId,lastSessionId:a.lastSessionId,nativeSessionId:a.nativeSessionId,archiveId:a.archiveId,historyKey:a.historyKey,historyOwner:a.historyOwner,sessionSuspended:a.sessionSuspended,scheduling:a.scheduling,
    })),
  };
}

export const messageBytes=(m:SwarmMessage):number=>2*(m.content.length+(m.fromAgentLabel?.length??0)+(m.toAgentLabel?.length??0)+256);
export const isPinnedMessage=(m:SwarmMessage):boolean=>m.type==='escalation'||m.type==='worker_done'||m.type==='swarm_complete'||m.fromAgentLabel===OPERATOR_LABEL;
export const MAX_PINNED_MESSAGES=400;
export function recentMessages(messages:SwarmMessage[],maxEntries=500,maxBytes=2*1024*1024):SwarmMessage[] {
  const keep=new Set<number>();
  let pinned=0;
  for(let i=messages.length-1;i>=0 && pinned<MAX_PINNED_MESSAGES;i--) if(isPinnedMessage(messages[i])) { keep.add(i); pinned++; }
  let bytes=0,routine=0;
  for(let i=messages.length-1;i>=0 && routine<maxEntries;i--) {
    if(keep.has(i)) continue;
    const cost=messageBytes(messages[i]);
    if(bytes+cost>maxBytes) break;
    bytes+=cost; routine++; keep.add(i);
  }
  return keep.size===messages.length?messages:messages.filter((_,i)=>keep.has(i));
}

const migrated = new Map<string,Promise<void>>();
export async function ensureSwarmDurable(record:SwarmRecord):Promise<void> {
  const key=historyProject(record.projectId)+'\n'+record.workspaceId;
  let pending=migrated.get(key);
  if(!pending) {
    pending=saveSwarm(record);migrated.set(key,pending);
    if(migrated.size>256) migrated.delete(migrated.keys().next().value!);
    void pending.catch(()=>{if(migrated.get(key)===pending)migrated.delete(key);});
  }
  await pending;
}

export function allowSwarmHistory(record:SwarmRecord):void {
  const key=historyProject(record.projectId)+'\n'+record.workspaceId;
  if(deleted.delete(key)) recreated.add(key);
}
export async function forgetSwarmHistory(record:SwarmRecord):Promise<void> {
  const key=historyProject(record.projectId)+'\n'+record.workspaceId;
  deleted.add(key);
  if(deleted.size>256) deleted.delete(deleted.values().next().value!);
  try {
    await writes.get(key)?.catch(()=>{});
    await historyCall('forget',{projectId:historyProject(record.projectId),workspaceId:record.workspaceId});
    migrated.delete(key);
  } catch(error) {deleted.delete(key);throw error;}
}
export async function projectHistoryIndex(projectId:string|null,legacy:Record<string,SwarmRecord>, additionalLegacy:Record<string,SwarmRecord>={}):Promise<Record<string,SwarmRecord>> {
  const own=(id:string,record:SwarmRecord)=>{
    const reason=ownerMismatch('swarm',id,record,'workspaceId');
    if(reason) refuseForeignHistory('swarm',id,reason,'legacy snapshot import');
    return !reason;
  };
  legacy=Object.fromEntries(Object.entries(legacy).filter(([id,record])=>own(id,record)));
  additionalLegacy=Object.fromEntries(Object.entries(additionalLegacy).filter(([id,record])=>own(id,record)));
  for (const record of Object.values(additionalLegacy)) {
    if (record.historyCold) continue;
    for (let start=0;start<record.messages.length;start+=100)
      await historyCall('import',{projectId:historyProject(projectId),workspaceId:record.workspaceId,messages:record.messages.slice(start,start+100)});
  }
  const records=await readSwarmIndex(projectId);
  const forgotten=new Set(records.filter(s=>(s as SwarmRecord & {historyForgotten?:boolean}).historyForgotten).map(s=>s.workspaceId));
  const index:Record<string,SwarmRecord>=Object.fromEntries(records.filter(s=>!forgotten.has(s.workspaceId)).map(s=>[s.workspaceId,{...s,projectId}]));
  for(const [id,record] of Object.entries(legacy)) {
    if(!record.historyCold) {
      for(let start=0;start<record.messages.length;start+=100)
        await historyCall('import',{projectId:historyProject(projectId),workspaceId:id,messages:record.messages.slice(start,start+100)});
    }
    if(forgotten.has(id)||(index[id]&&!record.historyFallback)) continue;
    const scoped={...record,projectId,historyFallback:undefined};
    if(scoped.historyCold) throw new Error('Saved swarm history is unavailable for '+scoped.name);
    await saveSwarm(scoped,{legacyImport:true});index[id]=coldSwarm(scoped);
  }
  return index;
}
