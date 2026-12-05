import { useAssistStore, openCodeFiles, assistContextKey } from '../stores/assist-store';
import { useFileExplorerStore } from '../stores/file-explorer-store';
import { pathKey, withinRoot } from './automation-contract';
import { assertAssistFiles, assertAssistEdits } from './automation-assist-contract';
import type { AutomationContext } from './automation-extended';

const revision=async(text:string)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text)))).map(b=>b.toString(16).padStart(2,'0')).join('');
async function reviewed(expected:string):Promise<string> {
  const key=assistContextKey();if(await revision(key)!==expected||key!==assistContextKey())throw Error('SpaleAssist conversation or editor context changed. Read assist_context again.');
  if(useAssistStore.getState().busy)throw Error('SpaleAssist already has a turn in progress.');return key;
}
export async function executeAssist({job,active}:AutomationContext):Promise<unknown> {
  const {input:a,operation:name,rootPath:root}=job;
  const message=()=>{const m=useAssistStore.getState().messages.find(m=>m.id===a.messageId);if(!m)throw Error('Unknown SpaleAssist message.');return m;};
  const still=(key:string)=>{if(key!==assistContextKey())throw Error('SpaleAssist changed while the request was being checked. Read assist_context again.');};
  switch(name) {
    case 'assist_context': {
      const key=assistContextKey(),files=openCodeFiles(),s=useAssistStore.getState();
      const contextRevision=await revision(key);still(key);
      return {revision:contextRevision,busy:s.busy,mode:s.mode,messageCount:s.messages.length,conversationScope:'Current app account across all projects',
        files:files.filter(f=>withinRoot(f.path,root)).slice(0,32).map(f=>({path:f.path,length:f.content.length,dirty:f.isDirty,readOnly:!!f.isReadOnly})),
        hasFilesOutsideRoot:files.some(f=>!withinRoot(f.path,root)),moreFiles:files.length>32,
        activePath:withinRoot(useFileExplorerStore.getState().activeFilePath??'',root)?useFileExplorerStore.getState().activeFilePath:null,
        note:'Send uses the existing complete account conversation and every current code editor. Proposed run actions are never executed by this interface.'};
    }
    case 'assist_read': {
      const rows=useAssistStore.getState().messages,kept:unknown[]=[];let size=0;
      for(const m of rows.slice(-a.limit).reverse()){
        const edits=m.edits?.filter(e=>withinRoot(e.path,root)).slice(0,32).map(e=>({path:e.path,hunks:e.hunks,applied:!!e.applied,beforeLength:e.before.length,nextLength:e.next.length}));
        const row={id:m.id,role:m.role,content:m.content.slice(0,16000),contentTruncated:m.content.length>16000,error:m.error?.slice(0,2000),edits,
          moreEdits:(m.edits?.filter(e=>withinRoot(e.path,root)).length??0)>(edits?.length??0),actions:m.actions?.filter(action=>action.kind==='stop'||withinRoot(action.path,root)).slice(0,32)};
        const length=JSON.stringify(row).length;if(size+length>240000)break;size+=length;kept.push(row);
      }
      return {conversationScope:'Current app account across all projects',messages:kept.reverse(),moreMessages:rows.length>kept.length};
    }
    case 'assist_edit_read': {
      const edit=message().edits?.find(e=>pathKey(e.path)===pathKey(a.path));if(!edit)throw Error('No proposed edit for this path.');
      if(edit.before.length+edit.next.length>256000)throw Error('Edit is too large for automation; inspect it in SpaleAssist.');return {...edit};
    }
    case 'assist_mode': {const key=await reviewed(a.expectedRevision);await active();still(key);useAssistStore.getState().setMode(a.mode);return {mode:a.mode};}
    case 'assist_send': {
      const key=await reviewed(a.expectedRevision);assertAssistFiles(openCodeFiles(),a.paths,root);
      const activePath=useFileExplorerStore.getState().activeFilePath;if(activePath&&!a.paths.some((p:string)=>pathKey(p)===pathKey(activePath)))throw Error('Activate one of the reviewed code files before sending to SpaleAssist.');
      if(!a.text.trim())throw Error('Message must contain text.');
      await active();still(key);assertAssistFiles(openCodeFiles(),a.paths,root);
      await useAssistStore.getState().send(a.text,key);
      const latest=useAssistStore.getState().messages.at(-1);if(latest?.error)throw Error(latest.error);
      return {messageId:latest?.id,received:latest?.role==='assistant',applied:false,ran:false};
    }
    case 'assist_apply': case 'assist_apply_all': {
      const key=await reviewed(a.expectedRevision),m=message(),paths=name==='assist_apply'?[a.path]:a.paths;
      const pending=m.edits?.filter(e=>!e.applied)??[];
      if(name==='assist_apply_all'&&(paths.length!==pending.length||pending.some(e=>!paths.some((p:string)=>pathKey(p)===pathKey(e.path)))))throw Error('Apply all requires every pending proposal path exactly once.');
      const edits=assertAssistEdits(m.edits??[],useFileExplorerStore.getState().openFiles,paths,root);
      await active();still(key);assertAssistEdits(m.edits??[],useFileExplorerStore.getState().openFiles,paths,root);
      for(const edit of edits)useAssistStore.getState().applyEdit(m.id,edit.path);
      return {applied:edits.map(e=>e.path),saved:false};
    }
    case 'assist_discard': {
      const key=await reviewed(a.expectedRevision),m=message(),edit=m.edits?.find(e=>pathKey(e.path)===pathKey(a.path));if(!edit||edit.applied)throw Error('No unapplied proposal at this path.');
      await active();still(key);useAssistStore.getState().discardEdit(m.id,edit.path);return {discarded:edit.path};
    }
    case 'assist_clear': {const key=await reviewed(a.expectedRevision);await active();still(key);useAssistStore.getState().clear();return {cleared:true,conversationScope:'Current app account across all projects'};}
    default: throw Error('Operation has no supported SpaleAssist implementation.');
  }
}
