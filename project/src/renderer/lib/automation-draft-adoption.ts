import { hasAutomationNote, noteEditorRead, noteEditorChange } from './automation-note-controller';
import { hasAutomationMemory, memoryEditorOwner, memoryEditorView } from './automation-memory-controller';
import { useNotesStore } from '../stores/notes-store';
import { floatingDraftPaths } from './automation-floating-editors';
import { freezeAgentWindowInput } from './agent-draft-close';

const noteDraft=(value:any)=>JSON.stringify([value.id,value.title,value.content,typeof value.tags==='string'?JSON.parse(value.tags):value.tags,value.category,value.notebookId??null]);
const memoryDraft=(value:any)=>JSON.stringify([value.path,value.title,value.body]);

export async function prepareAutomationDraftAdoption(component:string,config:any):Promise<null|{config:any;adopt:()=>Promise<void>;release:()=>void}> {
  const transfer=config?.automationDraftTransfer;if(!transfer)return null;
  const state=transfer.state;
  if(transfer.component!==component||!state||state.dirty!==false||state.saving!==false)throw Error('The returned draft has no clean save acknowledgement.');
  floatingDraftPaths(component,state,config.toolWindowState);
  if(component==='note-editor'){
    if(state.id!==config.noteId||hasAutomationNote(state.id))throw Error('The main window already owns this Note draft. The detached window was kept.');
    const stored=(await window.spalestudio.notesGetAll()).find(row=>row.id===state.id);
    if(!stored||stored.userId!==transfer.expectedStored?.userId||noteDraft(stored)!==noteDraft(state))throw Error('The saved Note changed before adoption. The detached draft was kept.');
    useNotesStore.setState(current=>({notes:[...current.notes.filter(row=>row.id!==stored.id),stored]}));
  }else if(component==='spalecontest-memory'){
    if(hasAutomationMemory(state.path))throw Error('The main window already owns this Memory draft. The detached window was kept.');
    try {memoryEditorOwner(config.toolInstanceId??'dock_spale_memory');throw Error('The destination Memory window already owns another note.');}
    catch(error){if(!String(error).includes('no unique mounted draft owner'))throw error;}
    const stored=await window.spalestudio.memoryNoteGet(state.path);
    if(!stored||stored.title!==state.title||stored.body!==state.body)throw Error('The saved Memory changed before adoption. The detached draft was kept.');
  }else throw Error('Unsupported detached draft adoption.');
  const {automationDraftTransfer:_,...metadata}=config;
  const release=freezeAgentWindowInput(document.getElementById('root'));
  return {config:metadata,release,adopt:async()=>{
    const deadline=Date.now()+4500;
    while(Date.now()<deadline){
      let mounted=false;
      if(component==='note-editor')mounted=hasAutomationNote(state.id);
      else {try{mounted=memoryEditorOwner(metadata.toolInstanceId??'dock_spale_memory').read().path===state.path;}catch{}}
      if(mounted){
        if(component==='note-editor'){
          let current=noteEditorRead(state.id);
          if(current.dirty||current.saving||noteDraft(current)!==noteDraft(state))throw Error('Destination Note content differs. Both owners were kept for inspection.');
          noteEditorChange(state.id,current.revision,{kind:'view',mode:state.mode,zen:state.zen});
          await new Promise(resolve=>setTimeout(resolve,0));
          if(state.mode!=='preview'){current=noteEditorRead(state.id);noteEditorChange(state.id,current.revision,{kind:'select',start:state.start,end:state.end});}
          current=noteEditorRead(state.id);
          if(current.dirty||current.saving||noteDraft(current)!==noteDraft(state))throw Error('Destination Note changed before acknowledgement.');
          const stored=(await window.spalestudio.notesGetAll()).find(row=>row.id===state.id);
          if(!stored||stored.userId!==transfer.expectedStored?.userId||noteDraft(stored)!==noteDraft(state))throw Error('Stored Note changed while its destination mounted. Its source remains open.');
        }else {
          const owner=memoryEditorOwner(metadata.toolInstanceId??'dock_spale_memory'),current=owner.read();
          if(current.dirty||current.saving||memoryDraft(current)!==memoryDraft(state))throw Error('Destination Memory content differs. Both owners were kept for inspection.');
          if(JSON.stringify(owner.transfer())!==JSON.stringify(metadata.toolWindowState))throw Error('Destination Memory tabs changed before acknowledgement.');
          memoryEditorView(state.path,current.revision,state.editing);
          const stored=await window.spalestudio.memoryNoteGet(state.path);
          if(!stored||stored.title!==state.title||stored.body!==state.body)throw Error('Stored Memory changed while its destination mounted. Its source remains open.');
        }
        return;
      }
      await new Promise(resolve=>setTimeout(resolve,20));
    }
    throw Error('The destination editor did not acknowledge adoption. Its detached draft remains open.');
  }};
}
