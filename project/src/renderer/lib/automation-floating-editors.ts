import { holdAutomationNote, noteEditorRead, noteEditorStored, noteEditorChange, noteEditorSave, type NotePersist } from './automation-note-controller';
import { memoryEditorOwner, memoryEditorEdit, memoryEditorView, memoryEditorSave, memoryPathKey, type MemoryPersist } from './automation-memory-controller';
import { NOTE_TEMPLATES, useNotesStore } from '../stores/notes-store';
import { withinRoot } from './automation-contract';
import { parseToolWindowState } from './tool-windows';

export interface FloatingEditorRequest {
  transferId:string;panelId:string;component:string;expiresAt:number;expiresInMs?:number;
  job:{sessionId:string;requestId:string;operation:string;input:Record<string,any>;projectId:string;rootPath:string};
}
export interface FloatingEditorPort {
  onAutomationFloatingRequest(callback:(request:FloatingEditorRequest)=>void):()=>void;
  onAutomationFloatingRelease?(callback:(event:{transferId:string})=>void):()=>void;
  automationFloatingCheck(transferId:string,paths:string[]):Promise<boolean>;
  automationFloatingComplete(transferId:string,result:unknown,error?:string):Promise<unknown>;
  automationFloatingDock(transferId:string,component:string,config:unknown):Promise<unknown>;
  automationFloatingSaveNote(transferId:string,draft:unknown,expectedStored:unknown):Promise<{ok:boolean;note?:any}>;
  automationFloatingSaveMemory(transferId:string,draft:{title:string;body:string},expectedStored:unknown):ReturnType<MemoryPersist>;
}
interface Owner {
  read():any;hold():()=>void;transfer?():unknown;
  stored?():unknown;
  change(name:string,input:Record<string,any>):unknown;
  save(expected:string,persist?:NotePersist,memoryPersist?:MemoryPersist):Promise<unknown>;
}
export interface FloatingEditorRuntime {
  identity():{panelId:string;component:string;config:any};
  owner(component:string,config:any):Owner;
  freeze():()=>void;
  notebooks():Promise<Array<{id:number}>>;
  copy(text:string):Promise<boolean>;
  now():number;
}
const noteOperations=new Set(['note_read','note_editor_read','note_editor_select','note_editor_format','note_editor_edit','note_editor_view','note_editor_save','note_editor_template']);
const memoryOperations=new Set(['memory_editor_read','memory_editor_edit','memory_editor_view','memory_editor_save','memory_editor_copy_link']);
export function floatingDraftPaths(component:string,state:any,toolWindowState?:unknown):string[] {
  if(component==='note-editor')return [];
  if(component!=='spalecontest-memory')throw Error('Unsupported detached draft owner.');
  if(typeof state?.path!=='string'||!state.path)throw Error('Open a Memory note before using detached editor controls.');
  const paths=[state.path];
  if(toolWindowState!==undefined){
    const parsed=parseToolWindowState('memory',toolWindowState);
    if(!parsed||parsed.kind!=='memory'||!same(parsed,toolWindowState))throw Error('This Memory view cannot be transferred safely.');
    for(const tab of [...parsed.tabs,...(parsed.active?[parsed.active]:[])])if(tab.kind==='note')paths.push(tab.id);else if(tab.kind==='hub')paths.push(tab.path);
  }
  return [...new Set(paths)];
}
const same=(left:unknown,right:unknown)=>JSON.stringify(left)===JSON.stringify(right);

export async function runFloatingEditorRequest(api:FloatingEditorPort,runtime:FloatingEditorRuntime,request:FloatingEditorRequest,isCurrent:()=>boolean=()=>true):Promise<unknown> {
  const identity=runtime.identity(),{job}=request,a=job.input,name=job.operation;
  if(identity.panelId!==request.panelId||identity.component!==request.component)throw Error('The detached source identity changed.');
  if(name!=='panel_dock'&&!(identity.component==='note-editor'?noteOperations:identity.component==='spalecontest-memory'?memoryOperations:new Set()).has(name))throw Error('Unsupported detached editor operation.');
  if(a.panelId!==undefined&&a.panelId!==identity.panelId)throw Error('The requested editor belongs to another window.');
  if(name==='panel_dock'&&a.id!==identity.panelId)throw Error('The reviewed panel changed.');
  const owner=runtime.owner(identity.component,identity.config),release=owner.hold(),thaw=runtime.freeze();
  const active=async(paths:string[])=>{
    if(!isCurrent()||!Number.isFinite(request.expiresAt)||runtime.now()>=request.expiresAt||!same(runtime.identity(),identity))throw Error('The detached request expired or its owner changed.');
    if(paths.some(path=>!withinRoot(path,job.rootPath)))throw Error('This draft is outside the approved project.');
    if(await api.automationFloatingCheck(request.transferId,paths)!==true)throw Error('The native draft scope was revoked.');
    if(!isCurrent()||runtime.now()>=request.expiresAt||!same(runtime.identity(),identity))throw Error('The detached request expired or its owner changed.');
  };
  try {
    const before=owner.read();
    if(identity.component==='note-editor'&&name!=='panel_dock'&&before.id!==a.id)throw Error('This detached window owns another Note.');
    if(identity.component==='spalecontest-memory'&&name!=='panel_dock'&&memoryPathKey(before.path??'')!==memoryPathKey(a.path??''))throw Error('This detached window owns another Memory note.');
    const view=name==='panel_dock'?owner.transfer?.():undefined;
    await active(floatingDraftPaths(identity.component,before,view));
    if(owner.read().revision!==before.revision)throw Error('The detached draft changed during scope verification. Read it again.');
    if(name.endsWith('_read')||name==='note_read')return {...before,panelId:identity.panelId,source:'detached-editor'};
    const expected=name==='panel_dock'?a.expectedDraftRevision:a.expectedRevision;
    if(expected!==before.revision)throw Error('Review the exact detached draft revision before changing or docking it.');
    if(before.saving)throw Error('This draft is saving. Wait for that write to finish and read it again.');
    if(name==='panel_dock'){
      if(before.dirty)throw Error('Save this exact detached draft with its editor_save operation before docking.');
      await active(floatingDraftPaths(identity.component,before,view));
      if(owner.read().revision!==before.revision||!same(owner.transfer?.(),view))throw Error('The detached draft or view changed before adoption.');
      const config={...identity.config,...(view?{toolWindowState:view,reviewedRestore:true}:{}),automationDraftTransfer:{transferId:request.transferId,component:identity.component,state:before,...(identity.component==='note-editor'?{expectedStored:owner.stored?.()}: {})}};
      return await api.automationFloatingDock(request.transferId,identity.component,config);
    }
    if(name==='note_editor_edit'&&a.draft.notebookId!=null){
      if(!(await runtime.notebooks()).some(row=>row.id===a.draft.notebookId))throw Error('Unknown destination notebook.');
      await active([]);if(owner.read().revision!==before.revision)throw Error('The Note changed while checking its notebook.');
    }
    let result:unknown;
    if(name.endsWith('_save'))result=before.dirty?await owner.save(expected,identity.component==='note-editor'?async(id,draft,baseline)=>{
      if(!baseline)throw Error('The loaded Note baseline is unavailable. Reopen the note.');
      const saved=await api.automationFloatingSaveNote(request.transferId,draft,baseline);
      if(!saved?.ok||saved.note?.id!==id)return false;
      useNotesStore.setState(state=>({notes:state.notes.map(note=>note.id===id?saved.note:note)}));
      return true;
    }:undefined,identity.component==='spalecontest-memory'?async(_path,title,body,baseline)=>api.automationFloatingSaveMemory(request.transferId,{title,body},baseline):undefined):before;
    else if(name==='memory_editor_copy_link'){
      if(!await runtime.copy(`[[${before.title}]]`))throw Error('The OS clipboard could not be written.');
      result={copied:true,format:'memory-link'};
    }else result=owner.change(name,a);
    await active(floatingDraftPaths(identity.component,owner.read()));
    return {...result as object,panelId:identity.panelId,source:'detached-editor'};
  }finally{release();thaw();}
}

export function startFloatingEditorResponder(api:FloatingEditorPort,runtime:FloatingEditorRuntime):()=>void {
  let disposed=false,pending:string|undefined,unlock:(()=>void)|undefined;
  const release=(id?:string)=>{if(id!==pending)return;pending=undefined;unlock?.();unlock=undefined;};
  const offRelease=api.onAutomationFloatingRelease?.(event=>release(event.transferId));
  const off=api.onAutomationFloatingRequest(request=>{
    if(request.panelId!==runtime.identity().panelId)return;
    if(pending||disposed){void api.automationFloatingComplete(request.transferId,null,'The detached editor is busy.').catch(()=>{});return;}
    pending=request.transferId;
    if(request.expiresAt===undefined&&Number.isFinite(request.expiresInMs))request={...request,expiresAt:runtime.now()+Math.min(30000,Math.max(0,request.expiresInMs!))};
    const releases:Array<()=>void>=[];
    const locked=(acquire:()=>()=>void)=>{const done=acquire();let used=false;const finish=()=>{if(!used){used=true;done();}};releases.push(finish);return finish;};
    const timer=setTimeout(()=>release(request.transferId),Math.max(0,Math.min(30000,request.expiresAt-runtime.now())));
    unlock=()=>{clearTimeout(timer);for(const finish of releases)finish();};
    const bounded:FloatingEditorRuntime={...runtime,freeze:()=>locked(runtime.freeze),owner:(component,config)=>{const owner=runtime.owner(component,config);return {...owner,hold:()=>locked(()=>owner.hold())};}};
    void (async()=>{
      try {
        const result=await runFloatingEditorRequest(api,bounded,request,()=>!disposed&&pending===request.transferId);
        if(request.job.operation!=='panel_dock')await api.automationFloatingComplete(request.transferId,result);
      }catch(error){await api.automationFloatingComplete(request.transferId,null,String(error).slice(0,600)).catch(()=>{});}
      finally{release(request.transferId);}
    })();
  });
  return()=>{disposed=true;off();offRelease?.();release(pending);};
}

export function floatingEditorOwner(component:string,config:any):Owner {
  if(component==='note-editor'){
    const id=config?.noteId;if(!Number.isSafeInteger(id))throw Error('The detached Note identity is unavailable.');
    return {read:()=>noteEditorRead(id),stored:()=>noteEditorStored(id),hold:()=>holdAutomationNote(id),save:(expected,persist)=>noteEditorSave(id,expected,persist),change:(name,a)=>{
      if(name==='note_editor_select')return noteEditorChange(id,a.expectedRevision,{kind:'select',start:a.start,end:a.end});
      if(name==='note_editor_format')return noteEditorChange(id,a.expectedRevision,{kind:'format',format:a.format});
      if(name==='note_editor_edit')return noteEditorChange(id,a.expectedRevision,{kind:'replace',draft:a.draft});
      if(name==='note_editor_view')return noteEditorChange(id,a.expectedRevision,{kind:'view',mode:a.mode,zen:a.zen});
      if(name==='note_editor_template'){
        const before=noteEditorRead(id),template=NOTE_TEMPLATES.find(t=>t.id===a.template);if(!template)throw Error('Unknown note template.');
        const content=before.content.trim()?`${before.content.replace(/\s+$/,'')}\n\n${template.content}`:template.content;
        if(content.length>32000)throw Error('Templated note exceeds the automation text limit.');
        return noteEditorChange(id,a.expectedRevision,{kind:'replace',draft:{content,...(!before.content.trim()?{category:template.category}:{})}});
      }
      throw Error('Unsupported detached Note mutation.');
    }};
  }
  if(component==='spalecontest-memory'){
    const owner=memoryEditorOwner(config?.toolInstanceId??'dock_spale_memory');
    return {...owner,save:(expected,_persist,memoryPersist)=>memoryEditorSave(owner.read().path!,expected,memoryPersist),change:(name,a)=>{
      if(name==='memory_editor_edit')return memoryEditorEdit(a.path,a.expectedRevision,a.title,a.body);
      if(name==='memory_editor_view')return memoryEditorView(a.path,a.expectedRevision,a.editing);
      throw Error('Unsupported detached Memory mutation.');
    }};
  }
  throw Error('Unsupported detached editor component.');
}
