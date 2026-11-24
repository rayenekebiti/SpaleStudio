const fs = require('fs'), path = require('path'), assert = require('assert/strict');
const repo = path.resolve(__dirname, '..'), ts = require(path.join(repo, 'node_modules/typescript'));
const crypto = require('crypto').webcrypto;
function load(file, dependencies = {}, meta = { env: {} }) {
  const source = fs.readFileSync(path.join(repo, file), 'utf8').replaceAll('import.meta', '__meta');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const exports = {};
  new Function('require', 'exports', 'crypto', '__meta', code)(id => dependencies[id] || (() => { throw new Error('Unexpected dependency ' + id); })(), exports, crypto, meta);
  return exports;
}
const stop = load('src/renderer/lib/swarm/terminal-operator-stop.ts');
const continuity = load('src/renderer/lib/swarm/session-continuity.ts');
const storage = new Map(); global.sessionStorage = { getItem: k => storage.get(k) ?? null, setItem: (k,v) => storage.set(k,v), removeItem: k => storage.delete(k) };
const resourceInput = load('src/renderer/lib/resource-client.ts');
const insertOwner = load('src/renderer/lib/automation-terminal-insert-owner.ts');
const input = load('src/renderer/lib/agent-session-input.ts', {'./resource-client':resourceInput,'./automation-terminal-insert-owner':insertOwner});
let serial = 0, checks = 0;
async function check(name, fn) { await fn(); checks++; console.log('PASS ' + name); }
const tick = () => new Promise(r => setTimeout(r, 0));
function fixture() {
 const n = ++serial, context = { workspaceId:'w'+n, swarmCreatedAt:10, agentId:'a', projectId:'p' };
 const agent = { id:'a', workspaceId:context.workspaceId, label:'Builder 1', agentType:'codex', status:'done', historyKey:'key'+n, archiveId:'old'+n, createdAt:20 };
 const swarm = { workspaceId:context.workspaceId, createdAt:10, projectId:'p', rootPath:'C:/fixture', agents:[agent], status:'completed' };
 const state = { swarms:{[context.workspaceId]:swarm}, hydratedFor:'p' }, terminalState = {sessions:[]};
 const old = {id:'swarm-archive:'+JSON.stringify([context.workspaceId,10,'a',agent.archiveId]), archiveId:agent.archiveId, historyKey:agent.historyKey, workspaceId:context.workspaceId, cliId:'codex', type:'agent', isActive:false};
 const live = {id:'t'+n, archiveId:'new'+n, historyKey:agent.historyKey, workspaceId:context.workspaceId, cliId:'codex', type:'agent', isActive:true, pid:100+n};
 let resumes=0, changes=0, writes=[], mails=[], resume, ready=true, failWrite=false; const newLines=new Set();
 const acknowledged = new Set();
 global.window = {spalestudio:{terminalContinuation:async()=>({historyKey:agent.historyKey,archiveIds:[old.archiveId,live.archiveId],latestArchiveId:live.archiveId,provider:'codex',nativeSessionId:'native',resumeStatus:'verified'})}};
 const bridge = load('src/renderer/lib/swarm/terminal-operator.ts',{
  '../agent-session-input':input,'../../stores/swarm-store':{useSwarmStore:{getState:()=>state}},'../../stores/terminal-store':{useTerminalStore:{getState:()=>terminalState}},
  './terminal-operator-stop':stop, './session-continuity':continuity,'./prompts':{hookInjectsInbox:type=>type==='claude'},
  './controller':{swarmController:{resumeTerminalForOperator:async(...args)=>{resumes++;return resume(...args);},sendOperatorMessage:async(...args)=>{mails.push(args);return [{label:agent.label,state:'inbox'}];},startedOnNewLine:id=>newLines.has(id)}}
 });
 const ports = terminal => ({current:()=>terminal, archiveId:()=>terminal.archiveId, provider:()=>terminal.cliId, parserReady:()=>ready, parsed:async()=>{}, parsedSequence:()=>7,
  screen:()=> 'Ready', awaitingPrompt:()=>false, list:async()=>terminalState.sessions, hasChildren:async()=>true,
  write:async(...args)=>{writes.push(args);if(failWrite){acknowledged.add(args[3]);throw new Error('ACK lost');}acknowledged.add(args[3]);return{ok:true};}});
 const draft=bridge.swarmTerminalDraft(context);let off=bridge.registerSwarmTerminalInput(context,old.id,ports(old),()=>changes++);
 const adopt=()=>{agent.sessionId=live.id;agent.archiveId=live.archiveId;agent.status='idle';terminalState.sessions=[live];off();off=bridge.registerSwarmTerminalInput(context,live.id,ports(live),()=>changes++);return live;};
 resume=async()=>adopt();
 return {context,agent,swarm,state,terminalState,old,live,bridge,draft,ports,adopt,off:()=>off(),setResume:r=>resume=r,setReady:r=>ready=r,setFailWrite:r=>failWrite=r,newLines,
  writes,mails,acknowledged,get resumes(){return resumes;},get changes(){return changes;}};
}
(async()=>{
 await check('a hot reload keeps the mounted owner draft and clears that same object on send',async()=>{
  const f=fixture();f.adopt();let dispose;const data={},meta={env:{},hot:{data,dispose:fn=>dispose=fn}};
  const deps={'../agent-session-input':input,'../../stores/swarm-store':{useSwarmStore:{getState:()=>f.state}},'../../stores/terminal-store':{useTerminalStore:{getState:()=>f.terminalState}},'./terminal-operator-stop':stop,'./session-continuity':continuity,'./prompts':{hookInjectsInbox:()=>false},'./controller':{swarmController:{}}};
  let module=load('src/renderer/lib/swarm/terminal-operator.ts',deps,meta);const displayed=module.swarmTerminalDraft(f.context);
  displayed.text='survive hot reload';module.registerSwarmTerminalInput(f.context,f.live.id,f.ports(f.live),()=>{});
  dispose(data);module=load('src/renderer/lib/swarm/terminal-operator.ts',deps,meta);
  assert.equal(module.swarmTerminalDraft(f.context),displayed);assert.equal(displayed.text,'survive hot reload');
  await module.submitSwarmTerminalInput(f.context);assert.equal(f.writes.length,1);assert.equal(displayed.text,'');
  dispose(data);module=load('src/renderer/lib/swarm/terminal-operator.ts',deps,meta);assert.equal(module.swarmTerminalDraft(f.context).text,'');
 });
 await check('Claude Operator text sends directly once, creates no Swarm mail and clears on native acknowledgement',async()=>{
  const f=fixture();f.adopt();f.agent.agentType=f.live.cliId='claude';f.agent.status='running';
  f.draft.text='direct during the turn';await Promise.all([f.bridge.submitSwarmTerminalInput(f.context),f.bridge.submitSwarmTerminalInput(f.context)]);
  assert.equal(f.mails.length,0);assert.equal(f.writes.length,1);assert.equal(f.writes[0][2],'[Operator -> Builder 1]: direct during the turn');assert.equal(f.draft.text,'');
  f.off();f.bridge.registerSwarmTerminalInput(f.context,f.live.id,f.ports(f.live),()=>{});assert.equal(f.bridge.swarmTerminalDraft(f.context).text,'');
  f.draft.text='/compact';await f.bridge.submitSwarmTerminalInput(f.context);assert.equal(f.mails.length,0);assert.equal(f.writes[1][2],'/compact');
 });
 await check('pending and acknowledged delivery repaint the current mount without restoring the sent draft',async()=>{
  const f=fixture();f.adopt();f.off();let release,entered;const ready=new Promise(r=>entered=r),gate=new Promise(r=>release=r);
  const ports=f.ports(f.live),write=ports.write;ports.write=async(...args)=>{entered();await gate;return write(...args);};
  f.bridge.registerSwarmTerminalInput(f.context,f.live.id,ports,()=>{});
  const states=[];const off=input.subscribeStudioTerminalDraft(f.draft,()=>states.push({text:f.draft.text,status:f.draft.status,sending:f.draft.sending}));
  f.draft.text='confirm once';const pending=f.bridge.submitSwarmTerminalInput(f.context);await ready;
  assert.ok(states.some(s=>s.sending&&s.text==='confirm once'&&s.status==='Sending...'));assert.equal(f.writes.length,0);
  off();const remounted=[];input.subscribeStudioTerminalDraft(f.draft,()=>remounted.push({...f.draft}));
  assert.equal(f.bridge.swarmTerminalDraft(f.context).text,'confirm once');release();await pending;
  assert.ok(remounted.some(s=>!s.sending&&s.text===''&&s.status==='Sent as Operator.'));assert.equal(f.writes.length,1);
  await f.bridge.submitSwarmTerminalInput(f.context);assert.equal(f.writes.length,1);assert.equal(f.draft.text,'');
 });
 await check('composer detection distinguishes idle placeholders, attachments and wrapped drafts',async()=>{
  const term=(lines,x,dim=false)=>({buffer:{active:{baseY:0,cursorY:lines.length-1,cursorX:x,getLine:i=>{const line=lines[i];return line===undefined?undefined:{getCell:()=>({isDim:()=>dim}),isWrapped:typeof line==='object',translateToString:()=>typeof line==='object'?line.text:line};}}}});
  for(const line of ['> ','❯ ','› Ask Codex to do anything','> Try "fix this"','┃ Ask anything...'])assert.equal(input.terminalComposerHasDraft(term([line],2)),false,line);
  for(const line of ['› already typed','❯ [Image #1]','┃ existing input'])assert.equal(input.terminalComposerHasDraft(term([line],line.length)),true,line);
  assert.equal(input.terminalComposerHasDraft(term(['› Ask Codex to do anything'],7)),true,'typed placeholder words are a draft');
  assert.equal(input.terminalComposerHasDraft(term(['\u203a Ask Codex to do anything   \u2808    \u2801 \u2880'],2)),false,'Codex animated placeholder is empty');
  assert.equal(input.terminalComposerHasDraft(term(['\u203a\u2801Ask Codex to do anything\u2880'],2,true)),false,'recorded leading shimmer is an empty dim placeholder');
  assert.equal(input.terminalComposerHasDraft(term(['\u203a\u2801Ask Codex to do anything'],2)),true,'un-styled braille text at Home stays protected');
  assert.equal(input.terminalComposerHasDraft(term(['\u203a\u2801Ask Codex to do anything real draft'],2,true)),true,'leading shimmer never hides extra text');
  assert.equal(input.terminalComposerHasDraft(term(['\u203a Ask Codex to do anything actual text \u2808'],2)),true,'real text after a placeholder stays protected');
  assert.equal(input.terminalComposerHasDraft(term(['\u203a [Pasted Content 3251 chars] \u2808'],2)),true,'native pasted content stays protected');
  assert.equal(input.terminalComposerHasDraft(term(['› a long draft',{text:'on the next row'}],15)),true);
  assert.equal(input.terminalComposerHasDraft(term(['› old sent prompt','Working on the task'],0)),false,'scrollback is not the active composer');
 });
 await check('idle TUI repaint refreshes the screen and sends once without another Enter',async()=>{
  const f=fixture();f.adopt();f.off();const ports=f.ports(f.live);let parsed=0,attempts=[];
  ports.parsed=async()=>{parsed++;};ports.parsedSequence=()=>parsed;
  const write=ports.write;ports.write=async(...args)=>{attempts.push(args);if(attempts.length===1)throw new Error('The terminal changed before delivery. Review its latest output and retry; your draft was kept.');return write(...args);};
  f.bridge.registerSwarmTerminalInput(f.context,f.live.id,ports,()=>{});f.draft.text='/fast';await f.bridge.submitSwarmTerminalInput(f.context);
  assert.equal(parsed,2);assert.equal(attempts.length,2);assert.equal(attempts[0][3],attempts[1][3]);assert.equal(attempts[1][4],2);
  assert.equal(f.writes.length,1);assert.equal(f.writes[0][2],'/fast');assert.equal(f.draft.text,'');assert.doesNotMatch(f.draft.status,/Held/);
  f.off();f.bridge.registerSwarmTerminalInput(f.context,f.live.id,ports,()=>{});assert.equal(f.bridge.swarmTerminalDraft(f.context).text,'','sent draft stays empty after remount');
 });
 await check('a permission menu arriving during repaint is never answered by the retried message',async()=>{
  const f=fixture();f.adopt();f.off();const ports=f.ports(f.live);let parsed=0,attempts=0;
  ports.parsed=async()=>{parsed++;};ports.awaitingPrompt=()=>parsed>1;
  ports.write=async()=>{attempts++;throw new Error('GUI_WITNESS_STALE: Refresh the parsed terminal screen before delivery.');};
  f.bridge.registerSwarmTerminalInput(f.context,f.live.id,ports,()=>{});f.draft.text='keep me';await f.bridge.submitSwarmTerminalInput(f.context);
  assert.equal(parsed,2);assert.equal(attempts,1);assert.equal(f.draft.text,'keep me');assert.match(f.draft.status,/choice or permission/);
 });
 await check('a replaced session during refresh keeps its draft without retrying into the replacement',async()=>{
  const f=fixture();f.adopt();f.off();const ports=f.ports(f.live);let attempts=0;
  ports.write=async()=>{attempts++;f.live.pid++;throw new Error('GUI_WITNESS_STALE: refresh');};
  f.bridge.registerSwarmTerminalInput(f.context,f.live.id,ports,()=>{});f.draft.text='held for identity';await f.bridge.submitSwarmTerminalInput(f.context);
  assert.equal(attempts,1);assert.equal(f.draft.text,'held for identity');
 });
 await check('continuous repaint retries are bounded and uncertain ACK failures are not retried',async()=>{
  const f=fixture();f.adopt();f.off();const ports=f.ports(f.live);let attempts=0;
  ports.write=async()=>{attempts++;throw new Error('GUI_WITNESS_STALE: refresh');};
  f.bridge.registerSwarmTerminalInput(f.context,f.live.id,ports,()=>{});f.draft.text='keep on busy screen';await f.bridge.submitSwarmTerminalInput(f.context);
  assert.equal(attempts,5);assert.equal(f.draft.text,'keep on busy screen');assert.doesNotMatch(f.draft.status,/GUI_WITNESS_STALE|terminal changed before delivery/);
  ports.write=async()=>{attempts++;throw new Error('ACK lost');};await f.bridge.submitSwarmTerminalInput(f.context);
  assert.equal(attempts,6);assert.match(f.draft.status,/ACK lost/);
 });
 await check('a parked Operator send waits for execution admission and clears only after delivery',async()=>{
  const f=fixture();f.adopt();f.off();f.agent.scheduling='parked';const ports=f.ports(f.live);
  const resource=load('src/renderer/lib/resource-client.ts');let admitted=false,changed,queued;
  const queuedSignal=new Promise(resolve=>queued=resolve);
  Object.assign(window.spalestudio,{terminalExecutionRequest:async()=>({ok:admitted,queued:!admitted,lease:admitted?"fixture-lease":undefined}),onResourceUpdate:cb=>{changed=cb;return()=>{};},onTerminalExit:()=>()=>{},terminalExecutionCancel:async()=>({ok:true})});
  ports.admit=(intent,canContinue)=>resource.awaitTerminalExecutionIntent(f.live.id,intent,undefined,()=>{f.draft.status='Queued until its slot is granted.';queued();},canContinue);
  f.bridge.registerSwarmTerminalInput(f.context,f.live.id,ports,()=>{});f.draft.text='resume my work';
  const pending=f.bridge.submitSwarmTerminalInput(f.context);await queuedSignal;
  assert.equal(f.writes.length,0);assert.equal(f.draft.text,'resume my work');assert.match(f.draft.status,/Queued until/);
  admitted=true;changed();await pending;assert.equal(f.writes.length,1);assert.equal(f.draft.text,'');
 });
 await check('Stop during execution admission cancels the queued Operator message',async()=>{
  const f=fixture();f.adopt();f.off();const ports=f.ports(f.live),resource=load('src/renderer/lib/resource-client.ts');let changed,queued,cancellations=0;
  const queuedSignal=new Promise(resolve=>queued=resolve);
  Object.assign(window.spalestudio,{terminalExecutionRequest:async()=>({ok:false,queued:true}),onResourceUpdate:cb=>{changed=cb;return()=>{};},onTerminalExit:()=>()=>{},terminalExecutionCancel:async()=>{cancellations++;return{ok:true};}});
  ports.admit=(intent,canContinue)=>resource.awaitTerminalExecutionIntent(f.live.id,intent,undefined,()=>queued(),canContinue);
  f.bridge.registerSwarmTerminalInput(f.context,f.live.id,ports,()=>{});f.draft.text='keep after Stop';
  const pending=f.bridge.submitSwarmTerminalInput(f.context);await queuedSignal;stop.cancelSwarmTerminalInputs(f.context,['a']);changed();await pending;
  assert.equal(f.writes.length,0);assert.equal(cancellations,1);assert.equal(f.draft.text,'keep after Stop');
 });
 await check('first configured shell-launched Swarm CLI accepts explicit Operator send',async()=>{
  const f=fixture();f.adopt();
  const runtime=load('src/renderer/lib/terminal-runtime-state.ts',{'../../shared/constants':{RANDOM_AGENT_NAMES:['Juno','Kira']}});
  Object.assign(f.live,runtime.reconcileTerminalRuntime({...f.live,type:'terminal',name:'Builder 1',resourceProvider:'codex',resourceOwner:'swarm:'+f.context.workspaceId},{id:f.live.id,archiveId:f.live.archiveId,state:'agent',cliId:'codex',processId:'42:100'}));
  f.draft.text='keep this Operator message';await f.bridge.submitSwarmTerminalInput(f.context);
  assert.equal(f.writes.length,1,'visible configured terminal must remain owned after its first process observation');assert.equal(f.resumes,0);assert.equal(f.draft.text,'');
 });
 await check('archive registration and editing are inert and owner draft survives remount',async()=>{const f=fixture();f.draft.text='one';f.off();f.bridge.registerSwarmTerminalInput(f.context,f.old.id,f.ports(f.old),()=>{});assert.equal(f.bridge.swarmTerminalDraft(f.context),f.draft);await tick();assert.equal(f.resumes,0);assert.equal(f.writes.length,0);});
 await check('one explicit submit crosses archive/live remount and sends exactly one Operator message',async()=>{const f=fixture();f.draft.text='keep exact message';f.draft.archiveId=f.old.archiveId;f.setResume(async()=>{await tick();f.setReady(false);const t=f.adopt();setTimeout(()=>f.setReady(true),20);return t;});await Promise.all([f.bridge.submitSwarmTerminalInput(f.context),f.bridge.submitSwarmTerminalInput(f.context)]);assert.equal(f.resumes,1);assert.equal(f.writes.length,1);assert.equal(f.writes[0][2],'[Operator -> Builder 1]: keep exact message');assert.equal(f.writes[0][5],'[Operator -> Builder 1]: ');assert.equal(f.draft.text,'');assert.equal(f.draft.archiveId,f.live.archiveId);assert.ok(f.changes>0);});
 await check('missing verified continuation keeps draft and never writes',async()=>{const f=fixture();f.draft.text='held';f.setResume(async()=>{throw new Error('missing verified history');});await f.bridge.submitSwarmTerminalInput(f.context);assert.equal(f.draft.text,'held');assert.match(f.draft.status,/missing verified/);assert.equal(f.writes.length,0);});
 await check('editing while a resume is pending cancels automatic send',async()=>{const f=fixture();f.draft.text='first';f.setResume(async()=>{f.draft.text='edited';return f.adopt();});await f.bridge.submitSwarmTerminalInput(f.context);assert.equal(f.writes.length,0);assert.equal(f.draft.text,'edited');assert.match(f.draft.status,/draft changed/);});
 await check('changed project or copied Swarm cannot receive old draft',async()=>{const f=fixture();f.draft.text='private draft';f.setResume(async()=>{f.state.hydratedFor='other';return f.adopt();});await f.bridge.submitSwarmTerminalInput(f.context);assert.equal(f.writes.length,0);assert.equal(f.draft.text,'private draft');assert.equal(f.bridge.validSwarmTerminalOperator(f.context),false);});
 await check('a conversation the controller started on a new history line takes the Operator line although its archives are new',async()=>{const f=fixture();f.draft.text='fresh line';window.spalestudio.terminalContinuation=async()=>({latestArchiveId:f.live.archiveId,archiveIds:[f.live.archiveId],provider:'codex'});f.setResume(async()=>{const live=f.adopt();f.newLines.add(live.id);return live;});await f.bridge.submitSwarmTerminalInput(f.context);assert.equal(f.writes.length,1);assert.doesNotMatch(f.draft.status,/does not own/);});
 await check('unrelated new archive fails continuity rebind',async()=>{const f=fixture();f.draft.text='held';window.spalestudio.terminalContinuation=async()=>({latestArchiveId:f.live.archiveId,archiveIds:[f.live.archiveId],provider:'codex'});await f.bridge.submitSwarmTerminalInput(f.context);assert.equal(f.writes.length,0);assert.equal(f.draft.archiveId,undefined);assert.match(f.draft.status,/does not own/);});
 await check('an already-open legacy background Swarm terminal is accepted by durable ownership without workspace metadata',async()=>{const f=fixture();f.adopt();delete f.live.workspaceId;f.draft.text='from the open terminal';await f.bridge.submitSwarmTerminalInput(f.context);assert.equal(f.resumes,0);assert.equal(f.writes.length,1);assert.equal(f.draft.text,'');});
 await check('live Swarm input sends without resume and preserves native request identity across lost ACK',async()=>{const f=fixture();f.adopt();f.draft.text='one uncertain message';f.setFailWrite(true);await f.bridge.submitSwarmTerminalInput(f.context);assert.equal(f.draft.text,'one uncertain message');f.setFailWrite(false);await f.bridge.submitSwarmTerminalInput(f.context);assert.equal(f.resumes,0);assert.equal(f.writes.length,2);assert.equal(f.writes[0][3],f.writes[1][3]);assert.equal(f.acknowledged.size,1);assert.equal(f.draft.text,'');});
 await check('an uncertain earlier send is never rebound to a replacement CLI',async()=>{const f=fixture();f.adopt();f.draft.text='uncertain';f.setFailWrite(true);await f.bridge.submitSwarmTerminalInput(f.context);f.setFailWrite(false);f.off();const prior={...f.live,isActive:false,id:'swarm-archive:'+JSON.stringify([f.context.workspaceId,10,'a',f.live.archiveId])};f.bridge.registerSwarmTerminalInput(f.context,prior.id,f.ports(prior),()=>{});const previous=f.live.archiveId;f.live.archiveId='replacement';window.spalestudio.terminalContinuation=async()=>({latestArchiveId:'replacement',archiveIds:[previous,'replacement'],provider:'codex'});await f.bridge.submitSwarmTerminalInput(f.context);assert.equal(f.writes.length,1);assert.equal(f.draft.text,'uncertain');assert.match(f.draft.status,/earlier send/);});
 await check('ordinary Space and forged archive owner have no Operator transport',async()=>{const f=fixture();f.off();const wrong={...f.old,id:'swarm-archive:'+JSON.stringify([f.context.workspaceId,10,'different',f.old.archiveId])};f.bridge.registerSwarmTerminalInput(f.context,wrong.id,f.ports(wrong),()=>{});f.draft.text='blocked';await f.bridge.submitSwarmTerminalInput(f.context);assert.equal(f.resumes,0);assert.equal(f.writes.length,0);assert.equal(f.bridge.validSwarmTerminalOperator({...f.context,workspaceId:'space'}),false);});
 await check('live provider switch or Stop during parser wait keeps draft',async()=>{const f=fixture();f.draft.text='held';f.setResume(async()=>{f.adopt();f.live.runtimeState='shell';return f.live;});await f.bridge.submitSwarmTerminalInput(f.context);assert.equal(f.writes.length,0);assert.equal(f.draft.text,'held');});
 await check('Hard stop cancels a pending live send before native enqueue',async()=>{const f=fixture();f.adopt();f.draft.text='held by stop';f.off();let release,entered;const waiting=new Promise(r=>entered=r),gate=new Promise(r=>release=r);const ports=f.ports(f.live);ports.list=async()=>{entered();await gate;return f.terminalState.sessions;};f.bridge.registerSwarmTerminalInput(f.context,f.live.id,ports,()=>{});const pending=f.bridge.submitSwarmTerminalInput(f.context);await waiting;stop.cancelSwarmTerminalInputs(f.context,['a']);release();await pending;assert.equal(f.writes.length,0);assert.equal(f.draft.text,'held by stop');assert.match(f.draft.status,/stopped/);});
 await check('Hard stop fences submit queued earlier in the same browser turn',async()=>{const f=fixture();f.draft.text='do not resume';const pending=f.bridge.submitSwarmTerminalInput(f.context);stop.cancelSwarmTerminalInputs(f.context,['a']);await pending;assert.equal(f.resumes,0);assert.equal(f.writes.length,0);assert.equal(f.draft.text,'do not resume');});
 await check('Hard stop aborts pending resume while later deliberate Enter remains available',async()=>{const f=fixture();f.draft.text='explicit later';let entered;const ready=new Promise(r=>entered=r);f.setResume(async(_context,signal)=>{entered();await new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));});const pending=f.bridge.submitSwarmTerminalInput(f.context);await ready;stop.cancelSwarmTerminalInputs(f.context,['a']);await pending;assert.equal(f.writes.length,0);assert.equal(f.draft.text,'explicit later');f.setResume(async()=>f.adopt());await f.bridge.submitSwarmTerminalInput(f.context);assert.equal(f.resumes,2);assert.equal(f.writes.length,1);});
 await check('explicit other workspace metadata still rejects a matching-looking runtime',async()=>{const f=fixture();f.adopt();f.live.workspaceId='other-workspace';f.draft.text='blocked';await f.bridge.submitSwarmTerminalInput(f.context);assert.equal(f.writes.length,0);assert.equal(f.resumes,0);});
 await check('typed missing association offers repair without losing draft or auto-submitting',async()=>{const f=fixture();f.draft.text='my saved draft';f.draft.cursor=7;f.setResume(async()=>{throw new continuity.SwarmHistoryReconnectRequired(f.old.archiveId,'Choose its conversation');});await f.bridge.submitSwarmTerminalInput(f.context);assert.equal(f.bridge.swarmTerminalReconnectArchive(f.context),f.old.archiveId);assert.equal(f.draft.text,'my saved draft');assert.equal(f.writes.length,0);f.bridge.clearSwarmTerminalReconnect(f.context);assert.equal(f.bridge.swarmTerminalReconnectArchive(f.context),undefined);assert.equal(f.draft.text,'my saved draft');assert.equal(f.draft.cursor,7);assert.equal(f.resumes,1);assert.equal(f.writes.length,0);f.setResume(async()=>f.adopt());await f.bridge.submitSwarmTerminalInput(f.context);assert.equal(f.resumes,2);assert.equal(f.writes.length,1);assert.equal(f.writes[0][2],'[Operator -> Builder 1]: my saved draft');});
 console.log(`Swarm terminal Operator bridge: ${checks} focused checks passed; no providers or user files were invoked.`);
})().catch(error=>{console.error(error);process.exitCode=1;});
