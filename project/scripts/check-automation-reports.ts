import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {executeReports} from '../src/renderer/lib/automation-reports';
import type {AutomationContext} from '../src/renderer/lib/automation-extended';

async function main() {
  const fragment=JSON.parse(readFileSync('src/shared/automation-additions-reports.json','utf8'));
  const calls:Array<[string,...unknown[]]>=[];let enabled=true;
  const context=(operation:string,input:Record<string,unknown>):AutomationContext=>({
    job:{operation,input,sessionId:'fixture',requestId:'once',projectId:'fixture',rootPath:'D:/fixture'},
    signal:new AbortController().signal,active:async()=>{if(!enabled)throw Error('revoked');},
    call:async(method,...args)=>{calls.push([method,...args]);return {fixture:true};},
    swarm:()=>{throw Error('unused');},chat:async()=>{throw Error('unused');},
  });
  for(const [operation,input,method,args] of [
    ['reports_crash_pending',{},'automationReportsCrashRead',[]],
    ['reports_crash_save',{expectedRevision:'review',message:'Local note'},'automationReportsCrashSave',['review','Local note']],
    ['reports_crash_dismiss',{expectedRevision:'review'},'automationReportsCrashDismiss',['review']],
  ] as const){
    await executeReports(context(operation,input));assert.deepEqual(calls.at(-1),[method,...args]);
    const spec=fragment.find((o:{name:string})=>o.name===operation);assert(spec);assert.equal(spec.domain,'reports');assert.equal(spec.inputSchema.additionalProperties,false);
  }
  assert.equal(calls.length,3);
  enabled=false;await assert.rejects(executeReports(context('reports_crash_dismiss',{expectedRevision:'review'})),/revoked/);assert.equal(calls.length,3);
  enabled=true;await assert.rejects(executeReports(context('crashSendReport',{})),/supported local report/);assert.equal(calls.length,3);
  assert(!fragment.some((o:{name:string})=>/_send|inbox|feedback|diagnostic|attachment|identity|reply_address/.test(o.name)));
  console.log('PASS local report adapters: exact native ports, closed report-content schemas, revocation, no operation that sends a report.');
}
void main().catch(error=>{console.error(error);process.exitCode=1;});
