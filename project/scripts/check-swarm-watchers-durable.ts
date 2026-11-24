import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { deliverImmutableBatches, orderImmutableKeys } from '../src/renderer/lib/swarm/immutable-batches';
import { parsePlanEvent } from '../src/renderer/lib/swarm/plan-fold';

async function main() {
  let timerId=0, failSave=true, cancelRead:(()=>void)|undefined;
  const timers=new Map<number,()=>void>();
  const receipts=new Set<string>(), folded=new Set<string>();
  const applied:number[]=[], sizes:number[]=[];
  const files=Array.from({length:70},(_,i)=>({name:String(i).padStart(3,'0')+'.json',isDirectory:false,
    text:JSON.stringify({id:'e'+i,type:'task_updated',timestamp:70-i,task:{id:'task',title:String(70-i)}})}));
  const historyCall=async(op:string,input:any)=>{
    if(op==='unseen') return{keys:input.keys.filter((key:string)=>!receipts.has(input.scope+key))};
    if(op==='ack') for(const key of input.keys) receipts.add(input.scope+key);
    return{ok:true};
  };
  const deps:any={
    OPERATOR_LABEL:'@operator',joinPath:(...parts:string[])=>parts.join('/'),
    swarmPaths:()=>({planEvents:'events',transcript:'transcript',inbox:'inbox'}),
    listDir:async(dir:string)=>dir==='events'?files:[],
    readFiles:async(keys:string[])=>{sizes.push(keys.length);cancelRead?.();return keys.map(key=>files.find(f=>key.endsWith('/'+f.name))?.text??null);},
    historyCall,historyProject:(id:string)=>id??'',parsePlanEvent,deliverImmutableBatches,orderImmutableKeys,
  };
  const compiled=ts.transpileModule(readFileSync(new URL('../src/renderer/lib/swarm/watchers.ts',import.meta.url),'utf8'),{
    compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
  }).outputText;
  const exports:any={};
  new Function('require','exports','setTimeout','clearTimeout','setInterval','clearInterval','console',compiled)(
    ()=>deps,exports,(callback:()=>void)=>{timers.set(++timerId,callback);return timerId;},
    (id:number)=>timers.delete(id),()=>0,()=>{}, {warn:()=>{}},
  );
  const input={rootPath:'root',scopeId:'scope',workspaceId:'w',projectId:'p',
    onEvents:(events:any[])=>{for(const event of events) if(!folded.has(event.id)){folded.add(event.id);applied.push(event.timestamp);}},
    onCommit:async()=>{if(failSave)throw Error('disk full');},
  };
  const tick=async()=>{
    const next=timers.entries().next().value;assert.ok(next,'poll scheduled');timers.delete(next[0]);next[1]();
    for(let i=0;i<500&&!timers.size;i++) await new Promise(resolve=>setImmediate(resolve));
    assert.ok(timers.size,'poll completed without a busy loop');
  };
  let watcher=exports.createPlanWatcher(input);
  await tick();assert.equal(receipts.size,0,'failed durable snapshot cannot acknowledge any plan file');
  failSave=false;await tick();assert.equal(receipts.size,70);assert.deepEqual(applied,Array.from({length:70},(_,i)=>i+1),'global timestamp order survives reverse filenames and batch boundaries');
  assert.equal(Math.max(...sizes),32);
  watcher.destroy();const reads=sizes.length;watcher=exports.createPlanWatcher(input);await tick();
  assert.equal(sizes.length,reads,'persisted receipts avoid body rereads after watcher recreation');watcher.destroy();
  receipts.clear();folded.clear();applied.length=0;watcher=exports.createPlanWatcher(input);cancelRead=()=>watcher.destroy();
  const scheduled=timers.entries().next().value!;timers.delete(scheduled[0]);scheduled[1]();
  for(let i=0;i<30;i++)await new Promise(resolve=>setImmediate(resolve));
  assert.equal(receipts.size,0);assert.equal(applied.length,0);assert.equal(timers.size,0,'destroy during read prevents delivery and rescheduling');
  const body='  '+ 'x'.repeat(30000)+'  ';
  assert.equal(exports.parseMailFile({id:'large',from:'Builder',body,timestamp:1},'w').content,body,'signed full mail content is never trimmed before archival/verification');
  console.log('Actual swarm watchers: durable plan receipts, disk retry, global ordering, 32-file reads, reload dedupe, destroy cancellation and full signed body preservation passed.');
}
void main().catch(error=>{console.error(error);process.exitCode=1;});
