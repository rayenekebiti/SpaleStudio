const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),ts=require('typescript');
const repo=path.resolve(__dirname,'..');let checks=0;const check=(name,value)=>{assert.ok(value,name);checks++;console.log('PASS '+name)};
function load(file,ports={}){const code=ts.transpileModule(fs.readFileSync(path.join(repo,file),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;const m={exports:{}};new Function('require','module','exports',code)(name=>ports[name]??require(name),m,m.exports);return m.exports}
const {captureChatDeletionTargets:capture,deleteCapturedChats:remove}=load('src/renderer/lib/bulk-chat-delete.ts');
async function main(){
let calls=[],scope=true;const all=Array.from({length:205},(_,i)=>({id:'c'+i}));
let targets=await capture(async before=>{calls.push(before);return before?{threads:all.slice(200),more:false,nextBefore:null}:{threads:all.slice(0,200),more:true,nextBefore:'cursor'}},()=>true);
check('captures beyond the 100 rendered rows through native pages',targets.length===205&&calls.length===2);
let confirms=0,deletes=[];let out=await remove(targets,{isCurrent:()=>true,confirm:async()=>{confirms++;return false},remove:async id=>{deletes.push(id);return true}});
check('one cancelled confirmation deletes nothing',confirms===1&&out.cancelled&&deletes.length===0);
const later={id:'later'};out=await remove(targets,{isCurrent:()=>true,confirm:async()=>{all.unshift(later);return true},remove:async id=>{deletes.push(id);return true}});
check('deletes only the captured IDs, preserving newly created conversations',out.deleted===205&&!deletes.includes('later'));
deletes=[];out=await remove(targets,{isCurrent:()=>true,confirm:async()=>true,remove:async id=>{deletes.push(id);return id!=='c1'},errorFor:()=> 'Disk refused deletion'});
check('explicit failure halts immediately and reports acknowledged partial count',out.deleted===1&&deletes.join(',')==='c0,c1'&&out.error==='Disk refused deletion');
confirms=0;out=await remove(targets,{isCurrent:()=>false,confirm:async()=>{confirms++;return true},remove:async()=>true});
check('changed scope cannot open confirmation or delete',confirms===0&&out.deleted===0&&out.error);
let release;scope=true;const pending=remove(targets,{isCurrent:()=>scope,confirm:()=>new Promise(r=>release=r),remove:async()=>{throw Error('must not delete')}});scope=false;release(true);out=await pending;
check('account or project switch during confirmation aborts all deletions',out.deleted===0&&out.error.includes('changed'));
scope=true;out=await remove(targets,{isCurrent:()=>scope,confirm:async()=>true,remove:async()=>{scope=false;return true}});
check('scope change during one acknowledged deletion preserves remaining targets',out.deleted===1&&out.error.includes('changed'));
for(const [name,page] of [['missing more',{threads:[]}],['missing cursor',{threads:[{id:'c'}],more:true}],['duplicate IDs',{threads:[{id:'c'},{id:'c'}],more:false}],['malformed ID',{threads:[{}],more:false}]]){await assert.rejects(()=>capture(async()=>page,()=>true));check('rejects incomplete snapshot: '+name,true)}
let n=0;await assert.rejects(()=>capture(async()=>({threads:[{id:'x'+(++n)}],more:true,nextBefore:'same'}),()=>true));check('repeated pagination cursor cannot silently truncate',n===2);
scope=true;await assert.rejects(()=>capture(async()=>{scope=false;return{threads:[],more:false}},()=>scope));check('scope changes during list load are caught before confirmation',true);
const preferenceStorage=new Map();global.localStorage={getItem:key=>preferenceStorage.get(key)??null,setItem:(key,value)=>preferenceStorage.set(key,value)};
const preferences=load('src/renderer/lib/chat-preferences.ts',{});
const projectStore=require('zustand').create(()=>({currentProject:null}));
const pendingDrafts=new Map();const store=load('src/renderer/stores/chat-store.ts',{'../lib/chat-preferences':preferences,'./project-store':{useProjectStore:projectStore},'../components/terminal/agent-session-gui-drafts':{pendingDrafts,chatDraftKey:id=>'chat:'+id}}).useChatStore;
let response={ok:true},ops=[];global.window={clearTimeout,spalestudio:{chatThreads:async(op,input)=>{ops.push({op,input});return response}}};
check('unloaded chat succeeds only with a native delete acknowledgement',await store.getState().remove('older-page')===true&&ops.length===1&&ops[0].op==='delete');
for(const reply of [{ok:false,error:'Delete failed'},{},null]){response=reply;store.setState({threads:{kept:{id:'kept',status:'running'}},drafts:{kept:{value:'unsent',loaded:true,error:''}}});const result=await store.getState().remove('kept');check('failed or missing native acknowledgement preserves row and draft '+JSON.stringify(reply),result===false&&store.getState().threads.kept&&store.getState().drafts.kept.value==='unsent')}
response={ok:true};pendingDrafts.set('chat:kept',{value:'unsent'});check('acknowledged delete clears exact renderer row and pending draft',await store.getState().remove('kept')&&!store.getState().threads.kept&&!store.getState().drafts.kept&&!pendingDrafts.has('chat:kept'));

const retired={id:'retired',title:'Retired',status:'idle',provider:'claude',items:[{id:'old',seq:1}],draft:'private draft',draftRevision:0,draftAttachments:[]};
store.setState({threads:{retired},selectedId:'retired',items:{},drafts:{}});
const waiting={};window.spalestudio.chatThreads=async(op,input)=>op==='delete'?{ok:true}:new Promise(resolve=>waiting[op]=resolve);
const oldList=store.getState().loadList(),oldOpen=store.getState().open('retired'),oldRename=store.getState().rename('retired','Late name'),oldAttach=store.getState().attach('retired',{name:'late.txt',data:'x'});
await store.getState().remove('retired');
waiting.list({ok:true,threads:[retired],more:false});waiting.get({ok:true,thread:retired});waiting.rename({ok:true,thread:retired});waiting.attach({ok:true,attachment:{id:'late-copy',path:'fixture'}});
await Promise.all([oldList,oldOpen,oldRename,oldAttach]);
store.getState().handleEvent({type:'thread',thread:retired});store.getState().handleEvent({type:'item',threadId:'retired',item:{id:'late',seq:2}});store.getState().select('retired');store.getState().setDraft('retired','must not return');
check('late list/get/rename/attachment/event cannot resurrect deleted data or selection',!store.getState().threads.retired&&!store.getState().items.retired&&!store.getState().drafts.retired&&!store.getState().attachments.retired&&store.getState().selectedId===null&&!pendingDrafts.has('chat:retired'));
window.spalestudio.chatThreads=async()=>({ok:true,threads:[],more:false});await store.getState().loadList();check('fresh reload stays empty without resurrecting the retired selection',store.getState().listLoaded&&Object.keys(store.getState().threads).length===0&&store.getState().selectedId===null);
console.log(JSON.stringify({passed:checks}));}
main().catch(e=>{console.error(e);process.exitCode=1});
