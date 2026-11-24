const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const ts = require('typescript');
const repo = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(repo, file), 'utf8');
const compile = source => ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
function fixture() {
  let sink, owned;
  const listeners = new Set(), timers = new Map(); let clock = 0;
  const notificationState = { notifications: [], toastQueue: [] };
  let session = { id:'t1', name:'Reed', cliId:'codex', archiveId:'archive-1', runtimeProcessId:'process-1', pid:42,
    runtimeState:'agent', isActive:true, workspaceId:'workspace-1', cwd:'D:\\projects\\example' };
  const notices = [];
  const deps = {
    getAgentCli: cli => ({ name: { codex:'Codex', claude:'Claude Code', opencode:'OpenCode', cursor:'Cursor' }[cli] || cli }),
    useTerminalStore: { getState: () => ({ sessions: session ? [session] : [] }), subscribe: fn => { listeners.add(fn); return () => listeners.delete(fn); } },
    useNotificationStore: { getState: () => notificationState },
    useEnhancedWorkspaceStore: { getState: () => ({ currentWorkspaceId:'wrong-open-workspace' }) },
    swarmAgentForSession: () => owned, providerForSession: () => session?.cliId,
    raise: signal => { notices.push(signal); return { delivered:true }; },
    oneLine: (s, n) => s.replace(/\s+/g, ' ').trim().slice(0, n),
    plainNotifyText: s => s.replace(/[\x00-\x1f\x7f]/g, ' '), toneForRole: s => s,
  };
  const out = {};
  new Function('require', 'exports', 'window', 'setTimeout', 'clearTimeout', compile(read('src/renderer/lib/notify/sources/hooks.ts')))(
    () => new Proxy({}, { get: (_, key) => deps[key] }), out,
    { spalestudio: { onClaudeHookEvent: fn => { sink = fn; return () => { sink = null; }; } } }, (fn, delay) => { const id = ++clock; timers.set(id, fn); return id; }, id => timers.delete(id));
  let off = out.wireHookNotifications();
  return { notices,
    event: (name, extra = {}) => sink?.({ agentId:'t1.stamp', event:{ hook_event_name:name, cli:session?.cliId,
      session_id:'native-1', spale_archive_id:session?.archiveId, ...extra } }),
    patch: patch => { session = { ...session, ...patch }; for (const fn of listeners) fn({ sessions: [session] }); },
    settle: () => { const pending = [...timers.values()]; timers.clear(); pending.forEach(fn => fn()); },
    prompts: notificationState,
    own: value => { owned = value; },
    remount: () => { off(); off = out.wireHookNotifications(); },
    close: () => off(),
  };
}
let checks = 0;
function check(name, run) { run(); checks++; console.log('PASS ' + name); }
const stop = (f, extra = {}) => f.event('Stop', { turn_id:'turn-1', last_assistant_message:'Fixed the parser and verified its tests.', ...extra });
check('one explicit current turn emits a real summary and exact destination', () => {
  const f=fixture(); stop(f); assert.equal(f.notices.length,1);
  const n=f.notices[0]; assert.equal(n.kind,'completed'); assert.equal(n.body,'Fixed the parser and verified its tests.');
  assert.match(n.actor,/Reed.*Codex.*example/); assert.equal(n.target.sessionId,'t1');
  assert.equal(n.target.workspaceId,'workspace-1'); assert.equal(n.extra.actionLabel,'View result');
});
check('native reporting opt-out still consumes the completion receipt', () => {
  const f=fixture();stop(f,{spale_notifications_enabled:false});assert.equal(f.notices.length,0);
  stop(f,{spale_notifications_enabled:true});assert.equal(f.notices.length,0);
  stop(f,{turn_id:'new-turn',spale_notifications_enabled:true});assert.equal(f.notices.length,1);
});
check('20 duplicate Stops and source remount announce the turn once', () => {
  const f=fixture(); for(let i=0;i<20;i++) stop(f); f.remount(); stop(f); assert.equal(f.notices.length,1);
  stop(f,{turn_id:'turn-2'}); assert.equal(f.notices.length,2);
});
for (const cli of ['claude','codex','opencode','cursor','droid','antigravity','copilot','kimi']) check(cli+' uses the same completion contract', () => {
  const f=fixture(); f.patch({cliId:cli}); stop(f); assert.equal(f.notices.length,1);
});
check('idle, tool, SessionStart, process status and empty Stops never complete', () => {
  const f=fixture(); for(const name of ['Notification','PreToolUse','PostToolUse','SessionStart','SubagentStop','SessionEnd']) f.event(name,{notification_type:'idle_prompt'});
  f.event('Stop'); assert.equal(f.notices.length,0);
});
for (const extra of [{parent_session_id:'parent'},{spale_archive_id:'old'},{spale_archive_id:undefined},{cli:'claude'},{session_id:''}]) check('rejects wrong hook identity '+JSON.stringify(extra), () => {
  const f=fixture(); stop(f,extra); assert.equal(f.notices.length,0);
});
for (const patch of [{isActive:false},{runtimeState:'shell'},{runtimeState:'ended'},{archiveId:undefined}]) check('rejects inactive runtime '+JSON.stringify(patch), () => {
  const f=fixture(); f.patch(patch); stop(f); assert.equal(f.notices.length,0);
});
check('native root cannot be replaced by nested completion', () => {
  const f=fixture(); f.event('SessionStart'); stop(f,{session_id:'nested'}); assert.equal(f.notices.length,0);
  stop(f); assert.equal(f.notices.length,1);
});
check('new generation cannot receive an old archive Stop', () => {
  const f=fixture(); stop(f); f.patch({archiveId:'archive-2',runtimeProcessId:'process-2'});
  stop(f,{spale_archive_id:'archive-1'}); assert.equal(f.notices.length,1);
  stop(f); assert.equal(f.notices.length,2);
});
check('late duplicate explicit Stop never consumes the next submitted turn',()=>{
  const f=fixture();stop(f);f.event('UserPromptSubmit');stop(f);f.event('Stop');
  assert.equal(f.notices.length,2);f.event('Stop');assert.equal(f.notices.length,2);
});
check('prompt then Stop consumes one witnessed turn, repeats stay silent', () => {
  const f=fixture(); f.event('UserPromptSubmit'); f.event('Stop'); f.event('Stop'); assert.equal(f.notices.length,1);
  f.event('UserPromptSubmit'); f.event('Stop'); assert.equal(f.notices.length,2);
});
check('summary-only receipt survives remount and distinguishes suffix after excerpt', () => {
  const f=fixture(), prefix='x'.repeat(220); f.event('Stop',{last_assistant_message:prefix+'one'});
  f.remount(); f.event('Stop',{last_assistant_message:prefix+'one'}); assert.equal(f.notices.length,1);
  f.event('Stop',{last_assistant_message:prefix+'two'}); assert.equal(f.notices.length,2); assert.ok(f.notices[1].body.length<=200);
});
check('equal summary is valid on a new actual submitted turn', () => {
  const f=fixture(); for(let i=0;i<2;i++){f.event('UserPromptSubmit');f.event('Stop',{last_assistant_message:'Done.'});}
  f.event('Stop',{last_assistant_message:'Done.'}); assert.equal(f.notices.length,2);
});
check('Cursor response alone is silent and summary is used only by its final Stop', () => {
  const f=fixture();f.patch({cliId:'cursor'});f.event('AgentResponse',{turn_id:'g1',last_assistant_message:'Implemented the requested validation.'});
  assert.equal(f.notices.length,0);f.event('Stop',{turn_id:'g1'});assert.equal(f.notices[0].body,'Implemented the requested validation.');
});
check('interim response cannot supply another turn summary', () => {
  const f=fixture();f.event('AgentResponse',{turn_id:'g1',last_assistant_message:'Old result.'});f.event('Stop',{turn_id:'g2'});
  assert.notEqual(f.notices[0].body,'Old result.');
});
for(const extra of [{is_interrupt:true},{stop_hook_active:true},{status:'cancelled'},{status:'error'},{status:'running'}]) check('non-final Stop stays silent '+JSON.stringify(extra),()=>{
  const f=fixture();f.event('UserPromptSubmit');stop(f,extra);f.event('Stop');assert.equal(f.notices.length,0);
});
check('failure preserves error details without completed notification or duplicate',()=>{
  const f=fixture();for(let i=0;i<3;i++)f.event('StopFailure',{reason:'Provider rejected the request.'});
  assert.equal(f.notices.length,1);assert.equal(f.notices[0].kind,'error');assert.equal(f.notices[0].body,'Provider rejected the request.');
});
check('Swarm hook targets its owner and task without claiming task completion',()=>{
  const f=fixture();f.own({agent:{id:'agent-1',label:'Builder',role:'worker',nativeSessionId:'native-1',currentTaskId:'task-1'},
    swarm:{workspaceId:'swarm-1',tasks:[{id:'task-1',title:'Validate the migration'}]}});
  f.event('UserPromptSubmit');f.event('Stop');const n=f.notices[0];assert.equal(n.source,'swarm');assert.equal(n.target.entityId,'agent-1');
  assert.equal(n.target.workspaceId,'swarm-1');assert.match(n.body,/this turn on: Validate the migration/);
});
check('Swarm known native root rejects another conversation',()=>{
  const f=fixture();f.own({agent:{nativeSessionId:'other'},swarm:{tasks:[]}});stop(f);assert.equal(f.notices.length,0);
});
check('worker mail stays silent while mission completion and escalation still notify',()=>{
  const source=read('src/renderer/lib/swarm/controller.ts');
  const sf=ts.createSourceFile('controller.ts',source,ts.ScriptTarget.Latest,true);let method;
  const visit=node=>{if(ts.isMethodDeclaration(node)&&node.name?.getText(sf)==='notifyOnMail')method=node;ts.forEachChild(node,visit);};visit(sf);assert.ok(method);
  const notices=[],deps={OPERATOR_LABEL:'Operator',plainInk:s=>s,oneLine:s=>s,toneForRole:s=>s,
    swarmMailPhrase:type=>({kind:type==='escalation'?'needs-input':'completed',predicate:'fixture'}),raise:n=>notices.push(n)};
  const names=Object.keys(deps);const body=compile('const subject={'+method.getText(sf).replace(/^private\s+/,'')+'};exports.run=subject.notifyOnMail;');
  const out={};new Function(...names,'exports',body)(...names.map(k=>deps[k]),out);
  const swarm={workspaceId:'w',tasks:[],agents:[{id:'a',label:'Builder',sessionId:'t1'}]};
  for(const type of ['worker_done','swarm_complete','escalation'])out.run(swarm,{id:type,type,fromAgentLabel:'Builder',toAgentLabel:'Operator',content:'Actual report'});
  assert.equal(notices.length,2);assert.equal(notices[0].subject,'w:complete');assert.equal(notices[1].kind,'needs-input');
});
check('actual Swarm status watcher ignores done but preserves error reporting',()=>{
  let listener;const notices=[],agent={id:'a',label:'Builder',workspaceId:'w',sessionId:'t1',status:'running'};
  const state={rev:0,swarms:{w:{workspaceId:'w',agents:[agent],tasks:[]}}};
  const phrases={};new Function('exports',compile(read('src/renderer/lib/notify/phrasing.ts')))(phrases);
  const deps={...phrases,useSwarmStore:{getState:()=>state,subscribe:fn=>{listener=fn;return()=>{};}},onSwarmEvent:()=>()=>{},raise:n=>notices.push(n)};
  const out={};new Function('require','exports',compile(read('src/renderer/lib/notify/sources/swarm.ts')))(()=>new Proxy({},{get:(_,key)=>deps[key]}),out);
  const off=out.wireSwarmNotifications();agent.status='done';state.rev++;listener(state);assert.equal(notices.length,0);
  agent.status='error';agent.errorMessage='Actual process error';state.rev++;listener(state);assert.equal(notices.length,1);assert.equal(notices[0].kind,'error');off();
  assert.match(read('src/renderer/lib/notify/index.ts'),/wireHookNotifications\(\)/);
});

for (const name of ['Interrupt','StopFailure','SessionEnd']) check(name+' fences delayed completion until a genuine new prompt',()=>{
  const f=fixture();f.event('UserPromptSubmit');f.event(name);const before=f.notices.length;stop(f);assert.equal(f.notices.length,before);
  f.event('UserPromptSubmit');stop(f,{turn_id:'turn-2'});assert.equal(f.notices.filter(n=>n.kind==='completed').length,1);
});
check('permission hook waits for PTY prompt, otherwise offers no guessed actions',()=>{
  const f=fixture();f.event('Notification',{notification_type:'permission_prompt',message:'Allow a file edit?'});
  assert.equal(f.notices.length,0);f.settle();assert.equal(f.notices.length,1);assert.equal(f.notices[0].kind,'needs-input');assert.deepEqual(f.notices[0].extra.prompt.options,[]);
  f.event('Notification',{notification_type:'permission_prompt',message:'Allow a file edit?'});f.settle();assert.equal(f.notices.length,1);
});
check('a current PTY prompt suppresses the hook permission fallback',()=>{
  const f=fixture();f.event('Notification',{notification_type:'agent_needs_input'});
  f.prompts.notifications.push({sessionId:'t1',prompt:{kind:'permission'}});f.settle();assert.equal(f.notices.length,0);
});
for(const name of ['Stop','StopFailure','SessionEnd','Interrupt']) check(name+' cancels pending permission fallback',()=>{
  const f=fixture();f.event('Notification',{notification_type:'permission_prompt'});f.event(name);f.settle();assert.equal(f.notices.filter(n=>n.kind==='needs-input').length,0);
});
check('replaced runtime and source disposal cancel permission fallback',()=>{
  const f=fixture();f.event('Notification',{notification_type:'permission_prompt'});f.patch({archiveId:'next'});f.settle();assert.equal(f.notices.length,0);
  f.event('Notification',{notification_type:'permission_prompt'});f.close();f.settle();assert.equal(f.notices.length,0);
});

console.log(`Hook-only notifications: ${checks} checks passed; no live provider or OS toast was used.`);
