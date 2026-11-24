export interface TerminalTransferDraft { identity:string; archiveId:string; cwd:string; kind:'operator'|'summary'; text:string; cursor:number; busy:boolean }
export interface TerminalTransferController { read():TerminalTransferDraft|null; insert(text:string):boolean }
type Entry={controller:TerminalTransferController;generation:string;serial:number;last:string};
const slots=new Map<string,Set<Entry>>();
export function registerTerminalTransfer(id:string,controller:TerminalTransferController):()=>void {
  const entry={controller,generation:crypto.randomUUID(),serial:0,last:''};const rows=slots.get(id)??new Set<Entry>();rows.add(entry);slots.set(id,rows);
  return ()=>{rows.delete(entry);if(!rows.size)slots.delete(id);};
}
function current(id:string){
  const rows=[...(slots.get(id)??[])].map(entry=>({entry,state:entry.controller.read()})).filter(row=>row.state);
  if(rows.length!==1)throw Error('Open exactly one ready target terminal panel in the main window.');
  const {entry,state:maybe}=rows[0],state=maybe!;
  if(state.busy||!state.archiveId||!state.identity)throw Error('The target terminal draft is busy or has no confirmed archive.');
  if(!Number.isInteger(state.cursor)||state.cursor<0||state.cursor>state.text.length||new TextEncoder().encode(state.text).length>15*1024)throw Error('The target draft is outside its supported bounds.');
  const key=JSON.stringify(state);if(entry.last!==key){entry.last=key;entry.serial++;}
  return {entry,state,revision:`${entry.generation}:${entry.serial}`};
}
export function terminalTransferTarget(id:string){const {state,revision}=current(id);return {...state,revision};}
export function insertTerminalTransfer(id:string,expected:string,text:string){
  const {entry,state,revision}=current(id);if(revision!==expected)throw Error('Target terminal/archive/draft changed. Its draft was kept.');
  if(!text.trim()||/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(text)||new TextEncoder().encode(text).length>12_000)throw Error('Transfer text is empty, contains controls or exceeds 12,000 bytes.');
  if(new TextEncoder().encode(state.text).length+new TextEncoder().encode(text).length+2>15*1024)throw Error('The insertion would exceed the draft limit. The existing draft was kept.');
  if(!entry.controller.insert(text))throw Error('The existing terminal draft refused insertion; nothing was sent.');
  const after=terminalTransferTarget(id);return {inserted:true,sent:false,pasted:false,targetSessionId:id,archiveId:after.archiveId,draftRevision:after.revision,draftBytes:new TextEncoder().encode(after.text).length};
}
