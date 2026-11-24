export interface MemoryEditorState {path:string|null;title:string;body:string;dirty:boolean;saving:boolean;editing:boolean}
export type MemoryPersist=(path:string,title:string,body:string,expectedStored:unknown)=>Promise<{ok:boolean;error?:string;id?:string;renamed?:boolean;note?:string}>;
export interface MemoryEditorController {read:()=>MemoryEditorState;edit:(title:string,body:string)=>void;view:(editing:boolean)=>void;save:(persist?:MemoryPersist)=>Promise<boolean>;hold?:()=>()=>void;transfer?:()=>unknown}
type Entry={key:string;controller:MemoryEditorController;mounted:boolean;generation:string;serial:number;last:string};
const editors=new Map<string,Entry>();
export function memoryPathKey(path:string):string {
  const parts:string[]=[];
  for(const part of path.replace(/\\/g,'/').toLowerCase().split('/')) {
    if(!part||part==='.')continue;
    if(part==='..'){if(parts.length>1)parts.pop();else parts.push(part);}else parts.push(part);
  }
  return parts.join('/');
}
export function registerAutomationMemory(key:string,controller:MemoryEditorController):()=>void {
  const entry:Entry={key,controller,mounted:true,generation:crypto.randomUUID(),serial:0,last:''};editors.set(key,entry);
  return ()=>{if(editors.get(key)!==entry)return;entry.mounted=false;settleAutomationMemory(key);};
}
export function settleAutomationMemory(key:string):void {
  const entry=editors.get(key);if(!entry||entry.mounted)return;
  const state=entry.controller.read();if(!state.dirty&&!state.saving)editors.delete(key);
}
export function requireNoFloatingMemory(ids:unknown,panels:Record<string,{component:string}>):void {
  if(!Array.isArray(ids)||ids.some(id=>typeof id!=='string'))throw Error('Cannot verify detached Memory editors. Try again once window state is available.');
  for(const id of new Set([...ids,...Object.keys(panels)]))if(id==='dock_spale_memory'||id.startsWith('dock_spale_memory_')||!panels[id]||panels[id].component==='spalecontest-memory')throw Error('Dock detached Memory windows before automating Memory notes. Their live drafts are owned by another renderer.');
}
export function requireMemoryEditorsClosed(path:string,ids:unknown,panels:Record<string,{component:string}>):void {
  requireNoFloatingMemory(ids,panels);
  for(const entry of editors.values()){
    const state=entry.controller.read();
    if(state.path&&memoryPathKey(state.path)===memoryPathKey(path))throw Error(entry.mounted
      ?'This Memory note has an open editor. Use memory_editor operations or close its editor before changing disk state.'
      :'This Memory note has a retained unsaved draft. Reopen its Memory window and save the draft before changing disk state.');
  }
}
export function requireMemoryTreesClosed(paths:string[],ids:unknown,panels:Record<string,{component:string}>):void {
  requireNoFloatingMemory(ids,panels);
  const roots=paths.map(memoryPathKey);
  for(const entry of editors.values()){
    const path=entry.controller.read().path;if(!path)continue;const key=memoryPathKey(path);
    if(roots.some(root=>key===root||key.startsWith(root+'/')))throw Error(entry.mounted
      ?'This filesystem operation affects an open Memory editor. Save and close it before changing its files.'
      :'This filesystem operation affects a retained unsaved Memory draft. Reopen and save it before changing its files.');
  }
}
function entry(path:string):Entry {
  const rows=[...editors.values()].filter(e=>{const id=e.controller.read().path;return id&&memoryPathKey(id)===memoryPathKey(path);});
  if(rows.length!==1)throw Error(rows.length?'This Memory note has multiple editor owners. Keep one editor before automating it.':'Open this Memory note in a docked editor first.');
  if(!rows[0].mounted)throw Error('Reopen the retained Memory draft before automating it.');return rows[0];
}
function snapshot(entry:Entry) {
  const state=entry.controller.read(),encoded=JSON.stringify(state);
  if(entry.last!==encoded){entry.last=encoded;entry.serial++;}
  return {...state,revision:`${entry.generation}:${entry.serial}`};
}
export function memoryEditorRead(path:string){return snapshot(entry(path));}
export function hasAutomationMemory(path:string):boolean {return [...editors.values()].some(e=>{const id=e.controller.read().path;return !!id&&memoryPathKey(id)===memoryPathKey(path);});}
export function memoryEditorOwner(ownerId:string) {
  const rows=[...editors.values()].filter(e=>e.mounted&&e.key.endsWith(':'+ownerId));
  if(rows.length!==1)throw Error('This Memory window has no unique mounted draft owner.');
  const owner=rows[0];
  return {read:()=>snapshot(owner),hold:()=>{if(!owner.controller.hold)throw Error('This Memory owner does not support acknowledged detached operations.');return owner.controller.hold();},transfer:()=>owner.controller.transfer?.()};
}
function reviewed(path:string,expected:string) {
  const e=entry(path),state=snapshot(e);if(state.revision!==expected)throw Error('The Memory draft changed. Read memory_editor_read again.');
  if(state.saving)throw Error('This Memory editor is saving. Read it again after that write completes.');return e;
}
export function memoryEditorEdit(path:string,expected:string,title:string,body:string) {
  const e=reviewed(path,expected);e.controller.edit(title,body);return snapshot(e);
}
export function memoryEditorView(path:string,expected:string,editing:boolean) {
  const e=reviewed(path,expected);e.controller.view(editing);return snapshot(e);
}
export async function memoryEditorSave(path:string,expected:string,persist?:MemoryPersist) {
  const e=reviewed(path,expected);if(!await e.controller.save(persist))throw Error('Memory save was not acknowledged, or the draft changed during save. Its draft was kept.');return snapshot(e);
}
