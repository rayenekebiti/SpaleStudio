import type {AutomationContext} from './automation-extended';

type Row=Record<string,unknown>;
const row=(value:unknown):Row=>value!==null&&typeof value==='object'&&!Array.isArray(value)?value as Row:{};
const slug=(value:unknown):value is string=>typeof value==='string'&&/^[a-z0-9][a-z0-9-]{0,63}$/.test(value);

function placementMetadata(value:unknown){
  const placed=row(row(value).placed);
  const shelf=(value:unknown,studio:boolean)=>Object.entries(row(value)).slice(0,500)
    .filter(([name,modified])=>(studio?slug(name):new TextEncoder().encode(name).length<=128&&name.length>0&&!name.startsWith('.')&&!/[\\/:\x00-\x1f\x7f-\x9f]/.test(name))&&typeof modified==='number'&&Number.isSafeInteger(modified)&&modified>=0)
    .map(([name,modifiedAt])=>({name,modifiedAt}));
  return {scope:'user',limitPerShelf:500,placed:{claude:shelf(placed.claude,false),spalestudio:shelf(placed.spalestudio,true)}};
}

export async function executeMetadata({job,active,call}:AutomationContext):Promise<unknown>{
  await active();const a=job.input;
  switch(job.operation){
    case 'trusted_folders_metadata':return call('automationMetadataTrust',a.offset,a.limit);
    case 'provider_key_presence':return call('automationMetadataProviderKeys');
    case 'mcp_servers_metadata':return call('automationMetadataMcp');
    case 'skills_placement':{const value=await call('skillsPlacement');await active();return placementMetadata(value);}
    default:throw Error('Unsupported read-only app metadata operation.');
  }
}
