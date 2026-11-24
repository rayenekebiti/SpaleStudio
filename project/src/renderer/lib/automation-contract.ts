import type { SwarmAgentConfig, SwarmRecord } from './swarm/types';
import type { AgentCliCapabilities } from '../../shared/types';

export const pathKey = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
export function internalOperationAllowed(op:{effect:string;domain:string;name:string;adapter?:string}):boolean {
  return op.effect==='read' || op.effect==='mutate';
}
export const withinRoot = (path: string, root: string) => {
  const valid=(value:string)=>typeof value==='string'&&/^(?:[A-Za-z]:[\\/]|\/(?!\/))/.test(value)&&!/[\x00-\x1f]/.test(value)&&!value.replace(/\\/g,'/').split('/').some(p=>p==='.'||p==='..')&&!value.slice(2).includes(':');
  return valid(path)&&valid(root)&&(pathKey(path)===pathKey(root)||pathKey(path).startsWith(`${pathKey(root)}/`));
};
function cachedSwarmUsage(value: unknown) {
  if(!value || typeof value!=='object' || Array.isArray(value))return null;
  const row=value as Record<string,unknown>;
  const count=(key:string)=>typeof row[key]==='number'&&Number.isSafeInteger(row[key])&&(row[key] as number)>=0;
  if(!['input','output','cacheRead','cacheWrite','total','at'].every(count))return null;
  const source=typeof row.source==='string'&&['claude-transcript','codex-rollout','opencode-db','kimi-wire','unsupported'].includes(row.source)?row.source:'unknown';
  const model=typeof row.model==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:/+-]{0,127}$/.test(row.model)?row.model:null;
  return {input:row.input,output:row.output,cacheRead:row.cacheRead,cacheWrite:row.cacheWrite,total:row.total,
    turns:count('turns')?row.turns:null,model,source,at:row.at,cached:true,refreshed:false};
}
export function safeSwarm(s: SwarmRecord) {
  return { workspaceId:s.workspaceId, name:s.name, rootPath:s.rootPath, goal:s.goal, status:s.status,
    createdAt:s.createdAt, agents:s.agents.map(a => ({id:a.id,label:a.label,role:a.role,agentType:a.agentType,model:a.model,effort:a.effort,serviceTier:a.serviceTier,status:a.status,activityText:a.activityText,errorMessage:a.errorMessage,usage:cachedSwarmUsage(a.usage)})),
    goals:s.goals, tasks:s.tasks };
}
export function validateModel(config: SwarmAgentConfig & {serviceTier?: string}, caps: AgentCliCapabilities | null) {
  if (!caps?.installed || caps.cli!==config.agentType || caps.pending || caps.partial) throw Error(`CLI capabilities unavailable for ${config.agentType}. Retry swarm_models; nothing was launched.`);
  if (![config.model,config.effort].filter(Boolean).every(v=>/^[A-Za-z0-9._:/+-]{1,96}$/.test(v!))) throw Error('Model and effort must be supported CLI identifiers.');
  const models = new Set([...(caps.model?.choices ?? []), ...(caps.model?.suggestions ?? []), ...(caps.chat?.models.map(m => m.id) ?? [])]);
  if (!config.model || !models.has(config.model) || !caps.model) throw Error(`Model ${config.model} is not advertised by ${config.agentType}. Use an exact swarm_models id; no substitution is made.`);
  if (config.effort) {
    const perModel = caps.chat?.models.find(m => m.id === config.model)?.efforts.map(e => e.id) ?? caps.effort?.perModel?.[config.model];
    const efforts = perModel ?? [...(caps.effort?.choices ?? []), ...(caps.effort?.suggestions ?? [])];
    if (!caps.effort || !efforts.includes(config.effort)) throw Error(`Effort ${config.effort} is not advertised for ${config.model}.`);
  }
  if (config.serviceTier && (config.agentType !== 'codex' || !(caps.serviceTiers?.[config.model] ?? []).some(t=>t.id===config.serviceTier))) throw Error(`Service tier ${config.serviceTier} is not advertised for ${config.model}; it is separate from reasoning effort. Nothing was launched.`);
}
