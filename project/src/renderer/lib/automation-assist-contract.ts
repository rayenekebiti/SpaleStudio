import { pathKey, withinRoot } from './automation-contract';
import type { AssistEdit } from '../stores/assist-store';

export function assertAssistFiles(files:Array<{path:string;content:string}>,approvedPaths:string[],root:string):void {
  if(!files.length||files.length>32||approvedPaths.length!==files.length||new Set(approvedPaths.map(pathKey)).size!==approvedPaths.length)throw Error('Select every current code file exactly once, with at most 32 files.');
  const approved=new Set(approvedPaths.map(pathKey));
  if(files.some(f=>!withinRoot(f.path,root)||!approved.has(pathKey(f.path))))throw Error('SpaleAssist context contains files outside the exact reviewed project selection. Close those files before sending.');
  if(files.some(f=>f.content.length>128000)||files.reduce((sum,f)=>sum+f.content.length,0)>256000)throw Error('SpaleAssist automation context exceeds its 256000 character limit.');
}
export function assertAssistEdits(edits:AssistEdit[],files:Array<{path:string;content:string;isReadOnly?:boolean}>,paths:string[],root:string):AssistEdit[] {
  if(!paths.length||paths.length>32||new Set(paths.map(pathKey)).size!==paths.length)throw Error('Select between 1 and 32 distinct edit paths.');
  return paths.map(path=>{
    if(!withinRoot(path,root))throw Error('Proposed edit is outside the approved project.');
    const matches=edits.filter(e=>pathKey(e.path)===pathKey(path));
    if(matches.length!==1||matches[0].applied)throw Error('The edit is missing, ambiguous or already applied.');
    const edit=matches[0],file=files.find(f=>pathKey(f.path)===pathKey(path));
    if(!file||file.isReadOnly)throw Error('Open the exact editable file before applying a proposal.');
    if(file.content!==edit.before)throw Error('The editor changed since this proposal. The current buffer was kept.');
    if(edit.next.length>128000)throw Error('Proposed edit exceeds the automation buffer limit.');
    return edit;
  });
}
