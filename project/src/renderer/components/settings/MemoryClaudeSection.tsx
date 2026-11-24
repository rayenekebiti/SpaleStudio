import React, { useState } from 'react';
import './automation-section.css';
import { useFileExplorerStore } from '../../stores/file-explorer-store';
import type { MemoryMcpState } from '../../../shared/types';

export function MemoryClaudeSection() {
  const [status,setStatus]=useState<MemoryMcpState|null>(null);
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const root=useFileExplorerStore(s=>s.rootPath);
  const inspect=async()=>{
    if (!root) throw Error('Open a project folder first.');
    const next=await window.spalestudio.memoryMcpState(root);
    setStatus(next); if (!next.ok) throw Error(next.error);
    return next;
  };
  const run=async(fn:()=>Promise<unknown>)=>{setBusy(true);setError('');try{await fn();}catch(e){setError(String(e));}finally{setBusy(false);}};
  const install=async()=>{
    const current=await inspect();
    if (current.claude) return;
    const approved=await window.spalestudio.showConfirmDialog('Connect SpaleMemory to Claude Code?',
      `Register spalecontest-memory in your user-level Claude Code MCP configuration (~/.claude.json) using the installed SpaleStudio executable. This applies to future Claude sessions. Its memory tools can read and write notes for the current trusted project and available approved hubs; they cannot grant folder trust. This also installs the project SpaleMemory skill in ${root}. Existing servers and unrelated settings are preserved. Existing Studio-owned project registrations may be migrated. No account credentials are added. Active Claude sessions are not restarted.`, 'Connect');
    if (!approved) return;
    const result=await window.spalestudio.memoryMcpEnsure(root!,'claude');
    if (!result.ok) throw Error(result.error ?? 'Registration failed');
    await inspect();
  };
  return <section className="memory-claude">
    <h4>SpaleMemory for Claude Code</h4>
    <p>Check the existing registration before connecting. Claude sessions started afterwards can discover the project memory tools; their own tool permissions still apply.</p>
    <button className="settings-btn" disabled={busy || !root} onClick={()=>void run(inspect)}>Check registration</button>
    <button className="settings-btn" disabled={busy || !root || !!status?.claude} onClick={()=>void run(install)}>Connect Claude Code</button>
    {status && <p role="status">{status.claude?'Claude Code is already registered. Existing sessions may need an MCP reconnect to see changes.':'Claude Code is not registered for the current installed server.'} Registration is not a live connectivity test.</p>}
    {!root && <p>Open a trusted project folder first.</p>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
