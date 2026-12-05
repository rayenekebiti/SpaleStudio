import { createContext, createElement, useContext, useEffect, useRef, type ReactNode } from 'react';
const PanelOwner=createContext<string|null>(null);
const owners=new Map<string,Set<()=>string|null>>();
export function registerPanelLifecycleOwner(id:string,read:()=>string|null):()=>void {
  const rows=owners.get(id)??new Set();rows.add(read);owners.set(id,rows);
  return()=>{rows.delete(read);if(!rows.size)owners.delete(id);};
}
export function panelLifecycleOwner(id:string):{mounted:boolean;blocker:string|null} {
  const rows=owners.get(id);
  return {mounted:!!rows?.size,blocker:[...(rows??[])].map(read=>read()).find(Boolean)??null};
}
export function PanelLifecycleOwner({id,children}:{id:string;children:ReactNode}) {
  return createElement(PanelOwner.Provider,{value:id},children);
}
export function usePanelLifecycleBlocker(reason:string|null|(()=>string|null)):void {
  const id=useContext(PanelOwner),latest=useRef(reason);latest.current=reason;
  useEffect(()=>id?registerPanelLifecycleOwner(id,()=>typeof latest.current==='function'?latest.current():latest.current):undefined,[id]);
}
