const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict'),ts=require('typescript');
const root=path.resolve(__dirname,'..'),cache=new Map(),storage=new Map();
const context=vm.createContext({console,Date,Map,Set,Promise,setTimeout,clearTimeout,setInterval,clearInterval,crypto:require('node:crypto').webcrypto,
  localStorage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},window:{spalestudio:{}}});
function load(rel){if(cache.has(rel))return cache.get(rel);const exports={};cache.set(rel,exports);const source=fs.readFileSync(path.join(root,rel),'utf8');const code=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  const resolve=id=>{if(id==='zustand')return require('zustand');if(id==='react')return {useSyncExternalStore:()=>{throw Error('No subscriptions in this fixture');}};
    if(id==='./settings-store')return {useSettingsStore:{getState:()=>({settings:{}})}};
    if(id.includes('/lib/notify/'))return {};
    assert(id.startsWith('.'),id);return load(path.posix.normalize(path.posix.join(path.posix.dirname(rel),id+'.ts')));};
  vm.runInContext('(function(exports,require){'+code+'\n})',context,{filename:rel})(exports,resolve);return exports;}
const {useNotificationStore:store}=load('src/renderer/stores/notification-store.ts');
const notice={id:'fixture-notification',type:'notify-info',read:false};
store.setState({history:[notice],unreadCount:1});store.getState().markRead(notice.id);assert.equal(store.getState().unreadCount,0);assert.equal(store.getState().history[0].read,true);
store.setState({history:[notice],unreadCount:1});store.getState().clearAll();assert.equal(store.getState().history.length,0);assert.equal(store.getState().unreadCount,0);
const single=fs.readFileSync(path.join(root,'src/renderer/lib/automation.ts'),'utf8'),bulk=fs.readFileSync(path.join(root,'src/renderer/lib/automation-extended.ts'),'utf8');
assert.match(single,/case 'notifications_read':[^\n]*markRead\(a\.id\)/);assert.match(bulk,/case 'notifications_clear':[^\n]*clearAll\(\)/);
console.log('PASS notification automation: the actual store marks one read and clears history, both locally.');
