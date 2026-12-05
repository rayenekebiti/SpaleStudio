import assert from 'node:assert/strict';
import {runChatFolder,type ChatFolderPorts} from '../src/renderer/lib/automation-chat-folder';
import {beginChatPreferenceChange,isLatestChatPreferenceChange,rememberChatFolder,useChatPreferencesStore} from '../src/renderer/lib/chat-preferences';
import fragment from '../src/shared/automation-additions-chat-folder.json';

let count=0;const test=async(name:string,run:()=>unknown)=>{await run();count++;console.log('PASS '+name);};
function fixture(){
  let state={order:1,folder:'D:/fixture/old'};let pending=false;let calls:string[]=[];let writes=0;
  const p:ChatFolderPorts={snapshot:()=>({...state}),pending:()=>pending,begin:()=>({order:++state.order}),latest:(c:any)=>c.order===state.order,
    remember:path=>{writes++;state.folder=path;},saved:()=>({folder:state.folder,error:''}),active:async()=>{},call:async(name)=>{calls.push(name);return name==='automationNativeExecute'?{approved:true,path:'D:/fixture/new'}:true;}};
  const job=(operation:string,input:any={})=>({sessionId:'session',requestId:crypto.randomUUID(),projectId:'project',rootPath:'D:/fixture',operation,input});
  const read=()=>runChatFolder(p,job('chat_default_folder')) as Promise<any>;
  const set=(revision:string)=>runChatFolder(p,job('chat_default_folder_set',{path:'D:/fixture/new',expectedRevision:revision}));
  return {p,state,read,set,job,calls,writes:()=>writes,pending:(value:boolean)=>{pending=value;}};
}
async function main(){
  await test('read is scoped and successful setter awaits exact native trust acknowledgement',async()=>{const f=fixture();const v=await f.read();assert.equal(v.folder,'D:/fixture/old');assert.equal(v.revision.length,64);const result=await f.set(v.revision);assert.deepEqual(result,{saved:true,path:'D:/fixture/new',existingThreadsChanged:false,trustGranted:false});assert.equal(f.writes(),1);assert.deepEqual(f.calls,['automationCheckPaths','automationNativeExecute']);});
  await test('out-of-project preference is omitted without reading that path',async()=>{const f=fixture();f.state.folder='D:/private/other';const v=await f.read();assert.equal(v.folder,null);assert.equal(v.configured,true);assert.equal(f.calls.length,0);assert(!JSON.stringify(v).includes('private'));});
  await test('open person folder picker is never overwritten',async()=>{const f=fixture();f.pending(true);await assert.rejects(f.read,/picker/);assert.equal(f.calls.length,0);});
  await test('a preference change invalidates the cached revision',async()=>{const f=fixture();const v=await f.read();f.state.order++;await assert.rejects(()=>f.set(v.revision),/revision/);assert.equal(f.writes(),0);});
  await test('newer UI choice while native approval awaits wins',async()=>{const f=fixture();const v=await f.read();f.p.call=async()=>{f.state.order++;return{approved:true,path:'D:/fixture/new'};};await assert.rejects(()=>f.set(v.revision),/newer/);assert.equal(f.writes(),0);});
  await test('picker opened during native approval prevents synchronous save',async()=>{const f=fixture();const v=await f.read();f.p.call=async()=>{f.pending(true);return{approved:true,path:'D:/fixture/new'};};await assert.rejects(()=>f.set(v.revision),/newer/);assert.equal(f.writes(),0);});
  await test('native trust refusal and wrong path never write or grant trust',async()=>{for(const result of [false,{approved:true,path:'D:/other'}]){const f=fixture();const v=await f.read();f.p.call=async()=>result;await assert.rejects(()=>f.set(v.revision),/acknowledged/);assert.equal(f.writes(),0);}});
  await test('lost local persistence acknowledgement never reports saved',async()=>{const f=fixture();const v=await f.read();f.p.saved=()=>({folder:f.state.folder,error:'fixture storage unavailable'});await assert.rejects(()=>f.set(v.revision),/storage unavailable/);});
  await test('opaque revision cannot replay into another access session',async()=>{const f=fixture();const v=await f.read();const job=f.job('chat_default_folder_set',{path:'D:/fixture/new',expectedRevision:v.revision});job.sessionId='other';await assert.rejects(()=>runChatFolder(f.p,job),/revision/);assert.equal(f.writes(),0);});
  await test('the actual preference store preserves provider choices and newest order',()=>{const cache=new Map<string,string>();Object.assign(globalThis,{localStorage:{getItem:(k:string)=>cache.get(k)??null,setItem:(k:string,v:string)=>cache.set(k,v)}});const before=beginChatPreferenceChange();const newer=beginChatPreferenceChange();assert(!isLatestChatPreferenceChange(before));assert(isLatestChatPreferenceChange(newer));rememberChatFolder('D:/fixture/new',newer);rememberChatFolder('D:/fixture/old',before);assert.equal(useChatPreferencesStore.getState().preferences.folder,'D:/fixture/new');assert.equal(cache.size,1);});
  await test('closed finite catalogue uses native always review on mutation',()=>{for(const op of fragment){assert.equal(op.adapter,'chat-folder');assert.equal(op.inputSchema.additionalProperties,false);assert.deepEqual([...op.inputSchema.required].sort(),Object.keys(op.inputSchema.properties).sort());}assert.equal(fragment[1].confirmation,'always');assert.equal(fragment[1].inputSchema.properties.path?.['x-project-path'],true);});
  console.log(`PASS ${count} isolated Chat folder checks; no real profile, folder trust or app action.`);
}
main().catch(error=>{console.error(error);process.exitCode=1;});
