import assert from 'node:assert/strict';
import { registerAutomationMemory, settleAutomationMemory, requireMemoryEditorsClosed, requireMemoryTreesClosed, requireNoFloatingMemory,
  memoryEditorRead, memoryEditorEdit, memoryEditorSave, memoryEditorView, type MemoryEditorState, type MemoryEditorController } from '../src/renderer/lib/automation-memory-controller';
import { registerSkillSourceEditor, requireSkillSourceClosed, updateSkillMetadata } from '../src/renderer/lib/automation-skill-source';

async function main(){
  const path='D:/project/.spalecontestmemory/note.md';
  let state:MemoryEditorState={path,title:'Draft',body:'Unsaved',dirty:true,saving:false,editing:true};
  const controller:MemoryEditorController={read:()=>({...state}),edit:(title,body)=>{state={...state,title,body,dirty:true};},view:editing=>{state={...state,editing};},save:async()=>{state={...state,dirty:false};return true;}};
  let off=registerAutomationMemory('one',controller);
  assert.throws(()=>requireMemoryEditorsClosed(path,[],{}),/open editor/);
  assert.throws(()=>requireMemoryEditorsClosed('d:\\project\\.spalecontestmemory\\..\\.spalecontestmemory\\NOTE.md',[],{}),/open editor/);
  requireMemoryEditorsClosed('D:/project/.spalecontestmemory/other.md',[],{});
  assert.throws(()=>requireMemoryTreesClosed(['d:/project'],[],{}),/open Memory/);
  assert.throws(()=>requireMemoryTreesClosed(['D:/project/other.md',path],[],{}),/open Memory/);
  requireMemoryTreesClosed(['D:/project-other','D:/project/.spalecontestmemory/sibling.md'],[],{});
  const before=memoryEditorRead(path);memoryEditorEdit(path,before.revision,'New title','New draft');
  assert.equal(state.body,'New draft');assert.throws(()=>memoryEditorView(path,before.revision,false),/changed/);
  state={...state,saving:true};assert.throws(()=>memoryEditorEdit(path,memoryEditorRead(path).revision,'No','No'),/saving/);state={...state,saving:false};
  const duplicate=registerAutomationMemory('two',controller);assert.throws(()=>memoryEditorRead(path),/multiple/);state={...state,dirty:false};duplicate();state={...state,dirty:true};
  off();assert.throws(()=>requireMemoryEditorsClosed(path,[],{}),/retained unsaved/);assert.throws(()=>memoryEditorRead(path),/Reopen/);
  assert.throws(()=>requireMemoryTreesClosed(['D:/project'],[],{}),/retained unsaved/);
  off=registerAutomationMemory('one',controller);const saved=await memoryEditorSave(path,memoryEditorRead(path).revision);assert(!saved.dirty);
  off();settleAutomationMemory('one');requireMemoryEditorsClosed(path,[],{});
  assert.throws(()=>requireNoFloatingMemory(['dock_spale_memory_fixture'],{}),/Dock detached/);
  assert.throws(()=>requireNoFloatingMemory(['custom-memory'],{'custom-memory':{component:'spalecontest-memory'}}),/Dock detached/);
  assert.throws(()=>requireNoFloatingMemory(['unknown'],{}),/Dock detached/);
  assert.throws(()=>requireNoFloatingMemory(null,{}),/Cannot verify/);
  requireNoFloatingMemory(['terminal'],{terminal:{component:'terminal'}});
  const source='---\r\ntitle: Old\r\nprogram: claude, other-app\r\nunknown: keep\r\npublished: approved\r\n---\r\nBody stays exact\r\n';
  const next=updateSkillMetadata(source,{title:'New "title"',description:'line one\nline two',category:'research'});
  assert(next.includes('title: "New \\"title\\""'.replace(/\\\\/g,'\\')));
  for(const line of ['program: claude, other-app\r\n','unknown: keep\r\n','published: approved\r\n','Body stays exact\r\n'])assert(next.includes(line));
  assert.throws(()=>updateSkillMetadata(source,{program:'other'} as any),/Unsupported/);
  assert.throws(()=>updateSkillMetadata('---\ntitle: a\nTITLE: b\n---\nbody',{title:'c'}),/Duplicate/);
  assert.throws(()=>updateSkillMetadata('---\ndescription: |\n  multiline\n---\nbody',{description:'c'}),/Multiline/);
  const release=registerSkillSourceEditor('guide');assert.throws(()=>requireSkillSourceClosed('guide'),/open in its editor/);release();requireSkillSourceClosed('guide');
  console.log('PASS Memory automation: mounted/retained/duplicate drafts, path aliases, stale/saving state, detached ownership, and byte-preserving skill metadata.');
}
void main().catch(error=>{console.error(error);process.exitCode=1;});
