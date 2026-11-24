import assert from 'node:assert/strict';
import { formatNote, noteWrap, noteLinePrefix, noteInsert, registerAutomationNote, noteEditorRead,
  noteEditorChange, noteEditorSave, requireNoteClosed, requireNotebookClosed, requireNoFloatingNotes, type NoteEditorState, type NoteEditorController } from '../src/renderer/lib/automation-note-controller';

async function main() {
  assert.deepEqual(noteWrap('hello world',6,11,'**','**','bold'),{content:'hello **world**',start:8,end:13});
  assert.equal(noteLinePrefix('one\ntwo',0,7,'1. ').content,'1. one\n2. two');
  assert.equal(noteLinePrefix('- one\ntwo',0,9,'- ').content,'- one\n- two');
  assert.deepEqual(noteInsert('abcd',1,3,'X'),{content:'aXd',start:2,end:2});
  assert.equal(formatNote('',0,0,'bold').content,'**bold**');
  assert.equal(formatNote('hello',0,5,'heading2').content,'## hello');
  assert.equal(formatNote('hello',0,5,'link').content,'[hello](url)');
  assert.throws(()=>formatNote('body',0,8,'bold'),/outside/);
  assert.throws(()=>formatNote('body',0,4,'execute'),/Unsupported/);
  let state:NoteEditorState={id:7,title:'Draft',content:'unsaved body',tags:[],category:'General',notebookId:null,dirty:true,saving:false,mode:'edit',zen:false,start:0,end:7};
  let saves=0;
  const controller:NoteEditorController={
    read:()=>({...state,tags:[...state.tags]}),
    replace:(draft,start,end)=>{state={...state,...draft,dirty:true,start:start??state.start,end:end??state.end};},
    select:(start,end)=>{state={...state,start,end};},
    view:(mode,zen)=>{state={...state,mode,zen};},
    save:async()=>{saves++;state={...state,dirty:false};return true;},
  };
  const off=registerAutomationNote(7,controller);
  try {
    assert.throws(()=>requireNoteClosed(7),/open editor/);
    state={...state,notebookId:3};assert.throws(()=>requireNotebookClosed(3),/open editor/);requireNotebookClosed(4);
    const before=noteEditorRead(7);const next=noteEditorChange(7,before.revision,{kind:'format',format:'bold'});
    assert.equal(next.content,'**unsaved** body');assert(next.dirty);assert.equal(saves,0);
    assert.throws(()=>noteEditorChange(7,before.revision,{kind:'replace',draft:{content:'clobber'}}),/changed/);
    const snapshot=noteEditorRead(7);state={...state,title:'Human changed title'};
    assert.throws(()=>noteEditorChange(7,snapshot.revision,{kind:'format',format:'italic'}),/changed/);
    const current=noteEditorRead(7);state={...state,start:1};
    assert.throws(()=>noteEditorChange(7,current.revision,{kind:'select',start:0,end:2}),/changed/);
    state={...state,saving:true};assert.throws(()=>noteEditorChange(7,noteEditorRead(7).revision,{kind:'format',format:'italic'}),/saving/);state={...state,saving:false};
    const duplicate=registerAutomationNote(7,controller);assert.throws(()=>noteEditorRead(7),/multiple/);duplicate();
    const saved=await noteEditorSave(7,noteEditorRead(7).revision);assert.equal(saved.dirty,false);assert.equal(saves,1);
    controller.save=async()=>false;await assert.rejects(noteEditorSave(7,noteEditorRead(7).revision),/draft was kept/);
    const external=noteEditorRead(7);external.tags.push('not shared');assert.deepEqual(noteEditorRead(7).tags,[]);
  } finally {off();}
  requireNoteClosed(7);assert.throws(()=>noteEditorRead(7),/Open this note/);
  assert.throws(()=>requireNoFloatingNotes(['dock_note_7'],{},7),/detached Note/);
  assert.throws(()=>requireNoFloatingNotes([],{dock_note_7:{component:'note-editor',config:{noteId:7}}},7),/detached Note/);
  assert.throws(()=>requireNoFloatingNotes(['custom'],{},7),/unknown/);
  requireNoFloatingNotes(['dock_note_8'],{},7);
  console.log('PASS content automation: formatting, unsaved draft preservation, revision/selection/save conflicts, duplicate editors and controller teardown.');
}
void main().catch(error=>{console.error(error);process.exitCode=1;});
