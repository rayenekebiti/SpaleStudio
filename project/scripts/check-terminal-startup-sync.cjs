const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');
const peers = new Set(), queued = [], sent = [];
let checks = 0;
class Channel {
  constructor(name) { this.name=name;this.closed=false;this.onmessage=null;peers.add(this); }
  postMessage(message) {
    sent.push({name:this.name,message});
    for(const peer of peers) if(peer!==this&&peer.name===this.name&&!peer.closed){
      const listener=peer.onmessage;const data=structuredClone(message);
      queued.push(()=>listener?.({data}));
    }
  }
  close(){this.closed=true;peers.delete(this)}
}
function flush(){let steps=0;while(queued.length){assert(++steps<100,'readiness announcements must not loop');queued.shift()()}}
function renderer(scope, withChannel=true, hotData={}){
  let emit=()=>{};
  const dispose=[];
  const window={spalestudio:{onTerminalData:listener=>{emit=listener;return()=>{emit=()=>{}}}},...(withChannel?{BroadcastChannel:Channel}:{})};
  const context=vm.createContext({window,console,crypto:{randomUUID:()=>scope},__hot:{data:hotData,dispose:callback=>dispose.push(callback)}});
  const cache=new Map();
  function load(file){
    const full=path.resolve(root,file);
    if(full.endsWith('.json'))return JSON.parse(fs.readFileSync(full,'utf8'));
    if(cache.has(full))return cache.get(full).exports;
    const module={exports:{}};cache.set(full,module);
    const source=fs.readFileSync(full,'utf8').replaceAll('import.meta.hot','__hot');
    const code=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS,esModuleInterop:true}}).outputText;
    const require=id=>{
      assert(id.startsWith('.'),'unexpected external dependency '+id);
      const target=path.resolve(path.dirname(full),id);
      return load(fs.existsSync(target)?target:target+'.ts');
    };
    vm.runInContext('(function(require,module,exports){'+code+'\n})',context,{filename:full})(require,module,module.exports);
    return module.exports;
  }
  const io=load('src/renderer/lib/terminal-io.ts');
  return {io,hotData,emit:(...args)=>emit(...args),close:()=>dispose.forEach(callback=>callback())};
}
const scope='11111111-1111-4111-8111-111111111111', otherScope='22222222-2222-4222-8222-222222222222';
const owner=renderer(scope), child=renderer(otherScope);
child.io.adoptTerminalStartupScope(owner.io.terminalStartupScope());
function begin(peer,id){const epoch=peer.io.beginTerminalIO(id);peer.io.trackTerminalStartup(id,'codex');return epoch}
try {
  begin(owner,'codex-header');owner.emit('codex-header','\u256d\u2500\u2500\u2500\u256e\r\nOpenAI Codex\r\n\u2570\u2500\u2500\u2500\u256f\r\n');flush();
  assert.equal(owner.io.terminalStartupPresented('codex-header'),false,'a Codex header border is not its input prompt');checks++;
  owner.emit('codex-header','Starting MCP servers (1/8)');flush();
  assert.equal(owner.io.terminalStartupPresented('codex-header'),false,'a startup banner before MCP initialization stays loading');checks++;
  owner.emit('codex-header','\r\n> Ask Codex to do anything');flush();
  assert.equal(owner.io.terminalStartupPresented('codex-header'),true);checks++;
  begin(owner,'codex-update');owner.emit('codex-update','Update available: 0.153 -> 0.154\r\n1. Update now\r\n2. Skip\r\n3. Skip until next version\r\nPress enter to continue');flush();
  assert.equal(owner.io.terminalStartupPresented('codex-update'),true,'an interactive update choice must be revealed for the user');checks++;
  begin(owner,'t1');owner.emit('t1','Ask Codex to do anything');flush();
  begin(child,'t1');let seen=0;
  child.io.onTerminalStartupPresented('t1',()=>seen++);flush();
  assert.equal(seen,1);assert.equal(child.io.terminalStartupPresented('t1'),true);checks++;
  begin(owner,'t2');begin(child,'t2');let after=0;
  child.io.onTerminalStartupPresented('t2',()=>after++);flush();assert.equal(after,0);
  owner.emit('t2','Starting MCP servers');flush();assert.equal(after,0);
  owner.emit('t2','\r\nAsk Codex to do anything');flush();
  assert.equal(after,1,'live readiness is detected with neither parser attached');checks++;
  owner.emit('t2','\r\nAsk Codex to do anything');flush();assert.equal(after,1,'presentation is monotonic and notified once');checks++;
  const isolated=renderer(otherScope);begin(isolated,'t1');let wrongScope=0;
  isolated.io.onTerminalStartupPresented('t1',()=>wrongScope++);flush();assert.equal(wrongScope,0,'another app run cannot settle its reused t1');isolated.close();checks++;
  begin(child,'unrelated');let unrelated=0;child.io.onTerminalStartupPresented('unrelated',()=>unrelated++);
  owner.io.markTerminalStartupPresented('t1');flush();assert.equal(unrelated,0);checks++;
  begin(owner,'closed');begin(child,'closed');let closed=0;
  child.io.onTerminalStartupPresented('closed',()=>closed++);flush();
  owner.io.markTerminalStartupPresented('closed');child.io.endTerminalIO('closed');flush();
  assert.equal(closed,0);assert.equal(child.io.terminalStartupPresented('closed'),false);assert.equal(child.io.terminalIOResources().some(item=>item.id==='closed'),false);checks++;
  begin(owner,'removed-listener');begin(child,'removed-listener');let removed=0;
  const stop=child.io.onTerminalStartupPresented('removed-listener',()=>removed++);flush();stop();
  owner.io.markTerminalStartupPresented('removed-listener');flush();assert.equal(removed,0);checks++;
  const epoch=begin(owner,'stale');owner.io.beginTerminalIO('stale');owner.io.markTerminalStartupPresented('stale',epoch);
  assert.equal(owner.io.terminalStartupPresented('stale'),false);owner.io.endTerminalIO('stale');owner.io.markTerminalStartupPresented('stale');
  assert.equal(owner.io.terminalIOResources().some(item=>item.id==='stale'),false);checks++;
  begin(child,'archives');child.io.attachTerminalSink('archives',{write(_data,done){done?.()}},child.io.beginTerminalIO('archives'));
  assert.equal(child.io.terminalStartupPresented('archives'),false,'archive/parser attachment never counts as live ready output');checks++;
  assert(sent.every(({message})=>Object.keys(message).sort().join(',')==='id,kind,v'&&typeof message.id==='string'),'only protocol kind, version and bounded opaque ID are sent');checks++;
  const attacker=new Channel('spale.terminal-startup.v1.'+scope);
  begin(child,'guarded');let guarded=0;child.io.onTerminalStartupPresented('guarded',()=>guarded++);flush();
  for(const message of [null,[],{v:1,kind:'presented',id:'guarded',history:'private fixture'}, {v:2,kind:'presented',id:'guarded'}, {v:1,kind:'false',id:'guarded'}, {v:1,kind:'presented',id:'../guarded'},{v:1,kind:'presented',id:'g'.repeat(129)}])attacker.postMessage(message);
  flush();assert.equal(guarded,0);attacker.close();checks++;
  const noChannel=renderer(otherScope,false);begin(noChannel,'local');let local=0;
  noChannel.io.onTerminalStartupPresented('local',()=>local++);noChannel.emit('local','Ask Codex to do anything');assert.equal(local,1);noChannel.close();checks++;
  begin(owner,'late');begin(child,'late');let late=0;
  child.io.onTerminalStartupPresented('late',()=>late++);flush();owner.io.markTerminalStartupPresented('late');child.close();flush();assert.equal(late,0,'queued peer callback is inert after HMR disposal');checks++;
  const fresh=renderer(otherScope);begin(fresh,'t1');let staleRun=0;
  fresh.io.onTerminalStartupPresented('t1',()=>staleRun++);flush();assert.equal(staleRun,0,'fresh runtime has neither stored completion nor the old channel scope');fresh.close();checks++;
  owner.close();
  const reloaded=renderer(otherScope,true,owner.hotData);
  assert.equal(reloaded.io.terminalStartupScope(),scope,'dev HMR keeps existing floating windows on the same ephemeral channel');
  assert.equal(reloaded.io.terminalStartupPresented('t1'),false,'HMR retains scope only, not stale process completions');
  reloaded.close();checks++;
  console.log(`terminal startup sync checks: ${checks} passed`);
} finally { owner.close();child.close();flush();assert.equal(peers.size,0,'all channels closed'); }
