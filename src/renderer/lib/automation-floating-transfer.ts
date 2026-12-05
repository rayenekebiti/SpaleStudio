type Check = (component:string,config:any)=>Promise<void>;
const checks=new Map<string,{check:Check;pending:boolean}>();
export function guardAutomationDockBack(id:string,check:Check):(succeeded?:boolean)=>void {
  if(checks.get(id)?.pending)throw Error('This window already has a pending automation transfer.');
  const entry={check,pending:true};checks.set(id,entry);
  return(succeeded=true)=>{
    if(checks.get(id)!==entry)return;
    if(succeeded)checks.delete(id);
    else {
      entry.pending=false;
      entry.check=async()=>{throw Error('The automation transfer expired. Retry panel_dock with a fresh approval. Your detached buffer remains open.');};
    }
  };
}
export async function validateAutomationDockBack(id:string,component:string,config:any):Promise<void> {
  if(config?.automationDraftTransfer&&!checks.get(id)?.pending)throw Error('This detached draft has no live destination adoption receipt. Its source window remains open.');
  await checks.get(id)?.check(component,config);
}
