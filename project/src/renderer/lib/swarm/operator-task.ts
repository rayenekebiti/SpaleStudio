import type { SwarmPlanEvent, SwarmRecord } from './types';
import { OPERATOR_LABEL } from './types';
import { workflowContext } from './role-changes';

export interface OperatorTaskDraft {
  id:string; goalId:string; title:string; description:string;
  ownerAgentId:string|null; ownerLabel:string|null;
  ownedFiles:string[]; acceptanceCriteria:string[]; dependsOn:string[];
}
export function prepareOperatorTask(s:SwarmRecord, draft:OperatorTaskDraft, rosterRevision:string, taskRevision:string):NonNullable<SwarmPlanEvent['task']> {
  const context=workflowContext(s);
  if(!context.ok)throw Error(context.code);
  if(context.value.rosterRevision!==rosterRevision || context.value.taskRevision!==taskRevision)throw Error('Swarm changed; read its workflow context again.');
  if(!/^[A-Za-z0-9_.-]{1,100}$/.test(draft.id) || s.tasks.some(t=>t.id===draft.id) || s.removedTaskIds?.includes(draft.id))throw Error('Choose a new, unique task id.');
  if(!s.goals.some(g=>g.id===draft.goalId))throw Error('Unknown goal.');
  if(!draft.title.trim() || draft.title.length>240 || draft.description.length>2000)throw Error('Invalid task text.');
  const owner=draft.ownerAgentId===null?undefined:s.agents.find(a=>a.id===draft.ownerAgentId);
  if(draft.ownerAgentId!==null && (!owner || owner.label!==draft.ownerLabel || owner.role==='reviewer'))throw Error('Choose an existing implementation owner with its exact label.');
  if(!owner && draft.ownerLabel!==null)throw Error('Unassigned tasks have no owner label.');
  if(draft.dependsOn.length>100 || new Set(draft.dependsOn).size!==draft.dependsOn.length || draft.dependsOn.some(id=>!s.tasks.some(t=>t.id===id)))throw Error('Task dependencies must be distinct existing tasks.');
  const root=s.rootPath.replace(/\\/g,'/').replace(/\/$/,'');
  const files=draft.ownedFiles.map(file=>{
    const path=file.replace(/\\/g,'/');
    if(!path.toLowerCase().startsWith(root.toLowerCase()+'/') || path.split('/').some(p=>p==='..'||p==='.'))throw Error('Owned file is outside the Swarm folder.');
    return path.slice(root.length+1);
  });
  if(files.length>100 || draft.acceptanceCriteria.length>100 || draft.acceptanceCriteria.some(v=>!v.trim()||v.length>4000))throw Error('Invalid task scope or acceptance criteria.');
  return {id:draft.id,goalId:draft.goalId,title:draft.title.trim(),description:draft.description,status:owner?'assigned':'open',ownerAgentLabel:owner?.label,ownedFiles:files,acceptanceCriteria:draft.acceptanceCriteria,dependsOn:draft.dependsOn,createdBy:OPERATOR_LABEL,updatedBy:OPERATOR_LABEL};
}
