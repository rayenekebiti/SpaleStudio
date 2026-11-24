const { makeWakeBudgetStub } = require('./wake-budget-stub.cjs');
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const ts = require('typescript');
const file = path.join(process.cwd(), 'src/renderer/lib/swarm/controller.ts');
let source = fs.readFileSync(file,'utf8');
source = source.slice(0,source.indexOf('export const swarmController =')).replace('class SwarmController {','export class SwarmController {');
const compiled = ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
function harness() {
  const noop = () => undefined;
  let allowed = true;
  const policyListeners = new Set();
  const update = (id, patch) => { record = {...record, agents: record.agents.map(a => a.id === id ? {...a, ...patch} : a)}; };
  let record = {workspaceId:'w',rootPath:'D:/scratch',status:'active',agents:[{id:'b',workspaceId:'w',label:'Builder 1',role:'builder',agentType:'codex',status:'idle',scheduling:'parked',sessionId:'tb'}],tasks:[],messages:[]};
  const pastes=[], lifecycleLines=[];
  const budget = makeWakeBudgetStub();
  const deps = {
    wakeBudget: budget,
    useSwarmStore:{getState:()=>({swarms:{w:record},updateAgent:(_w,id,p)=>update(id,p),setAgentStatus:(_w,id,s)=>update(id,{status:s}),setSwarmStatus:noop,setMessageDelivery:noop})},
    useTerminalStore:{getState:()=>({sessions:[{id:'tb'}]})},useToastStore:{getState:()=>({addToast:noop})},
    ownsSwarmTerminal:()=>true,terminalInstances:new Map(), createMenuTailKeeper:()=>({tail:noop,witnessed:()=>true}),createWitnessProbe:()=>({probe:async()=> 'active'}),
    RESOURCE_HANDOFF_PROMPT:'', OPERATOR_LABEL:'@operator', SYSTEM_LABEL:'SYSTEM',
    useResourceStore:{getState:()=>({snapshot:{settings:{}}})}, initialWorkers:()=>[],
    permissionSubscribe:fn=>{policyListeners.add(fn);return ()=>policyListeners.delete(fn);},
    automaticSwarmDeliveryAllowed:()=>allowed,createTerminalExecutionIntent:(kind,text,operatorPrefix)=>({requestId:"fixture-request",kind,text,operatorPrefix}),cancelTerminalExecutionIntent:async()=>{},tryTerminalExecutionIntent:async()=>({ok:true}),
    awaitingPermissionMenu:()=>false,emitSwarmEvent:noop,swarmDebug:noop,
    pasteInstruction:async(id,pid,text,opts)=>{if(opts.canWrite && !opts.canWrite())return 'skipped'; pastes.push(text);return 'written';},
    swarmPaths:()=>({inbox:'inbox'}),joinPath:(...p)=>p.join('/'),listDir:async()=>[{name:'m1.json',isDirectory:false}],isRespawnOnMailEnabled:()=>false
  };
  global.window={spalestudio:{onResourceUpdate:()=>noop}};
  global.document={activeElement:{}};
  const exp={};new Function('require','exports',compiled)(()=>new Proxy({},{get:(_t,k)=>deps[k]??noop}),exp);
  const c=new exp.SwarmController();c.cliGone=async()=>false;c.notifyOnMail=noop;c.continueMission=noop;c.postLifecycleLine=(_w,_type,line)=>lifecycleLines.push(line);
  return {c,deps,budget,pastes,lifecycleLines,get agent(){return record.agents[0];},get record(){return record;},policyListeners,setAllowed:v=>{allowed=v;for(const fn of policyListeners)fn();}};
}
(async()=>{
 const results=[];
 async function run(name,fn){try{await fn();results.push({name,pass:true});}catch(e){results.push({name,pass:false,error:e.message});}}
 await run('held task rechecks revoked delivery after execution admission',async()=>{
   const h=harness();h.deps.tryTerminalExecutionIntent=async()=>{h.setAllowed(false);return {ok:true};};
   h.c.queueHeldPaste('w','b','Read assigned task',undefined,false,undefined,'task');
   await h.c.flushHeldPastes();assert.equal(h.pastes.length,0,'automatic task input must remain held after policy changes during admission');
 });
 await run('unknown unread inbox does not manufacture automatic mail wake',async()=>{
   const h=harness();h.deps.listDir=async()=>{throw new Error('temporary unreadable inbox');};
   await h.c.wakeAgent('w',h.agent,'Read inbox',true,'mail');assert.equal(h.pastes.length,0,'unreadable inbox is not proof of a real unread message');
 });
 await run('queued resident retries retain exact identity and a competing message cannot borrow it',async()=>{
   const h=harness(),requests=[],cancelled=[];let serial=0,admit=false,owner;
   h.deps.createTerminalExecutionIntent=(kind,text,operatorPrefix)=>Object.freeze({requestId:'request-'+(++serial),kind,text,operatorPrefix});
   h.deps.tryTerminalExecutionIntent=async(_id,intent)=>{
     requests.push(intent);owner??=intent;
     if(intent.requestId!==owner.requestId)return {ok:false,reason:'Another message owns this reservation'};
     return {ok:admit,queued:!admit,lease:admit?'exact-lease':undefined};
   };
   h.deps.cancelTerminalExecutionIntent=async(_id,intent)=>{cancelled.push(intent.requestId);};
   assert.equal(await h.c.typeAtAgent(h.agent,'first message',true),'held');
   assert.equal(await h.c.typeAtAgent(h.agent,'first message',true),'held');
   assert.equal(requests[0],requests[1]);
   assert.equal(await h.c.typeAtAgent(h.agent,'second message',true),'held');
   assert.notEqual(requests[2].requestId,owner.requestId);assert.deepEqual(cancelled,[requests[2].requestId]);
   admit=true;h.deps.pasteInstruction=async(_id,_pid,text,options)=>{assert.equal(options.intent,owner);assert.equal(options.lease,'exact-lease');assert.equal(text,owner.text);return 'written';};
   assert.equal(await h.c.typeAtAgent(h.agent,'first message',true),'written');
   assert.equal(cancelled.at(-1),owner.requestId);assert.equal(h.c.residentDeliveryIntents.size,0);
 });
 await run('revoking delivery cancels a queued automatic message by exact identity',async()=>{
   const h=harness(),cancelled=[];h.deps.tryTerminalExecutionIntent=async()=>({ok:false,queued:true});
   h.deps.cancelTerminalExecutionIntent=async(_id,intent)=>cancelled.push(intent.requestId);
   assert.equal(await h.c.typeAtAgent(h.agent,'automatic task',false,undefined,'task'),'held');
   const intent=[...h.c.residentDeliveryIntents.values()][0].intent;h.setAllowed(false);
   assert.deepEqual(cancelled,[intent.requestId]);assert.equal(h.c.residentDeliveryIntents.size,0);assert.equal(h.policyListeners.size,0);
 });
 await run('overlapping same-batch wake requests deliver once',async()=>{
   const h=harness();let release;const gate=new Promise(r=>release=r);h.deps.listDir=async()=>{await gate;return [{name:'m1.json',isDirectory:false}];};
   const one=h.c.wakeAgent('w',h.agent,'Read inbox',true,'mail');const two=h.c.wakeAgent('w',h.agent,'Read inbox',true,'mail');release();await Promise.all([one,two]);
   assert.equal(h.pastes.length,1,'one unread batch should produce exactly one automatic input');
 });
 await run('mail received while yielding stays held in manual mode',async()=>{
   const h=harness();h.setAllowed(false);h.c.mailWakeText=()=> 'Read mail';h.c.yieldBusy.add('b');
   h.c.wakePolicy('w',{type:'message',fromAgentLabel:'Coordinator',toAgentLabel:'Builder 1'});
   h.c.yieldBusy.delete('b');await h.c.flushHeldPastes();assert.equal(h.pastes.length,0,'yield-held non-Operator mail must obey manual mode');
 });
 await run('sessionless parked agent is not launched by peer mail in manual mode',async()=>{
   const h=harness();h.setAllowed(false);h.agent.sessionId=undefined;h.c.mailWakeText=()=> 'Read mail';let launches=0;h.c.launchAgents=async()=>{launches++;};
   h.c.wakePolicy('w',{type:'message',fromAgentLabel:'Coordinator',toAgentLabel:'Builder 1'});
   await Promise.resolve();assert.equal(launches,0,'automatic mail must not request a session launch while manual');
 });

 await run('held automatic input survives a revoke at the final write and delivers once after re-enable',async()=>{
   const h=harness();const paste=h.deps.pasteInstruction;
   h.deps.pasteInstruction=async(...args)=>{h.setAllowed(false);return paste(...args);};
   h.c.queueHeldPaste('w','b','Read assigned task',undefined,false,undefined,'task');
   await h.c.flushHeldPastes();assert.equal(h.pastes.length,0);assert.equal(h.c.heldPastes.get('w').length,1);
   h.deps.pasteInstruction=paste;h.setAllowed(true);await h.c.flushHeldPastes();await h.c.flushHeldPastes();
   assert.deepEqual(h.pastes,['Read assigned task']);assert.equal(h.c.heldPastes.size,0);
 });
 await run('explicit Operator input survives manual policy and a spent automatic budget without collapsing repeated sends',async()=>{
   const h=harness();h.setAllowed(false);h.budget.deny(true);
   for(let i=0;i<2;i++)h.c.queueHeldPaste('w','b','Operator request',undefined,true,undefined,'mail');
   await h.c.flushHeldPastes();assert.deepEqual(h.pastes,['Operator request','Operator request']);
 });
 await run('Operator mail held during yield still delivers in manual mode',async()=>{
   const h=harness();h.setAllowed(false);h.c.mailWakeText=()=> 'Read Operator mail';h.c.yieldBusy.add('b');
   h.c.wakePolicy('w',{id:'operator-1',type:'message',fromAgentLabel:'@operator',toAgentLabel:'Builder 1'});
   h.c.yieldBusy.delete('b');await h.c.flushHeldPastes();assert.deepEqual(h.pastes,['Read Operator mail']);
 });
 await run('peer mail accepted during yield is held if the policy changes before delivery',async()=>{
   const h=harness();h.c.mailWakeText=()=> 'Read peer mail';h.c.yieldBusy.add('b');
   h.c.wakePolicy('w',{id:'peer-1',type:'message',fromAgentLabel:'Coordinator',toAgentLabel:'Builder 1'});
   h.c.yieldBusy.delete('b');h.setAllowed(false);await h.c.flushHeldPastes();assert.equal(h.pastes.length,0);
   h.setAllowed(true);await h.c.flushHeldPastes();assert.deepEqual(h.pastes,['Read peer mail']);
 });
 await run('failed inbox read releases the wake reservation for a later verified batch',async()=>{
   const h=harness();h.deps.listDir=async()=>{throw new Error('unavailable');};
   assert.equal(await h.c.wakeAgent('w',h.agent,'Read inbox',true,'mail'),false);assert.equal(h.c.waking.size,0);
   h.deps.listDir=async()=>[{name:'m1.json',isDirectory:false}];
   assert.equal(await h.c.wakeAgent('w',h.agent,'Read inbox',true,'mail'),true);assert.equal(h.pastes.length,1);
 });
 await run('empty and unchanged inboxes stay quiet; a new batch generates one wake',async()=>{
   const h=harness();h.deps.listDir=async()=>[];
   assert.equal(await h.c.wakeAgent('w',h.agent,'Read inbox',true,'mail'),false);
   h.deps.listDir=async()=>[{name:'m1.json',isDirectory:false}];
   await h.c.wakeAgent('w',h.agent,'Read inbox',true,'mail');await h.c.wakeAgent('w',h.agent,'Read inbox',true,'mail');
   assert.equal(h.pastes.length,1);
   h.deps.listDir=async()=>[{name:'m2.json',isDirectory:false},{name:'m1.json',isDirectory:false}];
   await h.c.wakeAgent('w',h.agent,'Read inbox',true,'mail');assert.equal(h.pastes.length,2);
 });
 await run('unverified inbox does not manufacture a resume prompt or discard an idle nudge',async()=>{
   const h=harness();let clears=0;h.deps.listDir=async()=>{throw new Error('unavailable');};
   h.deps.hasNudge=async()=>true;h.deps.clearNudge=async()=>{clears++;};h.deps.mayNudgeUnprompted=()=>true;
   assert.equal(await h.c.resumeNudgeFor(h.record,h.agent),undefined);
   assert.equal(await h.c.resumeNudgeFor(h.record,h.agent,'Operator supplied continuation'),'Operator supplied continuation');
   h.c.onMonitorStatus('w','b','idle');await new Promise(resolve=>setImmediate(resolve));
   assert.equal(clears,0);assert.equal(h.pastes.length,0);
 });
 await run('revocation during automatic launch aborts its claim and releases policy subscription',async()=>{
   const h=harness();h.agent.sessionId=undefined;let release,signal,starts=0;
   const gate=new Promise(r=>release=r);
   h.c.launchClaimed=async(_w,_s,_scope,_targets,_standby,_epoch,claims)=>{signal=claims.get('b').signal;await gate;if(!signal.aborted)starts++;};
   const launch=h.c.launchAgents('w',['b'],{automaticWhy:'mail'});
   assert.ok(signal);assert.equal(h.policyListeners.size,1);h.setAllowed(false);assert.equal(signal.aborted,true);
   release();await launch;assert.equal(starts,0);assert.equal(h.c.launching.size,0);assert.equal(h.policyListeners.size,0);
   assert.equal(h.agent.status,'idle');
 });
 await run('explicit launch is not revoked by automatic delivery policy',async()=>{
   const h=harness();h.agent.sessionId=undefined;let signal,starts=0;
   h.c.launchClaimed=async(_w,_s,_scope,_targets,_standby,_epoch,claims)=>{signal=claims.get('b').signal;h.setAllowed(false);if(!signal.aborted)starts++;};
   await h.c.launchAgents('w',['b']);assert.equal(starts,1);assert.equal(signal.aborted,false);assert.equal(h.policyListeners.size,0);
 });

 await run('explicit Operator launch of an assigned standby specialist works in manual mode',async()=>{
   const h=harness();h.setAllowed(false);h.agent.status='standby';h.agent.role='verifier';h.agent.sessionId=undefined;
   h.record.tasks.push({id:'assigned-1',title:'Assigned check',ownerAgentLabel:'Builder 1',status:'assigned'});
   let starts=0;h.c.buildPrompt=()=> 'Mission';
   h.c.launchClaimed=async()=>{starts++;h.deps.useSwarmStore.getState().updateAgent('w','b',{status:'running',sessionId:'new-session'});};
   await h.c.launchAgents('w',['b']);assert.equal(starts,1);assert.equal(h.lifecycleLines.length,1);
 });
 await run('revoked standby-start claim preserves standby and does not announce a start',async()=>{
   const h=harness();h.agent.status='standby';h.agent.sessionId=undefined;h.c.buildPrompt=()=> 'Mission';
   h.c.launchClaimed=async()=>{h.setAllowed(false);};
   await h.c.startStandbyAgent('w',h.agent,{fromLabel:'Coordinator'});
   assert.equal(h.agent.status,'standby');assert.equal(h.lifecycleLines.length,0);
 });
 console.log(JSON.stringify(results,null,2));process.exitCode=results.some(r=>!r.pass)?1:0;
})().catch(e=>{console.error(e);process.exitCode=2});
