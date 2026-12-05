import assert from 'node:assert/strict';
import { makeWakeBudgetStub } from './wake-budget-stub.cjs';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { awaitResourceAdmission } from '../src/renderer/lib/resource-client';
import { canRetireCheckpoint, initialWorkers, parseYieldBody } from '../src/renderer/lib/swarm/resource-scheduling';

async function main() {
  let record:any={workspaceId:'w',projectId:'p',rootPath:'D:/scratch',mailSecret:'secret',status:'active',goal:'Test',messages:[],tasks:[],goals:[],supportingKnowledge:[],selectedSkills:[],createdAt:Date.now(),agents:Array.from({length:10},(_,i)=>({id:'a'+i,workspaceId:'w',label:i?'Builder '+i:'Coordinator',role:i?'builder':'coordinator',agentType:'codex',cooperativeHandoff:true,status:'idle',createdAt:Date.now(),lastActivityAt:Date.now(),nativeSessionId:'native-'+i}))};
  const listeners=new Set<()=>void>(),leases=new Set<string>(),queued=new Set<string>();
  const sessions=new Map<string,string>();let sequence=0,peak=0,completed=0;
  const coordinatorInbox=new Set<string>();
  const notify=()=>{for(const fn of [...listeners])fn();};
  const noop=()=>undefined;
  const store={getState:()=>({swarms:{w:record},addMessage:async()=>true,updateAgent:(_w:string,id:string,p:object)=>{record={...record,agents:record.agents.map((a:any)=>a.id===id?{...a,...p}:a)};},setAgentStatus:(_w:string,id:string,status:string)=>{record={...record,agents:record.agents.map((a:any)=>a.id===id?{...a,status}:a)};},setSwarmStatus:(_w:string,status:string)=>{record={...record,status};},upsertSwarm:(r:any)=>{record=r;}})};
  const deps:any={wakeBudget:makeWakeBudgetStub(),useSwarmStore:store,useResourceStore:{getState:()=>({snapshot:{settings:{standbyWorkers:'auto',standbyCount:0}}})},
    useTerminalStore:{getState:()=>({sessions:[...sessions].map(([id])=>({id})),removeSession:(id:string)=>sessions.delete(id)})},
    prepareSwarmHistory:async()=>({}),
    ownsSwarmTerminal:()=>true,
    swarmPaths:()=>({inbox:'inbox'}),joinPath:(...parts:string[])=>parts.join('/'),
    listDir:async()=>[...coordinatorInbox].map(name=>({name,isDirectory:false})),
    useToastStore:{getState:()=>({addToast:(t:string,m:string)=>console.error('toast',t,m)})},
    useSubagentStore:{getState:()=>({clearForWorkspace:noop})},terminalInstances:new Map(),
    automaticSwarmDeliveryAllowed:()=>true,automaticSwarmProgressAllowed:()=>true,loadSwarmPermissions:async()=>{},createMenuTailKeeper:()=>({tail:noop}),createWitnessProbe:()=>({probe:async(sessionId:string)=>record.agents.find((a:any)=>a.sessionId===sessionId)?.scheduling==='parked'?'silent':'active'}),canRetireCheckpoint,parseYieldBody,initialWorkers,
    awaitingPermissionMenu:()=>false,OPERATOR_LABEL:'@operator',SYSTEM_LABEL:'SYSTEM',STANDBY_TEXT:'Waiting for assigned work',
    saveSwarm:async()=>{},mailToken:async()=> 'signed',newBudgetClock:()=>({}),getBudgetMinutes:()=>120,
    getAgentCli:()=>({resumeStrategy:'native-id',resumeTemplate:'resume'}),
    runWithConcurrency:async(items:any[],n:number,fn:any)=>{let index=0;await Promise.all(Array.from({length:Math.min(n,items.length)},async()=>{while(index<items.length)await fn(items[index++]);}));},
    spawnSwarmAgentWithRetry:async(input:any)=>{
      const ticket=await awaitResourceAdmission({id:input.config.resourceNonce,owner:'swarm:w',provider:'codex',priority:'swarm'},input.signal,input.onQueued);
      const sessionId='t'+(++sequence);sessions.set(sessionId,ticket);
      input.onSessionCreated({sessionId,pid:sequence,cwd:'D:/scratch'});
      return {sessionId,pid:sequence,cwd:'D:/scratch',attempts:1};
    },
    stopSwarmAgent:async()=>{throw Error('Yield must not end a CLI');},
    parkTerminalExecution:async(sessionId:string)=>{const ticket=sessions.get(sessionId);if(ticket){leases.delete(ticket);notify();}return {ok:true};},
    pasteInstruction:async(sessionId:string)=>{const ticket=sessions.get(sessionId)!;await awaitResourceAdmission({id:ticket,owner:'swarm:w',provider:'codex',priority:'swarm'});if(sessionId===record.agents[0].sessionId)coordinatorInbox.clear();return 'written';},
    SwarmSpawnError:class SwarmSpawnError extends Error{constructor(message:string,public readonly trust=false,public readonly retryable=true){super(message);this.name='SwarmSpawnError';}},
    emitSwarmEvent:noop, sendSwarmMail:async()=> 'lifecycle-message',
  };
  (globalThis as any).window={spalestudio:{
    onResourceUpdate:(fn:()=>void)=>{listeners.add(fn);return()=>listeners.delete(fn);},
    resourceRequest:async({id}:{id:string})=>{if(leases.has(id)||leases.size<1){leases.add(id);queued.delete(id);peak=Math.max(peak,leases.size);return{status:'admitted',ticket:id,reason:''};}queued.add(id);return{status:'queued',reason:'One safe slot'};},
    resourceCancel:async({id}:{id:string})=>{queued.delete(id);leases.delete(id);notify();},
    resourceSnapshot:async()=>({queue:[...queued],pressure:'green'}),
  }};
  (globalThis as any).document={activeElement:{}};
  let source=readFileSync(new URL('../src/renderer/lib/swarm/controller.ts',import.meta.url),'utf8');
  source=source.slice(0,source.indexOf('export const swarmController =')).replace('class SwarmController {','export class SwarmController {');
  const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  const exports:any={};new Function('require','exports',compiled)(()=>new Proxy({}, {get:(_t,k)=>deps[String(k)]??noop}),exports);
  const controller:any=new exports.SwarmController();
  controller.notifyOnMail=noop;controller.scheduleMemoryKeep=noop;controller.cliGone=async()=>false;controller.prepareMailbox=async()=>true;controller.ensureWatchers=noop;controller.buildPrompt=()=> 'Test handoff';controller.mailWakeText=()=> 'Read durable completion mail';
  const tick=()=>new Promise(resolve=>setTimeout(resolve,0));
  const until=async(test:()=>boolean)=>{for(let i=0;i<200;i++){if(test())return;await tick();}throw Error('Controller progression stalled: '+JSON.stringify({agents:record.agents.map((a:any)=>({id:a.id,status:a.status,scheduling:a.scheduling,sessionId:a.sessionId,launching:controller.launching.has(a.id)})),leases:[...leases],queued:[...queued]}));};
  const park=async(id:string)=>{
    const agent=record.agents.find((a:any)=>a.id===id),at=Date.now()+1;
    controller.stoppedTurns.set(agent.sessionId,at+1);
    await controller.acceptYield('w',{id:'checkpoint-'+id+'-'+at,fromAgentLabel:agent.label,content:JSON.stringify({nonce:agent.resourceNonce,at,checkpoint:'All context and work saved on disk'})});
  };
  await controller.launchAgents('w',record.agents.map((a:any)=>a.id),{lazy:true});
  store.getState().updateAgent('w','a0',{nativeSessionId:'native-0'});
  assert.equal(record.agents.length,10);assert.equal(sessions.size,1);assert.equal(record.agents.filter((a:any)=>a.status==='standby').length,9);
  const workerIds=record.agents.slice(1).map((a:any)=>a.id);
  record.tasks=workerIds.map((id:string)=>({id:'task-'+id,title:'Assigned work '+id,status:'assigned',createdAt:Date.now(),updatedAt:Date.now(),ownerAgentLabel:record.agents.find((a:any)=>a.id===id).label}));
  const workers=Promise.all(workerIds.map((id:string)=>controller.startStandbyAgent('w',record.agents.find((a:any)=>a.id===id),{taskId:'task-'+id,taskTitle:'Assigned work '+id})));
  await until(()=>queued.size>0);
  assert.equal(controller.launching.has('a0'),false,'coordinator can yield while worker launch claims are queued');
  await park('a0');assert.equal(record.agents[0].scheduling,'parked');
  const pendingWorkers=new Set(workerIds);
  for(let turn=0;turn<workerIds.length;turn++){
    const admittedWorker=()=>record.agents.find((a:any)=>pendingWorkers.has(a.id)&&!!a.sessionId&&!controller.launching.has(a.id)&&leases.has(sessions.get(a.sessionId)!));
    await until(()=>!!admittedWorker());
    const id=admittedWorker().id;
    pendingWorkers.delete(id);
    completed++;
    coordinatorInbox.add('done-'+id+'.json');
    await controller.handleMail('w',{id:'done-'+id,type:'worker_done',fromAgentLabel:record.agents.find((a:any)=>a.id===id).label,toAgentLabel:'Coordinator',content:'Work verified and committed',timestamp:Date.now()});
    await until(()=>queued.size>0);
    await park(id);
    await tick();
    const coord=record.agents[0];
    if(coord.sessionId && leases.has(sessions.get(coord.sessionId)!)){await until(()=>!controller.waking.has('a0'));await controller.handleMail('w',{id:'dispatch-'+id,type:'message',fromAgentLabel:'Coordinator',toAgentLabel:'@operator',content:'Reviewed completion and dispatched the next task',timestamp:Date.now()});if(queued.size)await park('a0');}
  }
  await workers;await until(()=>!!record.agents[0].sessionId && leases.has(sessions.get(record.agents[0].sessionId)!));
  assert.equal(completed,9);assert.equal(peak,1);assert.equal(record.agents.length,10);
  assert.equal(record.agents[0].nativeSessionId,'native-0');
  assert.ok(record.agents.slice(1).every((a:any)=>a.scheduling==='parked'));
  assert.equal(coordinatorInbox.size,0,'the admitted coordinator consumed its completion inbox');
  assert.equal(listeners.size,0);assert.equal(sessions.size,10,'all ten original CLIs are retained');assert.equal(sequence,10,'no coordinator respawns');
  console.log('Actual controller: 10 logical agents, 1 execution slot, lazy assignment, fresh durable checkpoint parking, automatic completion wake, native context retention, and no duplicate sessions passed.');
}
void main().catch(error=>{console.error(error);process.exitCode=1;});
