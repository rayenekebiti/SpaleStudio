import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { canRetireCheckpoint, parseYieldBody } from '../src/renderer/lib/swarm/resource-scheduling';
import { isTurnBoundary } from '../src/renderer/lib/swarm/menu-tail';
import { ownsSwarmTerminal } from '../src/renderer/lib/swarm/session-continuity';

async function main() {
  let focused=false,permission=false,diskFails=false,changedDuringSave=false;
  let saves=0,stops=0,parks=0,retiredMenuTails=0,pastes=0,providerClears=0;
  let record:any;
  const reset=()=>{record={workspaceId:'w',rootPath:'D:/scratch',agents:[{id:'a',workspaceId:'w',label:'Coordinator',role:'coordinator',agentType:'codex',historyKey:'history-a',sessionId:'t1',pid:42,status:'idle',signedMail:true,cooperativeHandoff:true,resourceNonce:'abcdefghijklmnop',startedAt:1,nativeSessionId:'native-thread'}],messages:[],tasks:[],goals:[]};};
  reset();
  const store={getState:()=>({swarms:{w:record},updateAgent:(_w:string,id:string,patch:object)=>{record={...record,agents:record.agents.map((a:any)=>a.id===id?{...a,...patch}:a)};}})};
  const noop=()=>undefined;
  const deps:Record<string,unknown>={
    useSwarmStore:store,
    OPERATOR_LABEL:'@operator',SYSTEM_LABEL:'SYSTEM',
    useTerminalStore:{getState:()=>({removeSession:noop,sessions:record.agents.filter((a:any)=>a.sessionId).map((a:any)=>({id:a.sessionId,workspaceId:a.workspaceId,cliId:a.agentType,historyKey:a.historyKey}))})},
    ownsSwarmTerminal,
    useSubagentStore:{getState:()=>({clearForWorkspace:noop})},
    terminalInstances:new Map([['t1',{element:{contains:()=>focused}}]]),
    automaticSwarmDeliveryAllowed:()=>true,automaticSwarmProgressAllowed:()=>true,loadSwarmPermissions:async()=>{},createMenuTailKeeper:()=>({tail:noop,retire:()=>{retiredMenuTails++;}}),createWitnessProbe:()=>({probe:async()=> 'active'}),isTurnBoundary,
    canRetireCheckpoint,parseYieldBody,
    createTerminalExecutionIntent:(kind,text,operatorPrefix)=>({requestId:"fixture-request",kind,text,operatorPrefix}),cancelTerminalExecutionIntent:async()=>{},
    tryTerminalExecutionIntent:async()=>({ok:true}),pasteInstruction:async()=>{pastes++;return 'written';},
    parkTerminalExecution:async()=>{parks++;return {ok:true};},hasNudge:async()=>false,
    awaitingPermissionMenu:()=>permission,
    saveSwarm:async()=>{saves++;if(diskFails)throw new Error('simulated full disk');if(changedDuringSave)record.agents[0].resourceNonce='changed-during-write';},
    stopSwarmAgent:async()=>{stops++;},
  };
  (globalThis as any).window={spalestudio:{}};
  (globalThis as any).document={activeElement:{}};
  let source=readFileSync(new URL('../src/renderer/lib/swarm/controller.ts',import.meta.url),'utf8');
  source=source.slice(0,source.indexOf('export const swarmController ='));
  source=source.replace('class SwarmController {','export class SwarmController {');
  const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  const exports:any={};
  new Function('require','exports',compiled)(()=>new Proxy({}, {get:(_target,name)=>deps[String(name)]??noop}),exports);
  const controller:any=new exports.SwarmController();
  const message=()=>({id:'m',fromAgentLabel:'Coordinator',content:JSON.stringify({nonce:'abcdefghijklmnop',checkpoint:'Plan saved; Builder can start',at:100})});
  await controller.acceptYield('w',message());assert.equal(parks,0,'explicit checkpoint alone cannot stop an active turn');
  controller.stoppedTurns.set('t1',90);await controller.acceptYield('w',message());assert.equal(parks,0,'old Stop cannot authorize a new handoff');
  controller.stoppedTurns.set('t1',110);
  record.agents[0].cooperativeHandoff=undefined;await controller.acceptYield('w',message());assert.equal(parks,0,'unknown provider capability keeps its execution pinned');record.agents[0].cooperativeHandoff=true;
  focused=true;await controller.acceptYield('w',message());assert.equal(parks,0,'focused user terminal is pinned');focused=false;
  permission=true;await controller.acceptYield('w',message());assert.equal(parks,0,'permission menu is pinned');permission=false;
  controller.watchOnly.add('w');await controller.acceptYield('w',message());assert.equal(parks,0,'renderer adoption remains read-only');controller.watchOnly.clear();
  diskFails=true;await controller.acceptYield('w',message());assert.equal(parks,0,'failed persistence never releases context');diskFails=false;
  changedDuringSave=true;await controller.acceptYield('w',message());assert.equal(parks,0,'session changes while saving invalidate retirement');changedDuringSave=false;reset();
  await controller.acceptYield('w',message());assert.equal(parks,1);assert.equal(record.agents[0].scheduling,'parked');
  assert.equal(record.agents[0].nativeSessionId,'native-thread');assert.equal(record.agents[0].resourceCheckpoint,'Plan saved; Builder can start');
  assert.equal(record.agents[0].sessionId,'t1','the same CLI stays alive after yielding');assert.ok(saves>=1);
  reset();record.agents[0].signedMail=false;await controller.acceptYield('w',message());assert.equal(parks,1,'unsigned legacy sender cannot retire a process');
  reset();record.agents[0]={...record.agents[0],scheduling:'parked',sessionId:undefined};
  const relaunches:any[]=[];
  controller.launchAgents=async(...args:any[])=>{relaunches.push(args);};
  controller.mailWakeText=()=> 'Read the durable inbox and saved plan';
  controller.wakePolicy('w',{type:'worker_done',fromAgentLabel:'Builder',toAgentLabel:'Coordinator'});
  assert.equal(relaunches.length,1,'completed worker wakes parked coordinator');
  assert.equal(relaunches[0][2].resumeSessions,true,'wake requests genuine provider resume when available');
  controller.halted.add('w');
  controller.wakePolicy('w',{type:'worker_done',fromAgentLabel:'Builder',toAgentLabel:'Coordinator'});
  assert.equal(relaunches.length,1,'workspace stop prevents mailbox respawn');
  controller.halted.clear();
  reset();record.agents[0].agentType='opencode';record.agents[0].nativeSessionId='known-root';
  controller.stoppedTurns.clear();controller.yieldCheckpoints.clear();
  await controller.acceptYield('w',message());
  for(const session_id of [undefined,'opencode:t1.signature','child-session']) {
    controller.onHookEvent('t1.signature',{hook_event_name:'Stop',session_id});
    await controller.tryYield('w','a');
    assert.equal(parks,1,'legacy, missing and child Stop never retire the active root');
    assert.equal(record.agents[0].nativeSessionId,'known-root','child Stop cannot replace the provider resume ID');
    assert.equal(controller.stoppedTurns.has('t1'),false);
    assert.equal(retiredMenuTails,0,'unproven Stop must not clear a permission witness');
  }
  controller.onHookEvent('t1.signature',{hook_event_name:'Stop',session_id:'known-root'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(parks,2,'known-root Stop still passes the existing signed checkpoint and durable-save guards');
  assert.equal(record.agents[0].scheduling,'parked');
  assert.equal(retiredMenuTails,1);
  assert.equal(stops,0,'task completion and explicit yield never terminate a resident CLI');
  reset();record.agents[0].providerState='rate-limited';record.agents[0].providerReason='Provider quota exhausted';record.agents[0].currentTaskId='task';
  controller.monitor={clearProviderStateBySession:()=>{providerClears++;},isTracked:()=>true};
  assert.equal(await controller.wakeAgent('w',record.agents[0],'Automatic wake'),false);
  await controller.onHeartbeatStale('w','a');
  controller.wakePolicy('w',{type:'worker_done',fromAgentLabel:'Builder',toAgentLabel:'Coordinator'});
  assert.equal(await controller.typeAtAgent(record.agents[0],'Held automatic mail'), 'held');
  assert.equal(pastes,0,'provider limits block all automatic input and heartbeat strikes');
  assert.equal(record.agents[0].providerState,'rate-limited');
  assert.equal(await controller.typeAtAgent(record.agents[0],'Explicit operator retry',true), 'written');
  assert.equal(pastes,1);assert.equal(providerClears,1);assert.equal(record.agents[0].providerState,null);
  const statusEvidence: unknown[][]=[];
  controller.monitor.reportStatusBySession=(...args:unknown[])=>statusEvidence.push(args);
  controller.onStatusFile('w','Coordinator','running','','',1788870020337);
  controller.onStatusFile('w','Coordinator','idle','','',1788870030000);
  assert.deepEqual(statusEvidence,[['t1','running',1788870020337],['t1','idle',1788870030000]],'status files preserve their evidence clock instead of refreshing stale running claims');
  const boundaries:string[]=[];
  controller.monitor={clearProviderStateBySession:()=>boundaries.push('clear'),reportStatusBySession:()=>boundaries.push('status'),isTracked:()=>true};
  for(const event of [{hook_event_name:'SessionStart',session_id:'native-thread'},{hook_event_name:'UserPromptSubmit',session_id:'native-thread',parent_session_id:'parent'}]) controller.onHookEvent('t1.signature',event);
  assert.equal(boundaries.includes('clear'),false,'session startup and child prompts cannot clear a provider block');
  record.agents[0].providerState='rate-limited';boundaries.length=0;
  controller.onHookEvent('t1.signature',{hook_event_name:'UserPromptSubmit',session_id:'native-thread'});
  assert.deepEqual(boundaries,['clear','status'],'real direct-terminal user input clears the provider block before running is reported');
  assert.equal(record.agents[0].providerState,null);

  console.log('Actual swarm controller handoff: durable write, Stop freshness, focus/menu protection, watch-only, unknown capability, write/session races and retained native sessions passed.');
}
void main().catch(error=>{console.error(error);process.exitCode=1;});
