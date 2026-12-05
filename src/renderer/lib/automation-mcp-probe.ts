import type {AutomationContext} from './automation-extended';
import {withMcpSourceClosed} from './automation-mcp';

export async function executeMcpProbe({job,active,call}:AutomationContext):Promise<unknown>{
  if(!['mcp_connection_plan','mcp_connection_check'].includes(job.operation))throw Error('Unsupported MCP connection operation.');
  return withMcpSourceClosed(active,async()=>{
    const result=await call('automationNativeExecute',job.sessionId,job.requestId);
    if(result==null||result===false||result?.ok===false||result?.error)throw Error(result?.error??'The reviewed MCP connection check was refused.');
    return result;
  });
}
