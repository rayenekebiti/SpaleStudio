const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict'),ts=require('typescript');
const{createStore}=require('zustand/vanilla');const root=path.resolve(__dirname,'..'),cache=new Map();let checks=0,time=100;
const ctx=vm.createContext({console,performance:{now:()=>time},Map,Set,Date,Promise,setTimeout,clearTimeout});
function load(rel){if(cache.has(rel))return cache.get(rel);const exports={};cache.set(rel,exports);const src=fs.readFileSync(path.join(root,rel),'utf8').replaceAll('import.meta.hot','undefined');const code=ts.transpileModule(src,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;const require=id=>{assert(id.startsWith('.'),id);return load(path.posix.normalize(path.posix.join(path.posix.dirname(rel),id+'.ts')))};vm.runInContext('(function(exports,require){'+code+'\n})',ctx,{filename:rel})(exports,require);return exports;}
const check=(name,condition)=>{assert(condition,name);checks++;console.log('PASS '+name)},clone=v=>JSON.parse(JSON.stringify(v));
(async()=>{
 const{Model}=await import('flexlayout-react');const journal=load('src/renderer/lib/lifecycle-journal.ts'),observer=load('src/renderer/lib/observe-lifecycle.ts'),close=load('src/renderer/lib/terminal-close.ts'),shared=load('src/shared/lifecycle-journal.ts');
 assert.deepEqual(clone(shared.LIFECYCLE_SCHEMA),JSON.parse(fs.readFileSync(path.join(root,'src-tauri/src/lifecycle-schema.json'),'utf8')));checks++;console.log('PASS Native and renderer lifecycle word schema match exactly');
 const secret='private-secret-C:/Users/alice/token-123';const make=value=>createStore(()=>value),surface={};
 const sources={
 project:make({currentProject:{metadata:{id:'project-'+secret,name:secret}}}),settings:make({loaded:true,settings:{privacy:{localDiagnostics:false}}}),
 rows:make({entries:[{key:'row-'+secret,kind:'terminals',workspaceId:'saved-'+secret,name:secret,contents:['terminals']}],activeKey:'row-'+secret}),
 terminals:make({sessions:[{id:'terminal-'+secret,type:'agent',name:secret,cwd:secret,shell:secret,workspaceId:'saved-'+secret,launchState:'queued',isActive:true}],activeId:'terminal-'+secret}),
 dock:make({model:Model.fromJson({global:{},layout:{type:'row',children:[{type:'tabset',id:'main',active:true,children:[{type:'tab',id:'tab-'+secret,component:'terminal',name:secret,config:{sessionId:'terminal-'+secret,ownerRowKey:'row-'+secret,prompt:secret}}]}]}})}),
 floating:make({floatingPanels:{}}),destination:make({open:null}),launch:make({launch:null}),swarm:make({swarms:{}}),terminalCloses:close.subscribeTerminalCloses,
 };
 const stop=observer.observeLifecycle(sources,surface),reader=surface.__spaleLifecycleJournal;
 let snapshot=reader.read();check('Mounted DEV reader reflects the exact supplied store counts',snapshot.mounted&&snapshot.current.workspaceCount===1&&snapshot.current.windowCount===1&&snapshot.current.terminalCount===1);
 check('Names, paths, prompts and real IDs never enter exported journal',!JSON.stringify(snapshot).includes(secret)&&!JSON.stringify(snapshot).includes('C:/')&&snapshot.events.some(e=>e.entity==='terminal'&&e.phase==='queued'));
 const terminal=snapshot.events.find(e=>e.entity==='terminal'&&e.action==='observed');const workspace=snapshot.events.find(e=>e.entity==='workspace');check('Ephemeral numeric owner aliases connect terminal to its workspace',typeof terminal.ref==='number'&&terminal.owner===workspace.ref);
 sources.terminals.setState(s=>({sessions:s.sessions.map(t=>({...t,launchState:'starting'}))}));snapshot=reader.read();check('Mutating mounted source records state immediately without polling',snapshot.events.at(-1).phase==='starting');
 const count=snapshot.total;sources.terminals.setState(s=>({sessions:s.sessions.map(t=>({...t,name:secret+'changed',cwd:'D:/another-private'}))}));check('Sensitive-only metadata changes create no technical event',reader.read().total===count);
 let done;const task=close.trackTerminalClose('terminal-'+secret,()=>new Promise(resolve=>done=resolve));await Promise.resolve();check('Actual close tracker records closing before acknowledgement',reader.read().events.at(-1).action==='closing');done();await task;check('Actual close acknowledgement records closed with same numeric terminal',reader.read().events.at(-1).phase==='closed'&&reader.read().events.at(-1).ref===terminal.ref);
 await close.trackTerminalClose('terminal-'+secret,()=>Promise.reject(new Error(secret))).catch(()=>{});check('Failed close records only fixed failed state, never raw error',reader.read().events.at(-1).phase==='failed'&&!JSON.stringify(reader.read()).includes(secret));
 for(let i=0;i<320;i++){time++;sources.terminals.setState(s=>({sessions:s.sessions.map(t=>({...t,launchState:i%2?'queued':'starting'}))}));}snapshot=reader.read();check('Local timeline is capped at 256 with truthful omitted count',snapshot.events.length===256&&snapshot.omitted===snapshot.total-256&&snapshot.omitted>0);
 snapshot.events[0].phase=secret;snapshot.current.workspaceCount=0;check('Read snapshots are copies and cannot mutate journal state',!JSON.stringify(reader.read()).includes(secret)&&reader.read().current.workspaceCount===1);
 const hostile={schema:1,elapsedMs:1,total:1000,message:secret,events:Array.from({length:1000},(_,i)=>({seq:i+1,atMs:1,entity:'terminal',action:'state',ref:1,phase:'queued',name:secret,path:secret,token:secret}))};const safe=shared.sanitizeLifecycleTimeline(hostile);check('Sanitizer rebuilds bounded events and removes nested arbitrary content',safe.events.length===64&&!JSON.stringify(safe).includes(secret));
 hostile.events=[{seq:1,atMs:1,entity:secret,action:'state',ref:1},{seq:2,atMs:1,entity:'terminal',action:secret,ref:1},{seq:3,atMs:1,entity:'terminal',action:'state',ref:secret},{seq:4,atMs:1,entity:'terminal',action:'state',ref:1,kind:secret,phase:secret}];const invalid=shared.sanitizeLifecycleTimeline(hostile);check('Unknown words and malformed numeric identities never cross boundary',invalid.events.length===1&&!('phase'in invalid.events[0])&&!('kind'in invalid.events[0]));
 sources.project.setState({currentProject:{metadata:{id:'replacement-'+secret,name:secret}}});check('Project replacement records a new numeric project witness',reader.read().events.some(e=>e.entity==='project'&&e.action==='state'&&e.ref!==snapshot.events.find(x=>x.entity==='project')?.ref));
 stop();const after=reader.read().total;check('Unmount removes DEV reader and invalidates retained reader',!surface.__spaleLifecycleJournal&&!reader.read().mounted);sources.rows.setState({entries:[],activeKey:null});check('Unmounted stores no longer append events',reader.read().total===after);
 const replacement={...sources,rows:make({entries:[],activeKey:null}),terminals:make({sessions:[],activeId:null})};const off=observer.observeLifecycle(replacement,surface);const fresh=surface.__spaleLifecycleJournal;check('Remount baseline is observed, never fabricated user-added events',fresh.read().events.filter(e=>e.seq>after).every(e=>e.action!=='added'));const initial=fresh.read().total;sources.rows.setState({entries:[{key:secret,kind:'swarm',contents:['swarm']}],activeKey:secret});check('Replacement observer ignores retired store references',fresh.read().total===initial&&fresh.read().current.workspaceCount===0);replacement.rows.setState({entries:[{key:secret,kind:'board',contents:['board']}],activeKey:secret});check('Replacement observer reads its actual new stores',fresh.read().current.workspaceCount===1&&fresh.read().events.some(e=>e.entity==='workspace'&&e.kind==='board'));off();
 const prod=observer.observeLifecycle(replacement);check('Production observer has no DEV global reader',!surface.__spaleLifecycleJournal);prod();
 const local=load('src/renderer/lib/local-technical-history.ts');
 replacement.settings.setState({loaded:true,settings:{privacy:{localDiagnostics:false}}});
 const offLocal=observer.observeLifecycle(replacement,undefined,surface);
 check('Production local reader requires explicit opt-in',!surface.__spaleLifecycleJournal);
 replacement.settings.setState({settings:{privacy:{localDiagnostics:true}}});
 const fullReader=surface.__spaleLifecycleJournal;
 check('Enabling local recording exposes a safe full reader and current baseline',fullReader?.readFull().enabled&&fullReader.readFull().events.some(e=>e.entity==='workspace'));
 local.clearLocalTechnicalHistory();check('Clear removes history without manufacturing a new baseline',fullReader.readFull().events.length===0);
 replacement.rows.setState({entries:[{key:'new-private',kind:'memory',contents:['memory']}],activeKey:'new-private'});
 check('Local full reader includes newly changed workspace metadata without raw names',fullReader.readFull().events.some(e=>e.kind==='memory')&&!JSON.stringify(fullReader.readFull()).includes('new-private'));
 replacement.settings.setState({settings:{privacy:{localDiagnostics:false}}});
 check('Revoking local recording removes production global and clears data',!surface.__spaleLifecycleJournal&&fullReader.readFull().events.length===0);
 offLocal();check('A retained reader cannot inspect later history after owner unmount',fullReader.readFull()===null);

 console.log(checks+' lifecycle journal checks passed; no native/transport actions');
})().catch(error=>{console.error(error);process.exitCode=1});
