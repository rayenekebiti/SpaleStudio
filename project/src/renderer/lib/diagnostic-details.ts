import { sanitizeDiagnosticDetails, DIAGNOSTIC_SCHEMA, type DiagnosticDetails } from '../../shared/diagnostic-details';

export function technicalDetails(error:unknown,component='application',operation='unknown',facts:Record<string,number>={}):DiagnosticDetails {
 const obj=error&&typeof error==='object'?error as {message?:unknown;name?:unknown;stack?:unknown}:{};
 const message=typeof obj.message==='string'?obj.message:typeof error==='string'?error:'';
 const checks:Array<[RegExp,string]>=[
 [/before initialization|uninitialized variable/i,'initialization-order'],[/is not defined|Can't find variable/i,'reference-missing'],
 [/terminal has exited|TERMINAL_RECOVERY_|terminal.*(?:already closed|not running)/i,'invalid-state'],[/unknown terminal|no (?:such )?terminal|terminal.*does not exist/i,'resource-missing'],
 [/previous terminal session is still running/i,'archive-writer-active'],[/history changed while/i,'history-race'],[/history.*(?:sync|writer).*timed out/i,'history-timeout'],[/archive.*(?:invalid|incomplete)|checkpoint.*invalid/i,'archive-invalid'],[/archive.*(?:unavailable|missing)|missing ancestor/i,'archive-unavailable'],
 [/permission denied|access is denied|EACCES|EPERM/i,'permission-denied'],[/ENOENT|cannot find the|not found/i,'resource-missing'],[/out of memory|allocation failed/i,'out-of-memory'],[/no space left|disk.*full|ENOSPC/i,'storage-full'],[/QuotaExceeded/i,'storage-quota'],[/Cannot read properties|undefined is not|null is not/i,'null-reference'],[/InvalidState/i,'invalid-state'],[/dynamically imported module|Loading chunk|module script/i,'asset-load-failed'],[/Failed to fetch|NetworkError|ECONN/i,'network-failed'],[/timed out|timeout/i,'timeout']];
 const errorCode=checks.find(([pattern])=>pattern.test(message))?.[1]||'unknown';
 const stack:DiagnosticDetails['stack']=[];
 if(typeof obj.stack==='string')for(const line of obj.stack.slice(0,16000).split('\n').slice(0,50)){
   const at=line.match(/(?:^|[\/])([A-Za-z0-9_-]+)\.(tsx?|js|rs)(?:\?[^: ]*)?:(\d+)(?::(\d+))?/);
   if(!at)continue;
   const modules=DIAGNOSTIC_SCHEMA.modules as readonly string[];
   const bundle=modules.filter(name=>at[1].startsWith(name+'-')&&/^[A-Za-z0-9_-]{6,16}$/.test(at[1].slice(name.length+1))).sort((a,b)=>b.length-a.length)[0];
   const module=modules.includes(at[1])?at[1]:bundle||/^(?:index|main)-[A-Za-z0-9_-]{6,16}$/.test(at[1])&&'app';
   if(module)stack.push({module,line:Number(at[3]),column:Number(at[4]||0),file:at[1]+'.'+at[2]});
 }
 const os=message.match(/(?:os error |errno[ :=]+)(\d{1,10})/i);
 return sanitizeDiagnosticDetails({component,operation,errorType:obj.name||'Error',errorCode,stack,facts:{...facts,...(os?{osError:Number(os[1])}:{})}});
}
