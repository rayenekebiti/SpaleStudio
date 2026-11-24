import assert from 'node:assert/strict';
import vm from 'node:vm';
import { build } from 'esbuild';
import { detectProviderBlock } from '../src/renderer/lib/resource-provider';
import { agentWorkState, isAgentLive, shownAgentStatus } from '../src/renderer/components/swarm/swarm-ui';

async function main() {
  for (const line of ["You've hit your usage limit. Try again later.", 'Usage limit reached', 'API Error: 429 Too Many Requests', 'RateLimitError: rate limit exceeded', 'Error: insufficient_quota']) assert.equal(detectProviderBlock(line)?.state,'rate-limited',line);
  for (const line of ['Authentication required. Please sign in.', 'Please log in to continue.', 'Do you want to proceed?', 'Waiting for user approval']) assert.equal(detectProviderBlock(line)?.state,'awaiting-input',line);
  for (const line of ['Read src/rate-limit.ts','Test that usage limit reached is shown','The provider returned a usage limit in that fixture.','Compiled 429 modules','const message = "Rate limit exceeded"','provider state unavailable','Working...']) assert.equal(detectProviderBlock(line),null,line);
  const limited={status:'running' as const,sessionId:'s',providerState:'rate-limited' as const,providerReason:'Usage limit reached'};
  assert.equal(shownAgentStatus(limited),'rate-limited');assert.equal(agentWorkState(limited,'Task title').label,'RATE LIMITED');assert.equal(isAgentLive(limited),true,'a limit does not release process memory');
  assert.equal(shownAgentStatus({...limited,status:'error'}),'error');
  assert.equal(shownAgentStatus({status:'idle',scheduling:'queued'}),'queued');
  assert.equal(agentWorkState({status:'idle',sessionId:'s',scheduling:'parked'}).label,'WAITING');
  assert.equal(agentWorkState({status:'idle',scheduling:'parked'}).label,'ON DISK');

  const bundle=await build({entryPoints:['src/renderer/lib/swarm/activity-monitor.ts'],bundle:true,write:false,platform:'node',format:'cjs',define:{'process.env.NODE_ENV':'"production"'},plugins:[{name:'monitor-fixture',setup(p){
    p.onResolve({filter:/^\.\/(terminal-feed|fs)$/}, a=>a.importer.replaceAll('\\','/').endsWith('/activity-monitor.ts')?{path:a.path,namespace:'fixture'}:undefined);
    p.onLoad({filter:/.*/,namespace:'fixture'},a=>({contents:a.path==='./terminal-feed'?'export const onTerminalData=fn=>(fixture.data=fn,()=>fixture.data=()=>{});export const onTerminalExit=fn=>(fixture.exit=fn,()=>fixture.exit=()=>{});export const onTerminalInput=fn=>(fixture.input=fn,()=>fixture.input=()=>{});':'export const hasProcessProbe=()=>fixture.probe;export const processHasChildren=async()=>fixture.alive;'}));
  }}]});
  function create(probe=false,alive:any=null) {
    let now=1788875000000,id=0;
    const timers=new Map<number,{at:number;run:()=>void}>();
    const agents=new Map<string,any>();const events:any[]=[];
    const fixture:any={probe,alive};const module={exports:{} as any};
    vm.runInNewContext(bundle.outputFiles[0].text,{module,exports:module.exports,fixture,console,Date:class extends Date{static now(){return now;}},setTimeout:(run:()=>void,ms:number)=>{timers.set(++id,{at:now+ms,run});return id;},clearTimeout:(id:number)=>timers.delete(id)});
    const micro=async()=>{for(let i=0;i<6;i++)await Promise.resolve();};
    const update=(id:string,patch:any)=>{const agent=agents.get(id);if(!agent)return;Object.assign(agent,patch);monitor.updateAgentRef(agent.sessionId,{...agent});};
    const monitor=module.exports.createActivityMonitor({
      onProviderStateChange:(_ws:string,id:string,state:any,reason:string)=>{events.push(['provider',id,state]);update(id,{providerState:state,providerReason:reason});},
      onStatusChange:(_ws:string,id:string,status:any)=>{events.push(['status',id,status]);update(id,{status});},
      onBatchActivity:(batch:any[])=>{for(const patch of batch){events.push(['activity',patch.agentId,patch.activityText]);update(patch.agentId,{activityText:patch.activityText,lastActivityAt:patch.timestamp});}},
      onHeartbeatStale:(_ws:string,id:string)=>events.push(['stale',id]),
    });
    return {fixture,monitor,agents,events,timers,now:()=>now,micro,
      add(patch:any={}){const agent={id:'agent',workspaceId:'ws',sessionId:'pty',pid:1,agentType:'unknown-provider',status:'running',createdAt:now,lastActivityAt:now,...patch};agents.set(agent.id,agent);monitor.registerAgent(agent);return agent;},
      async advance(ms:number){await micro();const end=now+ms;for(let guard=0;guard<1000;guard++){const next=[...timers].filter(([,v])=>v.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];if(!next){now=end;await micro();return;}now=next[1].at;timers.delete(next[0]);next[1].run();await micro();}throw Error('unbounded timer loop');},
    };
  }
  const diagnostic="\x1b[31mYou've hit your usage limit. Try again later.\x1b[0m";
  for(let split=0;split<=diagnostic.length;split++) {
    const f=create();const agent=f.add();
    f.fixture.data('pty',diagnostic.slice(0,split));f.fixture.data('pty',diagnostic.slice(split));
    await f.advance(1100);
    assert.equal(agent.providerState,'rate-limited',`PTY split ${split}`);assert.equal(agent.status,'idle');
    const blockIndex=f.events.findIndex(e=>e[0]==='provider');const idleIndex=f.events.findIndex(e=>e[0]==='status'&&e[2]==='idle');assert.ok(blockIndex<idleIndex,'persist block before idle wake callback');
    f.monitor.reportStatusBySession('pty','running');f.fixture.data('pty','\r\x1b[2KWorking...');await f.advance(1100);
    assert.equal(agent.status,'idle');assert.equal(agent.providerState,'rate-limited');
    await f.advance(180000);assert.ok(!f.events.some(e=>e[0]==='stale'),'provider block never causes an automatic heartbeat nudge');
    f.monitor.clearProviderStateBySession('pty');f.monitor.reportStatusBySession('pty','running');f.fixture.data('pty','Read src/alpha.ts');await f.advance(1100);
    assert.equal(agent.providerState,null);assert.equal(agent.status,'running');assert.equal(agent.activityText,'Read src/alpha.ts');
    f.monitor.destroy();await f.micro();assert.equal(f.timers.size,0,'destroy removes all timers');
  }
  const auth=create();const authenticating=auth.add();auth.fixture.data('pty','Authentication required. Please sign in.');await auth.advance(1100);assert.equal(authenticating.providerState,'awaiting-input');auth.monitor.destroy();
  const restored=create();const sleeping=restored.add({createdAt:restored.now()-3600000,lastActivityAt:1788870020337});await restored.advance(1);assert.equal(sleeping.status,'idle','real stale Scout timestamp decays without any new PTY output');
  restored.monitor.reportStatusBySession('pty','running',1788870020337);assert.equal(sleeping.status,'idle','old status file does not revive Running');
  restored.monitor.reportStatusBySession('pty','running',restored.now());assert.equal(sleeping.status,'running');await restored.advance(8001);assert.equal(sleeping.status,'idle','fresh evidence also expires');restored.monitor.destroy();
  const persisted=create();const resumed=persisted.add({...limited,id:'agent',sessionId:'pty',providerState:'rate-limited'});persisted.monitor.reportStatusBySession('pty','running');await persisted.advance(10000);assert.equal(resumed.providerState,'rate-limited');assert.equal(shownAgentStatus(resumed),'rate-limited');persisted.monitor.destroy();
  let release!:(value:boolean)=>void;const stale=create(true,new Promise<boolean>(resolve=>release=resolve));stale.add({status:'spawning'});stale.monitor.unregisterAgent('pty');const count=stale.events.length;release(true);await stale.micro();assert.equal(stale.events.length,count,'late OS probe cannot update unregistered identity');stale.monitor.destroy();await stale.micro();assert.equal(stale.timers.size,0);
  let finish!:(value:boolean)=>void;const destroyed=create(true,new Promise<boolean>(resolve=>finish=resolve));destroyed.add({status:'spawning'});destroyed.monitor.destroy();finish(true);await destroyed.micro();assert.equal(destroyed.events.length,0,'late OS probe cannot resurrect a destroyed monitor');assert.equal(destroyed.timers.size,0);
  const exiting=create();const exited=exiting.add();exiting.fixture.data('pty','Usage limit reached');exiting.fixture.exit('pty',1);await exiting.advance(1100);assert.equal(exited.status,'error');assert.equal(exited.providerState,null);assert.equal(exited.activityText,'Usage limit reached');exiting.monitor.destroy();
  console.log(`PASS provider state: ${diagnostic.length+1} PTY split boundaries, explicit diagnostics/negative prose, callback order, sticky blocks/user reset, residency projection, stale Scout evidence, restored sessions, process exit and async cleanup.`);
}
void main().catch(error=>{console.error(error);process.exitCode=1;});
