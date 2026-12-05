import type {AutomationContext} from './automation-extended';

const editors=new Set<symbol>();
let busy=0;
const listeners=new Set<()=>void>();
const emit=()=>{for(const listener of listeners)listener();};
export const getMcpAutomationBusy=():boolean=>busy>0;
export const subscribeMcpAutomation=(listener:()=>void):(()=>void)=>{listeners.add(listener);return()=>{listeners.delete(listener);};};
export const MCP_CONFIGURATION_CHANGED='spale:mcp-configuration-changed';
export function registerMcpSourceEditor():()=>void{
  const id=Symbol('MCP source editor');editors.add(id);return()=>{editors.delete(id);};
}
export function requireMcpSourceClosed():void{
  if(editors.size)throw Error('Close the MCP source editor before reviewing or changing its configuration; its unsaved draft was preserved.');
}
export async function withMcpSourceClosed<T>(active:()=>Promise<unknown>,run:()=>Promise<T>):Promise<T>{
  requireMcpSourceClosed();busy++;emit();
  try{await active();requireMcpSourceClosed();return await run();}finally{busy--;emit();}
}
const operations=new Set([
  'mcp_source_create_plan','mcp_source_create',
  'mcp_source_add_plan','mcp_source_add',
  'mcp_source_toggle_plan','mcp_source_toggle',
  'mcp_source_remove_plan','mcp_source_remove',
  'mcp_source_import_plan','mcp_source_import',
  'mcp_sync_plan','mcp_sync',
]);
export async function executeMcp({job,call,active}:AutomationContext):Promise<unknown>{
  if(!operations.has(job.operation))throw Error('Unsupported MCP configuration operation.');
  return withMcpSourceClosed(active,async()=>{
    const result=await call('automationNativeExecute',job.sessionId,job.requestId);
    if(result?.partial===true){window.dispatchEvent(new Event(MCP_CONFIGURATION_CHANGED));return result;}
    if(result==null||result===false||result?.ok===false||result?.error)throw Error(result?.error??'MCP configuration operation was refused.');
    if(!job.operation.endsWith('_plan'))window.dispatchEvent(new Event(MCP_CONFIGURATION_CHANGED));
    return result;
  });
}
