export interface NoteDraft { title:string; content:string; tags:string[]; category:string; notebookId:number|null }
export type NotePersist=(id:number,draft:NoteDraft,expectedStored:unknown)=>Promise<boolean>;
export interface NoteEditorState extends NoteDraft { id:number; dirty:boolean; saving:boolean; mode:'edit'|'preview'|'split'; zen:boolean; start:number; end:number }
export interface NoteEditorController {
  read:()=>NoteEditorState;
  replace:(draft:Partial<NoteDraft>,start?:number,end?:number)=>void;
  select:(start:number,end:number)=>void;
  view:(mode:NoteEditorState['mode'],zen:boolean)=>void;
  save:(persist?:NotePersist)=>Promise<boolean>;
  hold?:()=>()=>void;
  stored?:()=>unknown;
}
type Entry={controller:NoteEditorController;generation:string;serial:number;last:string};
const editors=new Map<number,Set<Entry>>();
export function registerAutomationNote(id:number,controller:NoteEditorController):()=>void {
  const entry={controller,generation:crypto.randomUUID(),serial:0,last:''};
  const rows=editors.get(id)??new Set<Entry>();rows.add(entry);editors.set(id,rows);
  return ()=>{rows.delete(entry);if(!rows.size)editors.delete(id);};
}
export function hasAutomationNote(id:number):boolean {return !!editors.get(id)?.size;}
export function requireNoteClosed(id:number):void {
  if(hasAutomationNote(id))throw Error('This note has an open editor. Use its revision-checked note_editor operations, or close the editor before changing the stored note.');
}
export function requireNotebookClosed(id:number):void {
  for(const rows of editors.values())for(const row of rows)if(row.controller.read().notebookId===id)throw Error('A note in this notebook has an open editor. Close its editor before deleting the notebook.');
}
export function requireNoFloatingNotes(ids:unknown,panels:Record<string,{component:string;config?:{noteId?:number}}>,noteId?:number):void {
  if(!Array.isArray(ids)||ids.some(id=>typeof id!=='string'))throw Error('Cannot verify detached Notes editors. Try again once window state is available.');
  for(const id of new Set([...ids,...Object.keys(panels)])){
    const panel=panels[id],match=/^dock_note_(\d+)$/.exec(id);
    if(!panel&&!match)throw Error('Detached editor ownership is unknown. Dock that window before automating Notes.');
    if(match||panel?.component==='note-editor'){
      const selected=match?Number(match[1]):panel?.config?.noteId;
      if(noteId===undefined||selected===undefined||selected===noteId)throw Error('Dock this detached Note editor before automating it. Its live draft belongs to another renderer.');
    }
  }
}
function entry(id:number):Entry {
  const rows=editors.get(id);if(!rows?.size)throw Error('Open this note in its editor first.');
  if(rows.size!==1)throw Error('This note is open in multiple editors. Keep one editor before automating it.');
  return rows.values().next().value!;
}
function snapshot(e:Entry) {
  const state=e.controller.read(),encoded=JSON.stringify(state);
  if(encoded!==e.last){e.last=encoded;e.serial++;}
  return {...state,tags:[...state.tags],revision:`${e.generation}:${e.serial}`};
}
export function noteEditorRead(id:number){return snapshot(entry(id));}
export function noteEditorStored(id:number):unknown {return entry(id).controller.stored?.();}
export function holdAutomationNote(id:number):()=>void {
  const owner=entry(id);if(!owner.controller.hold)throw Error('This Note owner does not support acknowledged detached operations.');
  return owner.controller.hold();
}
function checked(id:number,expected:string) {
  const e=entry(id),state=snapshot(e);
  if(state.revision!==expected)throw Error('The note draft, selection or view changed. Read note_editor_read again.');
  if(state.saving)throw Error('The note is currently saving. Read it again after that write completes.');
  return {e,state};
}
function selection(content:string,start:number,end:number) {
  if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<start||end>content.length)throw Error('Selection is outside the current note.');
}
export function noteWrap(content:string,start:number,end:number,prefix:string,suffix='',placeholder='') {
  selection(content,start,end);const picked=content.slice(start,end)||placeholder;
  return {content:content.slice(0,start)+prefix+picked+suffix+content.slice(end),start:start+prefix.length,end:start+prefix.length+picked.length};
}
export function noteLinePrefix(content:string,start:number,end:number,marker:string,placeholder='') {
  selection(content,start,end);const from=content.lastIndexOf('\n',start-1)+1,to=content.indexOf('\n',end)===-1?content.length:content.indexOf('\n',end);
  const marked=(content.slice(from,to)||placeholder).split('\n').map((line,index)=>{const p=marker==='1. '?`${index+1}. `:marker;return line.startsWith(p)?line:p+line;}).join('\n');
  return {content:content.slice(0,from)+marked+content.slice(to),start:from,end:from+marked.length};
}
export function noteInsert(content:string,start:number,end:number,text:string) {
  selection(content,start,end);return {content:content.slice(0,start)+text+content.slice(end),start:start+text.length,end:start+text.length};
}
export const NOTE_FORMATS=['bold','italic','strike','heading1','heading2','heading3','bullet','numbered','checklist','inline_code','code_block','link','quote','table','divider'] as const;
export function formatNote(content:string,start:number,end:number,format:string) {
  const wrap:Record<string,[string,string,string]>={bold:['**','**','bold'],italic:['*','*','italic'],strike:['~~','~~','strike'],inline_code:['`','`','code'],link:['[','](url)','link text']};
  const line:Record<string,[string,string]>={heading1:['# ','Heading'],heading2:['## ','Heading'],heading3:['### ','Heading'],bullet:['- ','item'],numbered:['1. ','item'],checklist:['- [ ] ','task'],quote:['> ','quote']};
  const block:Record<string,string>={code_block:'\n```\n\n```\n',table:'\n| Column | Column |\n| --- | --- |\n| Cell | Cell |\n',divider:'\n\n---\n\n'};
  if(wrap[format])return noteWrap(content,start,end,...wrap[format]);
  if(line[format])return noteLinePrefix(content,start,end,...line[format]);
  if(block[format])return noteInsert(content,start,end,block[format]);
  throw Error('Unsupported note format.');
}
export function noteEditorChange(id:number,expected:string,action:{kind:'select';start:number;end:number}|{kind:'format';format:string}|{kind:'replace';draft:Partial<NoteDraft>}|{kind:'view';mode:NoteEditorState['mode'];zen:boolean}) {
  const {e,state}=checked(id,expected);
  if(action.kind==='select'){selection(state.content,action.start,action.end);e.controller.select(action.start,action.end);}
  else if(action.kind==='view')e.controller.view(action.mode,action.zen);
  else if(action.kind==='replace')e.controller.replace(action.draft);
  else {const next=formatNote(state.content,state.start,state.end,action.format);if(next.content.length>32000)throw Error('Formatted note exceeds the automation text limit.');e.controller.replace({content:next.content},next.start,next.end);}
  return snapshot(e);
}
export async function noteEditorSave(id:number,expected:string,persist?:NotePersist) {
  const {e}=checked(id,expected);if(!await e.controller.save(persist))throw Error('The note could not be saved, or changed during its save. Its draft was kept.');return snapshot(e);
}
