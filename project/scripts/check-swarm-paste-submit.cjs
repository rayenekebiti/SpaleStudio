const fs=require('fs'),path=require('path'),assert=require('assert/strict');
const repo=path.resolve(__dirname,'..'),ts=require(path.join(repo,'node_modules/typescript'));
const compile=s=>ts.transpileModule(s,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const source=fs.readFileSync(path.join(repo,'src/renderer/lib/swarm/controller.ts'),'utf8');
const controllerSource=source.slice(0,source.indexOf('export const swarmController =')).replace('class SwarmController {','export class SwarmController {');
const launcherSource=fs.readFileSync(path.join(repo,'src/renderer/lib/swarm/launcher.ts'),'utf8');
function fixture(opts={}){
 const f={draft:false,menu:false,alive:true,owns:true,writes:[],pastes:[],inputs:[],submits:[],timers:[],delays:[]};
 const agent={id:'a',workspaceId:'w',label:'Builder 1',agentType:'codex',sessionId:'t',pid:42,status:'idle'};
 const terminal={id:'t',runtimeProcessId:'42:1'},record={workspaceId:'w',status:'active',agents:[agent]};
 const state={swarms:{w:record},updateAgent:(_w,_a,patch)=>Object.assign(agent,patch)};
 const deps={processHasChildren:async()=>f.alive,awaitTerminalExecutionIntent:async()=>"fixture-lease",sessionHasOpenPrompt:()=>f.menu,
  useSwarmStore:{getState:()=>state},useTerminalStore:{getState:()=>({sessions:[terminal]})},ownsSwarmTerminal:()=>f.owns,
  terminalComposerHasDraft:()=>f.draft,terminalInstances:new Map([['t',{}]]),awaitingPermissionMenu:()=>f.menu,
  createMenuTailKeeper:()=>({tail:()=>''}),createWitnessProbe:()=>({probe:async()=>'active'}),createTerminalExecutionIntent:(kind,text,operatorPrefix)=>(f.intent={requestId:"fixture-request",kind,text,operatorPrefix}),cancelTerminalExecutionIntent:async()=>{},tryTerminalExecutionIntent:async()=>({ok:true,lease:"fixture-lease"}),
  emitTerminalInput:(_id,data)=>f.inputs.push(data)};
 const requirePort=()=>new Proxy({},{get:(_,key)=>deps[key]??(()=>{})});
 global.window={spalestudio:{terminalExecutionPaste:async(_id,lease)=>{assert.equal(lease,"fixture-lease");const text=f.intent.text;if(opts.paste===false)return false;f.pastes.push(text);f.draft=true;return true;},terminalWrite:(_id,text)=>f.writes.push(text),
  terminalExecutionSubmit:async id=>{f.submits.push(id);return opts.submit?opts.submit():true;}}};
 const launcher={};new Function('require','exports','setTimeout',compile(launcherSource))(requirePort,launcher,(fn,ms)=>{f.timers.push(fn);f.delays.push(ms);});
 deps.pasteInstruction=launcher.pasteInstruction;
 const exports={};new Function('require','exports',compile(controllerSource))(requirePort,exports);
 f.controller=new exports.SwarmController();
 f.send=(text='You have new swarm messages.')=>f.controller.typeAtAgent(agent,text);
 f.settle=async()=>{for(let i=0;i<20&&f.timers.length===0;i++)await new Promise(r=>setImmediate(r));const fns=f.timers.splice(0);for(const fn of fns)await fn();await new Promise(r=>setImmediate(r));};
 return f;
}
(async()=>{
 let f=fixture();let sending=f.send();await f.settle();assert.equal(await sending,'written');assert.equal(f.pastes.length,1);assert.equal(f.draft,true);assert.equal(f.delays.at(-1),500);assert.deepEqual(f.submits,['t']);assert.equal(f.writes.length,0);assert.deepEqual(f.inputs,['You have new swarm messages.\r']);console.log('PASS an automatic wake settles, submits exactly one Enter and only then counts as written');
 f=fixture();let resolved=false;sending=f.send().then(r=>{resolved=true;return r;});await new Promise(r=>setImmediate(r));await new Promise(r=>setImmediate(r));assert.equal(resolved,false,'not written before the settle');assert.equal(f.writes.length,0);await f.settle();assert.equal(await sending,'written');console.log('PASS the wake stays in flight until the Enter went through');
 f=fixture();sending=f.controller.typeAtAgent({id:'a',workspaceId:'w',label:'Builder 1',agentType:'codex',sessionId:'t',pid:42,status:'idle'},'x'.repeat(4000));await f.settle();assert.equal(await sending,'written');assert.equal(f.delays.at(-1),2000);assert.deepEqual(f.submits,['t']);assert.equal(f.writes.length,0);console.log('PASS a large automatic paste settles longer before its one Enter');
 f=fixture();f.draft=true;assert.equal(await f.send(),'held');await f.settle();assert.equal(f.pastes.length,0);assert.equal(f.writes.length,0);console.log('PASS an existing user draft remains untouched');
 for(const [name,change] of [['permission menu',f=>f.menu=true],['process exit',f=>f.alive=false],['identity replacement',f=>f.owns=false],['Stop',f=>f.controller.stopping.add('a')]]){
  f=fixture();sending=f.send();await new Promise(r=>setImmediate(r));change(f);await f.settle();assert.notEqual(await sending,'written',name+' after the paste is not a written delivery');assert.equal(f.writes.length,0);assert.equal(f.inputs.length,0);
 }console.log('PASS permission, process exit, identity replacement and Stop after the paste cancel the Enter and say skipped');
 f=fixture({submit:()=>true});sending=f.send();await f.settle();assert.equal(await sending,'written');assert.deepEqual(f.submits,['t']);assert.equal(f.writes.length,0);assert.deepEqual(f.inputs,['You have new swarm messages.\r']);console.log('PASS with a native terminalExecutionSubmit the Enter goes through it, no raw CR');
 f=fixture({submit:()=>false});sending=f.send();await f.settle();assert.equal(await sending,'skipped');assert.equal(f.writes.length,0);assert.equal(f.inputs.length,0);console.log('PASS a native submit that reports failure is a skipped delivery');
 f=fixture({submit:()=>{throw new Error('queue gone');}});sending=f.send();await f.settle();assert.equal(await sending,'unknown');assert.equal(f.inputs.length,0);assert.equal(f.writes.length,0);console.log('PASS a native submit that throws is an UNKNOWN delivery: never written, never a raw CR');
 f=fixture({paste:false});assert.equal(await f.send(),'skipped');assert.equal(f.submits.length,0);assert.equal(f.inputs.length,0);console.log('PASS a refused paste never submits existing input');
 f=fixture();delete window.spalestudio.terminalExecutionSubmit;sending=f.send();await f.settle();assert.equal(await sending,'skipped');assert.equal(f.writes.length,0);assert.equal(f.inputs.length,0);console.log('PASS missing confirmed submit never falls back to an unconfirmed Enter');
})().catch(error=>{console.error(error);process.exitCode=1});
