const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');
const deferred = () => { let resolve, reject; const promise = new Promise((a,b) => { resolve=a; reject=b; }); return {promise,resolve,reject}; };
const flush = async () => { for(let i=0;i<30;i++) await Promise.resolve(); };
let checks=0;
function check(name, fn) { fn(); checks++; console.log('ok  '+name); }
function fixture() {
  let now=0,nextTimer=0,allow=false,admit=false;
  const timers=new Map(), events={resource:new Set(),exit:new Set(),data:new Set()};
  const starts=[], requests=[], cancels=[], rows=new Map([['t1',{id:'t1',createdAt:1,historyKey:'history-one',isActive:true}]]);
  const native={
    async terminalStart(id,cols,r,options) { starts.push({id,cols,rows:r,options}); if(!allow)throw Error('RESOURCE_DEFERRED: Queued to preserve the Windows commit reserve.'); },
    async terminalList() { return [...rows.values()].map(row=>({...row})); },
    onResourceUpdate(fn) {events.resource.add(fn);return()=>events.resource.delete(fn);},
    onTerminalExit(fn) {events.exit.add(fn);return()=>events.exit.delete(fn);},
    onTerminalData(fn) {events.data.add(fn);return()=>events.data.delete(fn);},
    async resourceRequest(request) {requests.push(request);return admit?{status:'admitted',ticket:'fresh-exact-ticket'}:{status:'queued',reason:'Commit reserve'};},
    async resourceCancel(scope) {cancels.push(scope);},
  };
  const modules={};
  const context={console,DOMException,AbortController,Promise,window:{spalestudio:native},
    Date:class extends Date {static now(){return now;}},
    setTimeout(fn,ms){const id=++nextTimer;timers.set(id,{at:now+ms,fn});return id;},
    clearTimeout(id){timers.delete(id);},
  };
  function load(name,file) {const exports={};vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root,file),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{...context,exports,require(key){assert(modules[key],`unmocked dependency ${key}`);return modules[key];}},{filename:file});modules[name]=exports;return exports;}
  const close=load('./terminal-close','src/renderer/lib/terminal-close.ts');
  load('./resource-client','src/renderer/lib/resource-client.ts');
  load('./resource-launch-witness','src/renderer/lib/resource-launch-witness.ts');
  load('./terminal-input','src/renderer/lib/terminal-input.ts');
  const command=load('./resource-command','src/renderer/lib/resource-command.ts');
  async function tick(ms) {const end=now+ms;for(let guard=0;guard<100;guard++){const due=[...timers].filter(([,v])=>v.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];if(!due)break;now=due[1].at;timers.delete(due[0]);due[1].fn();await flush();}now=end;await flush();}
  const emit=(kind,...args)=>{for(const fn of [...events[kind]])fn(...args);};
  return {command,close,native,starts,requests,cancels,rows,events,timers,tick,emit,allow(value=true){allow=value;},admit(value=true){admit=value;},load,modules};
}
async function main(){
  {
    const f=fixture(), reasons=[], controller=new AbortController();let completed=false,failure;
    const first=f.command.startTerminalWithAdmission('t1',80,24,{signal:controller.signal,onQueued:r=>reasons.push(r)});
    first.catch(e=>{failure=e;});await flush();
    check('lost renderer registration stays queued with native reason, no failure or synthetic request',()=>{assert.deepEqual(reasons,['Queued to preserve the Windows commit reserve.']);assert.equal(f.starts.length,1);assert.equal(f.requests.length,0);assert.equal(failure,undefined);});
    const remountReasons=[];
    const remount=f.command.startTerminalWithAdmission('t1',100,30,{onQueued:r=>remountReasons.push(r)}).then(()=>{completed=true;});
    await flush();
    check('remount shares the same terminal wait and immediately sees its queued state',()=>{assert.equal(f.starts.length,1);assert.deepEqual(remountReasons,reasons);});
    controller.abort();await assert.rejects(first,{name:'AbortError'});
    check('view abort only releases that waiter and never cancels the terminal reservation',()=>{assert.equal(completed,false);assert.equal(f.cancels.length,0);});
    for(let i=0;i<50;i++)f.emit('resource');await f.tick(499);
    check('resource event burst cannot cause immediate repeated native admission',()=>assert.equal(f.starts.length,1));
    await f.tick(1);
    check('a retry preserves the same native ID and does not bypass memory reserve',()=>{assert.equal(f.starts.length,2);assert.equal(completed,false);assert(f.starts.every(s=>s.id==='t1'&&!s.options));assert.equal(f.requests.length,0);assert.equal(f.starts[1].cols,100);assert.equal(f.starts[1].rows,30);});
    f.allow();f.emit('resource');await f.tick(500);await remount;
    check('headroom recovery resumes exactly the existing terminal and releases wait listeners',()=>{assert.equal(completed,true);assert.equal(f.starts.length,3);assert.equal(f.events.resource.size+f.events.exit.size+f.events.data.size,0);});
  }
  {
    const f=fixture();const waiting=f.command.startTerminalWithAdmission('t1',80,24);await flush();f.allow();await f.tick(5000);await waiting;
    check('lost resource update has a bounded five-second backstop',()=>assert.equal(f.starts.length,2));
  }
  {
    const f=fixture();const waiting=f.command.startTerminalWithAdmission('t1',80,24);const rejected=assert.rejects(waiting,{name:'AbortError'});await flush();f.emit('exit','t1');await f.tick(0);await rejected;f.allow();f.emit('resource');await f.tick(10000);
    check('exact native exit cancels the shared wait and cannot start another process later',()=>{assert.equal(f.starts.length,1);assert.equal(f.timers.size,0);assert.equal(f.events.resource.size+f.events.exit.size+f.events.data.size,0);});
  }
  {
    const f=fixture();const waiting=f.command.startTerminalWithAdmission('t1',80,24);const rejected=assert.rejects(waiting,{name:'AbortError'});await flush();const ack=deferred();const closing=f.close.trackTerminalClose('t1',()=>ack.promise);f.allow();f.emit('resource');await f.tick(0);await rejected;ack.resolve();await closing;
    check('close pending before native ACK prevents retry even if headroom becomes available',()=>assert.equal(f.starts.length,1));
  }
  for(const kind of ['removed','replaced']){
    const f=fixture();let reads=0;const waiting=f.command.startTerminalWithAdmission('t1',80,24,{getDimensions:()=>{reads++;return{cols:90,rows:28};}});const rejected=assert.rejects(waiting,{name:'AbortError'});await flush();if(kind==='removed')f.rows.delete('t1');else f.rows.set('t1',{id:'t1',createdAt:2,historyKey:'another-history',isActive:true});f.allow();f.emit('resource');await f.tick(500);await rejected;
    check(`${kind} native identity never inherits an older queued retry`,()=>{assert.equal(f.starts.length,1);assert.equal(reads,1);});
  }
  {
    const f=fixture();const waiting=f.command.startTerminalWithAdmission('t1',80,24);await flush();f.emit('data','t1','not read by admission');await f.tick(500);await waiting;
    check('native watchdog output settles the same queued terminal without another start',()=>assert.equal(f.starts.length,1));
  }
  {
    const f=fixture();f.native.terminalStart=async()=>{throw Error('The original session folder is no longer available.');};await assert.rejects(f.command.startTerminalWithAdmission('t1',80,24),/original session folder/);
    check('genuine startup error still rejects and releases subscriptions',()=>assert.equal(f.events.resource.size+f.events.exit.size+f.events.data.size,0));
  }
  {
    const f=fixture();delete f.native.terminalList;
    await assert.rejects(f.command.startTerminalWithAdmission('t1',80,24),/Terminal status is not available in this build/);
    check('missing native identity API fails honestly instead of retrying an unverified ID',()=>{assert.equal(f.starts.length,1);assert.equal(f.events.resource.size+f.events.exit.size+f.events.data.size,0);});
  }
  {
    const f=fixture(), reason=[], request={id:'original-request',provider:'claude',owner:'original-owner',priority:'interactive',profile:{model:'fixture-model'}};
    f.command.registerTerminalAdmission('t1',{request,ticket:'old-exact-ticket'},()=>{});
    const waiting=f.command.startTerminalWithAdmission('t1',80,24,{onQueued:r=>reason.push(r)});await flush();
    check('registered admission retains its original provider, owner and profile',()=>{assert.equal(f.requests.length,1);assert.equal(f.requests[0],request);assert.equal(f.starts[0].options.resourceTicket,'old-exact-ticket');assert(reason.includes('Commit reserve'));});
    f.admit();f.allow();f.emit('resource');await waiting;
    check('registered queue obtains a real replacement ticket for the same terminal',()=>{assert.equal(f.starts.length,2);assert.equal(f.starts[1].id,'t1');assert.equal(f.starts[1].options.resourceTicket,'fresh-exact-ticket');});
  }
  {
    const f=fixture(), request={id:'cancelled-request',provider:'claude',owner:'exact-owner',priority:'interactive'};
    f.command.registerTerminalAdmission('t1',{request,ticket:'old'},()=>{});
    const waiting=f.command.startTerminalWithAdmission('t1',80,24);const rejected=assert.rejects(waiting,{name:'AbortError'});await flush();f.emit('exit','t1');await rejected;f.admit();f.allow();f.emit('resource');await f.tick(10000);
    check('registered ticket wait also aborts on exact terminal exit without reacquiring a new process',()=>{assert.equal(f.starts.length,1);assert.equal(f.events.resource.size+f.events.exit.size+f.events.data.size,0);assert(f.cancels.some(s=>s.id===request.id));});
  }
  {
    const f=fixture();let recovered=0;
    f.modules['../stores/terminal-store']={useTerminalStore:{getState:()=>({sessions:[{id:'t1',type:'agent'}]})},terminalInstances:new Map()};
    f.modules['../stores/dock-store']={useDockStore:{getState:()=>({})}};
    f.modules['./terminal-history']={};f.modules['./terminal-io']={};f.modules['./terminal-runtime-state']={};
    f.native.terminalRuntimeStates=async()=>{recovered++;return[];};f.native.terminalRecoverShell=async()=>{throw Error('unexpected recovery');};
    const runtime=f.load('./terminal-runtime','src/renderer/lib/terminal-runtime.ts');const a=new AbortController();const waiting=runtime.startTerminalOrRecover('t1',80,24,{signal:a.signal});const rejected=assert.rejects(waiting,{name:'AbortError'});await flush();a.abort();await rejected;f.emit('exit','t1');await f.tick(0);
    check('aborted view never enters shell recovery or probes an unrelated runtime',()=>assert.equal(recovered,0));
  }

  for(const registered of [false,true]){
    const f=fixture(),a=new AbortController();let oldReads=0,newReads=0,size={cols:80,rows:24};
    if(registered)f.command.registerTerminalAdmission('t1',{request:{id:'geometry-request',provider:'claude',owner:'exact-owner',priority:'interactive'},ticket:'old-ticket'},()=>{});
    const first=f.command.startTerminalWithAdmission('t1',70,20,{signal:a.signal,getDimensions:()=>{oldReads++;return size;}});
    first.catch(()=>{});await flush();
    assert.equal(f.starts[0].cols,80);assert.equal(f.starts[0].rows,24);
    const second=f.command.startTerminalWithAdmission('t1',100,30,{getDimensions:()=>{newReads++;return size;}});
    a.abort();await assert.rejects(first,{name:'AbortError'});
    size={cols:137,rows:41};f.admit();f.allow();f.emit('resource');await f.tick(500);await second;
    check((registered?'registered':'restored')+' retry reads current fitted dimensions after a remount',()=>{
      assert.equal(f.starts.length,2);assert.equal(f.starts[1].cols,137);assert.equal(f.starts[1].rows,41);
      assert.equal(oldReads,1);assert.equal(newReads,1);assert.equal(f.starts[1].id,'t1');
      assert.equal(f.starts[1].options?.resourceTicket,registered?'fresh-exact-ticket':undefined);
      assert.equal(f.events.resource.size+f.events.exit.size+f.events.data.size,0);
    });
  }
  {
    const f=fixture(),a=new AbortController(),b=new AbortController();let size={cols:81,rows:25},reads=0;
    const read=()=>{reads++;return size};
    const first=f.command.startTerminalWithAdmission('t1',80,24,{signal:a.signal,getDimensions:read});first.catch(()=>{});await flush();
    const second=f.command.startTerminalWithAdmission('t1',80,24,{signal:b.signal,getDimensions:read});
    a.abort();await assert.rejects(first,{name:'AbortError'});size={cols:144,rows:42};
    f.allow();f.emit('resource');await f.tick(500);await second;
    check('old waiter cleanup cannot detach the same callback owned by its newer waiter',()=>{assert.equal(f.starts[1].cols,144);assert.equal(reads,2);});
  }
  {
    const f=fixture(),a=new AbortController();let reads=0;
    const first=f.command.startTerminalWithAdmission('t1',80,24,{signal:a.signal,getDimensions:()=>{reads++;return{cols:90,rows:28}}});first.catch(()=>{});await flush();
    a.abort();await assert.rejects(first,{name:'AbortError'});f.allow();f.emit('resource');await f.tick(500);
    check('last view abort releases its getter without cancelling the owned background start',()=>{assert.equal(reads,1);assert.equal(f.starts[1].cols,80);assert.equal(f.starts[1].rows,24);assert.equal(f.cancels.length,0);});
  }
  for(const kind of ['invalid','throw','clamp']){
    const f=fixture();f.allow();
    const getDimensions=()=>{if(kind==='throw')throw Error('Retired view');return kind==='invalid'?{cols:NaN,rows:0}:{cols:900.8,rows:1.2}};
    await f.command.startTerminalWithAdmission('t1',80,24,{getDimensions});
    check(kind+' view dimensions cannot corrupt or fail native admission',()=>{assert.equal(f.starts[0].cols,kind==='clamp'?500:80);assert.equal(f.starts[0].rows,kind==='clamp'?5:24);});
  }
  {
    const f=fixture(),a=new AbortController();f.allow();
    const waiting=f.command.startTerminalWithAdmission('t1',80,24,{signal:a.signal,getDimensions:()=>{a.abort();return{cols:111,rows:33}}});
    await assert.rejects(waiting,{name:'AbortError'});await flush();
    check('synchronous getter retirement rejects only its waiter and ignores the retired grid',()=>{assert.equal(f.starts[0].cols,80);assert.equal(f.events.resource.size+f.events.exit.size+f.events.data.size,0);});
  }
  console.log(`${checks} terminal startup queue checks passed (actual renderer admission/runtime, isolated native ports; no providers).`);
}
main().catch(e=>{console.error(e);process.exitCode=1;});
