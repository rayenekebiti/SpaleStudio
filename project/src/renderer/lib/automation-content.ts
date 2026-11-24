import { useNotesStore, NOTE_TEMPLATES } from '../stores/notes-store';
import { useDockStore } from '../stores/dock-store';
import { noteEditorRead, noteEditorChange, noteEditorSave, hasAutomationNote, requireNoteClosed, requireNoFloatingNotes } from './automation-note-controller';
import { withinRoot } from './automation-contract';
import { renderMarkdown, escapeHtml } from './sanitize-html';
import { serializeSkillFile, slugify } from '../components/skills/skills-library';
import { importLocalSkill } from '../components/skills/import-local-skill';
import { useProjectStore } from '../stores/project-store';
import type { AutomationContext } from './automation-extended';
import { useFloatingStore } from '../stores/floating-store';
import { requireNoFloatingMemory, memoryEditorRead, memoryEditorEdit, memoryEditorSave, memoryEditorView, hasAutomationMemory } from './automation-memory-controller';
import { requireSkillSourceClosed, requireNoFloatingSkills, updateSkillMetadata } from './automation-skill-source';

type Row=Record<string,any>;
const checked=(result:any)=>{if(result==null||result===false||result.ok===false||result.success===false||result.error)throw Error(result?.error??'The application refused the operation.');return result;};
const revision=async(value:unknown)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(value))))).map(b=>b.toString(16).padStart(2,'0')).join('');
export async function executeContent({job,call,active,signal}:AutomationContext):Promise<unknown> {
  const {input:a,operation:name,rootPath:root}=job;
  const stored=async()=>{const rows=await call('notesGetAll');const note=rows.find((n:Row)=>n.id===a.id);if(!note)throw Error('Unknown note.');return note as Row;};
  const read=async():Promise<Row>=>{
    if(hasAutomationNote(a.id))return {...noteEditorRead(a.id),source:'editor'};
    const note=await stored();return {...note,revision:await revision(note),source:'stored'};
  };
  const skillRequest=(action:string)=>({action,scope:'project',project:root,program:a.program,name:a.slug,...(action==='write'?{content:a.content,expectedSha256:a.expectedSha256,reviewed:true}:action==='uninstall'?{expectedSha256:a.expectedSha256}:{})});
  let detachedIds:unknown=[];
  const windowOwnership=()=>{
    const panels=useFloatingStore.getState().floatingPanels;
    if(name.startsWith('memory_editor_'))requireNoFloatingMemory(detachedIds,panels);
    if(name.startsWith('note_'))requireNoFloatingNotes(detachedIds,panels,a.id);
    if(['skill_draft_body','skill_draft_metadata','skill_draft_delete'].includes(name))requireNoFloatingSkills(detachedIds,panels);
  };
  if(name.startsWith('memory_editor_')||name.startsWith('note_')) {
    detachedIds=await call('floatGetIds');await active();
    if(!Array.isArray(detachedIds)||detachedIds.some(id=>typeof id!=='string'))throw Error('Detached editor ownership is unavailable.');
    if(name.startsWith('memory_editor_')||name.startsWith('note_editor_')||name==='note_read'){
      const panels=useFloatingStore.getState().floatingPanels,note=name.startsWith('note_');
      const candidates=detachedIds.filter(id=>note
        ?(panels[id]?.component==='note-editor'&&panels[id]?.config?.noteId===a.id||id===`dock_note_${a.id}`)
        :panels[id]?.component==='spalecontest-memory'||id==='dock_spale_memory'||id.startsWith('dock_spale_memory_'));
      const selected=a.panelId!==undefined?candidates.find(id=>id===a.panelId):candidates.length===1?candidates[0]:undefined;
      if(a.panelId!==undefined&&!selected)throw Error('The selected detached editor is not a current owner of this content.');
      if(candidates.length>1&&!selected)throw Error('Choose the exact detached editor panelId from lifecycle_read.');
      if(selected){
        if(note?hasAutomationNote(a.id):hasAutomationMemory(a.path))throw Error('A second local editor owns this draft. Keep one owner before automating it.');
        return checked(await call('automationFloatingExecute',job.sessionId,job.requestId,selected));
      }
    }
    windowOwnership();
  }
  if(['skill_draft_body','skill_draft_metadata','skill_draft_delete'].includes(name)) {
    detachedIds=await call('floatGetIds');await active();windowOwnership();
  }
  switch(name) {
    case 'memory_hub_setup_plan': case 'memory_hub_setup':
    case 'memory_hub_sources': case 'memory_hub_discover': case 'memory_hub_register': case 'skill_source_read':
      await active();return checked(await call('automationNativeExecute',job.sessionId,job.requestId));
    case 'skill_source_list': {
      await active();const result=checked(await call('automationNativeExecute',job.sessionId,job.requestId));
      return {...result,sources:result.sources.map((source:Row)=>({...source,suggestedDestinationSlug:slugify(source.name)}))};
    }
    case 'skill_source_adopt': {
      await active();const result=checked(await call('automationNativeExecute',job.sessionId,job.requestId));
      const source=checked(result.source),row=result.selected;
      const namespaces:Record<string,readonly ['user'|'project',string]>={user_claude:['user','claude'],user_codex:['user','codex'],user_agents:['user','agents'],project_claude:['project','claude'],project_agents:['project','agents']};
      const kind=a.source??'user_claude',namespace=namespaces[kind];
      if(!namespace||result.destinationSlug!==a.destinationSlug||row.sourceKind!==kind||row.scope!==namespace[0]||row.program!==namespace[1]||row.sourceId!==a.sourceId||row.sourceRevision!==a.expectedSourceRevision)throw Error('The native source receipt did not match this selection.');
      await active();requireSkillSourceClosed(a.destinationSlug);
      const skill=await importLocalSkill({key:`${namespace[0]}/${namespace[1]}`,scope:namespace[0],program:namespace[1],label:`${namespace[1]} ${namespace[0]} skills`,root:'',rows:[]},
        {name:row.name,title:row.name,path:row.path,modifiedMs:0,placed:false,sha256:source.sha256},root,
        ()=>!signal.aborted&&useProjectStore.getState().currentProject?.metadata.id===job.projectId&&!useProjectStore.getState().isSwitchingProject,
        {content:source.content,sha256:source.sha256,destinationSlug:a.destinationSlug,beforeCreate:async()=>{await active();requireSkillSourceClosed(a.destinationSlug);},createPrivate:(slug,content)=>call('automationCreateSkillDraft',slug,content)});
      return {created:true,slug:skill.slug,path:skill.path,programs:skill.programs,published:skill.published,sourceModified:false};
    }
    case 'note_read': return read();
    case 'note_open': {const note=await stored();await active();windowOwnership();useNotesStore.getState().setActiveNote(a.id);useDockStore.getState().openNoteEditor(a.id,note.title);return {opened:a.id,note:'Read note_editor_read once the editor has mounted.'};}
    case 'note_editor_read': return noteEditorRead(a.id);
    case 'note_editor_select': return noteEditorChange(a.id,a.expectedRevision,{kind:'select',start:a.start,end:a.end});
    case 'note_editor_format': return noteEditorChange(a.id,a.expectedRevision,{kind:'format',format:a.format});
    case 'note_editor_edit': {
      if(a.draft.notebookId!=null&&!(await call('notebooksGetAll')).some((n:Row)=>n.id===a.draft.notebookId))throw Error('Unknown destination notebook.');
      await active();windowOwnership();return noteEditorChange(a.id,a.expectedRevision,{kind:'replace',draft:a.draft});
    }
    case 'note_editor_view': return noteEditorChange(a.id,a.expectedRevision,{kind:'view',mode:a.mode,zen:a.zen});
    case 'note_editor_save': return noteEditorSave(a.id,a.expectedRevision,async(id,draft,baseline)=>{
      const result=checked(await call('automationNoteEditorSave',job.sessionId,job.requestId,id,draft,baseline));
      if(result?.ok!==true||result.note?.id!==id)return false;
      useNotesStore.setState(state=>({notes:state.notes.map(note=>note.id===id?result.note:note)}));return true;
    });
    case 'note_editor_template': {
      const before=noteEditorRead(a.id),template=NOTE_TEMPLATES.find(t=>t.id===a.template);if(!template)throw Error('Unknown note template.');
      const content=before.content.trim()?`${before.content.replace(/\s+$/,'')}\n\n${template.content}`:template.content;
      if(content.length>32000)throw Error('Templated note exceeds the automation text limit.');
      return noteEditorChange(a.id,a.expectedRevision,{kind:'replace',draft:{content,...(!before.content.trim()?{category:template.category}:{})}});
    }
    case 'note_metadata': {
      requireNoteClosed(a.id);const before=await stored();if(await revision(before)!==a.expectedRevision)throw Error('Stored note changed. Read note_read again.');
      if(a.metadata.notebookId!=null&&!(await call('notebooksGetAll')).some((n:Row)=>n.id===a.metadata.notebookId))throw Error('Unknown destination notebook.');
      await active();windowOwnership();requireNoteClosed(a.id);checked(await useNotesStore.getState().updateNote(a.id,a.metadata));return read();
    }
    case 'note_export': {
      const before=await read();if(before.revision!==a.expectedRevision)throw Error('The note changed. Read note_read again.');
      const text=a.format==='markdown'?`# ${before.title}\n\n${before.content}`:
        `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'none'; base-uri 'none'; form-action 'none'"><title>${escapeHtml(before.title)}</title></head><body><h1>${escapeHtml(before.title)}</h1>${renderMarkdown(before.content)}</body></html>`;
      await active();if((await read()).revision!==before.revision)throw Error('The note changed while preparing export. Read it again.');
      windowOwnership();
      return checked(await call('automationExportNote',a.path,a.format,text));
    }
    case 'note_copy_markdown': {
      const before=await read();if(before.revision!==a.expectedRevision)throw Error('The note changed. Read note_read again.');
      const text=`# ${before.title}\n\n${before.content}`;
      await active();windowOwnership();if((await read()).revision!==before.revision)throw Error('The note changed before copying. Read it again.');
      if(await call('clipboardWriteText',text)!==true)throw Error('The OS clipboard could not be written.');return {copied:true,format:'markdown',characters:text.length};
    }
    case 'memory_layout_read': return checked(await call('automationMemoryLayoutRead',a.hub));
    case 'memory_layout_save': return checked(await call('automationMemoryLayoutSave',a.hub,a.expectedRevision,a.positions));
    case 'memory_editor_read': return memoryEditorRead(a.path);
    case 'memory_editor_edit': return memoryEditorEdit(a.path,a.expectedRevision,a.title,a.body);
    case 'memory_editor_save': return memoryEditorSave(a.path,a.expectedRevision,(path,title,body,baseline)=>call('automationMemoryEditorSave',job.sessionId,job.requestId,path,{title,body},baseline));
    case 'memory_editor_view': return memoryEditorView(a.path,a.expectedRevision,a.editing);
    case 'memory_editor_copy_link': {
      const before=memoryEditorRead(a.path);if(before.revision!==a.expectedRevision)throw Error('The Memory draft changed. Read memory_editor_read again.');
      await active();windowOwnership();if(memoryEditorRead(a.path).revision!==before.revision)throw Error('The Memory draft changed before copying. Read it again.');
      if(await call('clipboardWriteText',`[[${before.title}]]`)!==true)throw Error('The OS clipboard could not be written.');return {copied:true,format:'memory-link'};
    }
    case 'skill_project_list': return (await call('skillsScanInstalled',root)).filter((row:Row)=>row.scope==='project'&&withinRoot(row.path,root));
    case 'skill_project_read': return checked(await call('skillsInstalledOperation',skillRequest('read')));
    case 'skill_project_update': await active();return checked(await call('skillsInstalledOperation',skillRequest('write')));
    case 'skill_project_uninstall': await active();return checked(await call('skillsInstalledOperation',skillRequest('uninstall')));
    case 'skill_draft_read': return checked(await call('skillsInstalledOperation',{action:'read',scope:'user',program:'spalestudio',name:a.slug}));
    case 'skill_draft_create': {
      const now=new Date().toISOString();const content=serializeSkillFile({slug:a.slug,title:a.title,description:a.description,category:a.category,author:a.author,created:now,updated:now,published:'draft',programs:[],content:a.content});
      await active();return checked(await call('automationCreateSkillDraft',a.slug,content));
    }
    case 'skill_draft_body': {
      requireSkillSourceClosed(a.slug);
      const source=checked(await call('skillsInstalledOperation',{action:'read',scope:'user',program:'spalestudio',name:a.slug}));
      if(source.sha256!==a.expectedSha256)throw Error('The skill changed. Read skill_draft_read again.');
      const match=source.content.match(/^(?:\uFEFF)?---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/);
      if(!match)throw Error('This skill has no valid front matter. Repair its source in the Skills editor first.');
      await active();windowOwnership();requireSkillSourceClosed(a.slug);return checked(await call('automationUpdateSkillDraft',a.slug,a.expectedSha256,match[0]+a.content));
    }
    case 'skill_draft_metadata': {
      requireSkillSourceClosed(a.slug);
      const source=checked(await call('skillsInstalledOperation',{action:'read',scope:'user',program:'spalestudio',name:a.slug}));
      if(source.sha256!==a.expectedSha256)throw Error('The skill changed. Read skill_draft_read again.');
      const content=updateSkillMetadata(source.content,a.metadata);
      await active();windowOwnership();requireSkillSourceClosed(a.slug);return checked(await call('automationUpdateSkillDraft',a.slug,a.expectedSha256,content));
    }
    case 'skill_draft_delete': requireSkillSourceClosed(a.slug);return checked(await call('automationDeleteSkillDraft',a.slug,a.expectedSha256));
    default: throw Error('Operation has no supported content implementation.');
  }
}
