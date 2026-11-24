import { EditorSelection } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { undo, redo, indentMore, indentLess, toggleLineComment, selectAll } from '@codemirror/commands';
import { foldCode, unfoldCode, foldAll, unfoldAll } from '@codemirror/language';
import { pathKey } from './automation-contract';

type Entry={view:EditorView;generation:string;revision:number};
const editors=new Map<string,Entry>();
export function registerAutomationEditor(path:string,view:EditorView):()=>void {
  const key=pathKey(path), entry={view,generation:crypto.randomUUID(),revision:0};
  editors.set(key,entry);
  return ()=>{if(editors.get(key)===entry)editors.delete(key);};
}
export const automationEditorUpdates=EditorView.updateListener.of(update=>{
  if(update.transactions.length)for(const entry of editors.values())if(entry.view===update.view)entry.revision++;
});
function editor(path:string):Entry {const entry=editors.get(pathKey(path));if(!entry)throw Error('This file has no mounted code editor. Open its code view first.');return entry;}
const revision=(entry:Entry)=>`${entry.generation}:${entry.revision}`;
export function editorSelection(path:string) {
  const entry=editor(path),state=entry.view.state;
  return {path,revision:revision(entry),length:state.doc.length,readOnly:state.readOnly,ranges:state.selection.ranges.map(r=>({anchor:r.anchor,head:r.head})),mainIndex:state.selection.mainIndex};
}
export function editorAction(path:string,expectedRevision:string,action:string,ranges?:Array<{anchor:number;head:number}>) {
  const entry=editor(path),view=entry.view;
  if(revision(entry)!==expectedRevision)throw Error('Editor state or selection changed; read editor_selection again.');
  if(view.state.readOnly && ['undo','redo','indent','outdent','comment'].includes(action))throw Error('This editor is read only.');
  const commands={undo,redo,indent:indentMore,outdent:indentLess,comment:toggleLineComment,fold:foldCode,unfold:unfoldCode,fold_all:foldAll,unfold_all:unfoldAll,select_all:selectAll};
  let applied=true;
  if(action==='select') {
    if(!ranges?.length||ranges.length>32||ranges.some(r=>![r.anchor,r.head].every(n=>Number.isSafeInteger(n)&&n>=0&&n<=view.state.doc.length)))throw Error('Selection offsets are outside the current document.');
    view.dispatch({selection:EditorSelection.create(ranges.map(r=>EditorSelection.range(r.anchor,r.head))),scrollIntoView:true});
  } else {
    const command=commands[action as keyof typeof commands];if(!command)throw Error('Unsupported editor command.');applied=command(view);
  }
  return {...editorSelection(path),applied,saved:false};
}
