import assert from 'node:assert/strict';
import { canRetireCheckpoint, initialWorkers, parseYieldBody } from '../src/renderer/lib/swarm/resource-scheduling';
import { awaitResourceAdmission } from '../src/renderer/lib/resource-client';

const checkpoint={nonce:'abcdefghijklmnop',sessionId:'t1',messageId:'m1',at:100,body:'Plan and handoff saved'};
const ready={checkpoint,nonce:checkpoint.nonce,sessionId:'t1',turnStoppedAt:110,focused:false,promptOpen:false,cancelled:false,persisted:true};
assert.equal(canRetireCheckpoint(ready),true);
for(const change of [{persisted:false},{focused:true},{promptOpen:true},{cancelled:true},{turnStoppedAt:90},{sessionId:'t2'},{nonce:'freshlaunchnonce'},{lastInteractionAt:120}]) {
  assert.equal(canRetireCheckpoint({...ready,...change}),false,JSON.stringify(change));
}
assert.equal(canRetireCheckpoint({...ready,checkpoint:undefined}),false,'worker_done without explicit checkpoint never retires');
assert.equal(parseYieldBody(JSON.stringify({nonce:checkpoint.nonce,checkpoint:'saved',at:100}))?.checkpoint,'saved');
assert.equal(parseYieldBody('worker_done'),null);
assert.deepEqual(initialWorkers([{id:'b',role:'builder'},{id:'r',role:'reviewer'}]),['b']);
assert.deepEqual(initialWorkers([{id:'c',role:'coordinator'},{id:'b',role:'builder'}]),['c']);
assert.deepEqual(initialWorkers([{id:'c',role:'coordinator'},{id:'s',role:'scout'},{id:'r',role:'reviewer'},{id:'v',role:'verifier'}]),['c']);

async function queueScenario(limit:number):Promise<void> {
  const listeners=new Set<()=>void>();
  const live=new Set<string>();
  const queued=new Set<string>();
  let peak=0,completed=0,pressure=false;
  const changed=()=>{for(const listener of [...listeners]) listener();};
  (globalThis as unknown as {window:unknown}).window={spalestudio:{
    onResourceUpdate:(cb:()=>void)=>{listeners.add(cb);return()=>listeners.delete(cb);},
    resourceRequest:async ({id}:{id:string})=>{
      if(!pressure && (live.has(id)||live.size<limit)) {
        live.add(id);queued.delete(id);peak=Math.max(peak,live.size);
        return {status:'admitted',ticket:id,reason:''};
      }
      queued.add(id); return {status:'queued',reason:pressure?'Commit reserve':'All safe slots busy'};
    },
    resourceCancel:async ({id}:{id?:string})=>{if(id){queued.delete(id);live.delete(id);}changed();},
  }};
  pressure=true;
  const jobs=Array.from({length:10},(_,i)=>(async()=>{
    const ticket=await awaitResourceAdmission({id:String(i),owner:'swarm:test',provider:'codex',priority:'swarm'});
    await new Promise(resolve=>setTimeout(resolve,1));
    completed++;live.delete(ticket);changed();
  })());
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.equal(live.size,0,'high commit queues despite nominal slot count');
  assert.equal(queued.size,10);
  pressure=false;changed();await Promise.all(jobs);
  assert.equal(completed,10);assert.equal(peak,limit);assert.equal(listeners.size,0);
  const abort=new AbortController();pressure=true;
  const cancelled=awaitResourceAdmission({id:'cancel',owner:'swarm:old-project',provider:'claude',priority:'swarm'},abort.signal);
  abort.abort();await assert.rejects(cancelled,/cancelled/i);assert.equal(queued.size,0);
}
void (async()=>{await queueScenario(1);await queueScenario(3);
console.log('Resource swarm: fresh handoff, durability, focus, pressure, 10 logical / 1 and 3 running, completion drain, cancellation passed.');})().catch(error=>{console.error(error);process.exitCode=1;});
