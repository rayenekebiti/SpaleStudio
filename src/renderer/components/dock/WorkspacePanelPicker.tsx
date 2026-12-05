import React, { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowRight, Check, LayoutGrid, PanelsTopLeft, Search, X } from 'lucide-react';
import type { OpenEntry } from '../../stores/open-workspaces-store';
import { workspacePanelCanSeparate, workspacePanelMoveReason, workspacePanelSeparateReason, type WorkspacePanel } from '../../lib/workspace-panel-model';
import './workspace-panel-picker.css';

export function WorkspacePanelPicker({panel,sourceKey,entries,onMove,onSeparate,onClose}:{panel:WorkspacePanel;sourceKey:string;entries:OpenEntry[];onMove:(key:string)=>Promise<boolean>;onSeparate?:()=>Promise<boolean>;onClose:()=>void}) {
  const titleId=useId(),descriptionId=useId(),ref=useRef<HTMLDivElement>(null);
  const [query,setQuery]=useState(''),[selected,setSelected]=useState<string|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const source=entries.find(row=>row.key===sourceKey);
  const rows=entries.filter(row=>row.name.toLocaleLowerCase().includes(query.toLocaleLowerCase()));
  const target=entries.find(row=>row.key===selected);
  const disabled=!source || !target || !!workspacePanelMoveReason(source,target,panel);
  const name=panel.component==='spale-swarm'?'SpaleSwarm':panel.name;
  const separable=!!onSeparate && workspacePanelCanSeparate(panel);
  const separateReason=source?workspacePanelSeparateReason(source,panel):'The source workspace closed.';
  useEffect(()=>{
    const previous=document.activeElement as HTMLElement|null;
    ref.current?.querySelector<HTMLInputElement>('input')?.focus();
    return()=>{if(previous?.isConnected)previous.focus();};
  },[]);
  const run=async(action:()=>Promise<boolean>)=>{
    setBusy(true);setError('');
    try {if(await action())onClose();}
    catch(e){setError(e instanceof Error?e.message:'The window could not be moved. Try again.');}
    finally{setBusy(false);}
  };
  const move=async()=>{
    if(busy || disabled || !selected)return;
    await run(()=>onMove(selected));
  };
  const separate=async()=>{
    if(busy || !onSeparate || separateReason)return;
    await run(onSeparate);
  };
  return createPortal(<div className="workspace-panel-backdrop" onMouseDown={e=>{if(e.target===e.currentTarget&&!busy)onClose();}}>
    <div ref={ref} className="workspace-panel-picker" role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={descriptionId} onKeyDown={e=>{
      e.stopPropagation();
      if(e.key==='Escape'){e.preventDefault();if(!busy)onClose();}
      if(e.key==='Tab'){
        const items=Array.from(ref.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled)')??[]);
        const first=items[0],last=items.at(-1);
        if(e.shiftKey&&document.activeElement===first){e.preventDefault();last?.focus();}
        else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first?.focus();}
      }
    }}>
      <header><div className="workspace-panel-symbol"><LayoutGrid size={22}/></div><div><h2 id={titleId}>Move {name}</h2><p id={descriptionId}>{separable?'Open it as a window in another workspace, or give it a workspace of its own.':'Open it as a window in another workspace.'}</p></div><button className="workspace-panel-close" aria-label="Close workspace picker" disabled={busy} onClick={onClose}><X size={18}/></button></header>
      <label className="workspace-panel-search"><Search size={16}/><input aria-label="Find an open workspace" placeholder="Find an open workspace…" value={query} disabled={busy} onChange={e=>setQuery(e.target.value)}/></label>
      <div className="workspace-panel-list" role="group" aria-label="Open workspaces">
        {rows.map(row=>{
          const reason=source?workspacePanelMoveReason(source,row,panel):'The source workspace closed.';
          return <button key={row.key} className={'workspace-panel-option'+(selected===row.key?' selected':'')} aria-pressed={selected===row.key} disabled={busy||!!reason} title={reason} onClick={()=>{setSelected(row.key);setError('');}}>
            <LayoutGrid size={19}/><span><strong>{row.name}</strong><small>{reason || (row.key===sourceKey?'Current workspace · give this window its own tile':row.contents.includes('terminals')?'Open workspace':'Open tool workspace')}</small></span>{selected===row.key?<Check size={18}/>:<ArrowRight size={16}/>}</button>;
        })}
        {!rows.length&&<p className="workspace-panel-empty">No open workspaces match.</p>}
      </div>
      {!source&&<p className="workspace-panel-error" role="alert">This window’s workspace closed. Open it and try again.</p>}
      {error&&<p className="workspace-panel-error" role="alert">{error}</p>}
      <footer>{separable&&<button className="workspace-panel-separate" disabled={busy||!!separateReason} title={separateReason || `Give ${name} its own row in the sidebar`} onClick={()=>void separate()}><PanelsTopLeft size={15}/>Make it separate workspace</button>}<button className="workspace-panel-cancel" disabled={busy} onClick={onClose}>Cancel</button><button className="workspace-panel-move" disabled={busy||disabled} onClick={()=>void move()}>{busy?'Moving…':'Move window'}<ArrowRight size={16}/></button></footer>
    </div>
  </div>,document.body);
}
