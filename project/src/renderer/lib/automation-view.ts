import {useLayoutEffect,useRef} from 'react';
import {pathKey} from './automation-contract';
type Commands=Record<string,(value:unknown)=>unknown>;
type Entry={id:string;revision:number;source:unknown;state:Record<string,unknown>;commands:Commands};
const views=new Map<string,Entry>();
export function useAutomationView(path:string|undefined,kind:string,state:Record<string,unknown>,commands:Commands,source?:unknown) {
  const entry=useRef<Entry>({id:crypto.randomUUID(),revision:0,source:null,state:{},commands:{}});
  useLayoutEffect(()=>{if(!path)return;const key=pathKey(path),current=entry.current;views.set(key,current);return()=>{if(views.get(key)===current)views.delete(key);};},[path]);
  useLayoutEffect(()=>{const current=entry.current,next={kind,...state};if(current.source!==source||JSON.stringify(current.state)!==JSON.stringify(next))current.revision++;current.source=source;current.state=next;current.commands=commands;});
}
function view(path:string){const entry=views.get(pathKey(path));if(!entry)throw Error('This file viewer is not mounted.');return entry;}
export function viewerState(path:string){const entry=view(path);return {path,revision:`${entry.id}:${entry.revision}`,state:entry.state,actions:Object.keys(entry.commands)};}
export async function viewerAction(path:string,expected:string,action:string,value:unknown){const entry=view(path);if(viewerState(path).revision!==expected)throw Error('Viewer changed; read viewer_state again.');const command=entry.commands[action];if(!command)throw Error('This action is not available in the current viewer.');await command(value);return {accepted:true,note:'Read viewer_state after the next render for the resulting state.'};}
export function viewerChoice<const T extends string>(value:unknown,choices:readonly T[]):T {if(typeof value!=='string'||!choices.includes(value as T))throw Error('Unsupported viewer value.');return value as T;}
export function viewerNumber(value:unknown,min:number,max:number):number {if(typeof value!=='number'||!Number.isInteger(value)||value<min||value>max)throw Error('Viewer value is outside the supported range.');return value;}
export function viewerBoolean(value:unknown):boolean {if(typeof value!=='boolean')throw Error('Viewer value must be boolean.');return value;}
