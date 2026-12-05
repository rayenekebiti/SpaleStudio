import type { AutomationContext } from './automation-extended';
import type { AppSettings } from '../../shared/types';
import { withinRoot } from './automation-contract';

type Row = Record<string, any>;
const rows = (value: unknown): Row[] => { if (!Array.isArray(value)) throw Error('Application did not return a list.'); return value; };
const accepted = (value: any) => { if (value === false || value == null || value.ok === false || value.error) throw Error(value?.error || 'Application refused the change.'); return value; };
export async function automationRowRevision(value: unknown): Promise<string> {
  const canonical = (v: any): any => Array.isArray(v) ? v.map(canonical) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map(k => [k, canonical(v[k])])) : v;
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(canonical(value))));
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('');
}
export function requireProjectRecord(row: Row | undefined, projectId: string, root: string): Row {
  if (!row || row.projectId !== projectId || (row.lastCwd && (!withinRoot(row.lastCwd, root) || /(?:^|[\\/])\.\.(?:[\\/]|$)/.test(row.lastCwd)))) throw Error('Record does not belong to the approved project.');
  return row;
}
export function safeChatConfiguration(thread: Row, input: Row, caps: Row): Row {
  if (thread.status === 'running' || thread.status === 'waiting') throw Error('Stop the active chat turn before changing its configuration.');
  if (!caps.installed || !caps.modes?.includes(thread.mode)) throw Error('This provider cannot retain the existing permission mode. Change permissions in Chat.');
  const model = caps.models?.find((m: Row) => m.id === input.model);
  if (!model || (input.effort !== null && !model.efforts?.some((e: Row) => e.id === input.effort))) throw Error('Choose a model and effort advertised by chat_models.');
  if (input.plan && !caps.supportsPlan) throw Error('This provider does not support plan mode.');
  return { provider: input.provider, model: input.model, effort: input.effort, plan: input.plan };
}
export function replaceShortcut(shortcuts: Row[], id: string, keys: string): Row[] {
  if (!shortcuts.some(s => s.id === id) || ['nextTerminal', 'prevTerminal'].includes(id)) throw Error('Unknown or fixed shortcut.');
  if (!/^(?:Ctrl\+)?(?:Alt\+)?(?:Shift\+)?(?:[A-Z0-9]|F(?:[1-9]|1[0-9]|2[0-4])|Space|Enter|Escape|Tab|Backspace|Delete|Home|End|PageUp|PageDown|ArrowUp|ArrowDown|ArrowLeft|ArrowRight|[`,.\-=/;\[\]\\'])$/.test(keys)) throw Error('Use one supported keyboard chord with Ctrl, Alt, Shift in that order.');
  if (shortcuts.some(s => s.id !== id && s.keys.toLowerCase() === keys.toLowerCase())) throw Error('That shortcut is already assigned.');
  return shortcuts.map(s => s.id === id ? { ...s, keys } : s);
}
export function settingsPatchMatches(persisted: any, patch: any): boolean {
  if(Array.isArray(patch))return Array.isArray(persisted)&&persisted.length===patch.length&&patch.every((value,index)=>settingsPatchMatches(persisted[index],value));
  if(patch&&typeof patch==='object')return !!persisted&&typeof persisted==='object'&&Object.entries(patch).every(([key,value])=>settingsPatchMatches(persisted[key],value));
  return persisted===patch;
}
function preferenceSnapshot(s: AppSettings): Row {
  return { theme:s.theme,browserTarget:s.browserTarget,sidebarRevealMode:s.sidebarRevealMode,startupBehavior:s.startupBehavior,autosaveEnabled:s.autosaveEnabled,autosaveIntervalMs:s.autosaveIntervalMs,
    editor:s.editor,terminal:{fontFamily:s.terminal.fontFamily,fontSize:s.terminal.fontSize,cursorStyle:s.terminal.cursorStyle,cursorBlink:s.terminal.cursorBlink,scrollback:s.terminal.scrollback,terminalTheme:s.terminal.terminalTheme},
    notifications:s.notifications,codeAssist:s.codeAssist,tray:s.tray,overlay:s.overlay,shortcuts:s.shortcuts };
}

export async function executeAgentsSettings(c: AutomationContext): Promise<unknown> {
  const {job,call,active}=c, a=job.input;
  const revise=async(row:Row)=>({...row,revision:await automationRowRevision(row)});
  const unchanged=async(row:Row)=>{ if(await automationRowRevision(row)!==a.expectedRevision)throw Error('The record changed. Refresh it and review the new revision.');await active(); };
  const scopedPaths=async(paths:string[])=>{for(let i=0;i<paths.length;i+=100)if(await call('automationCheckPaths',job.sessionId,job.requestId,paths.slice(i,i+100))!==true)throw Error('A saved path is outside the approved canonical project root.');};
  const agent=async()=>{const row=requireProjectRecord(rows(await call('getAgents',job.projectId)).find(r=>r.id===a.agentId),job.projectId,job.rootPath);if(row.lastCwd)await scopedPaths([row.lastCwd]);return row;};
  const persistSettings=async(patch:Partial<AppSettings>)=>{if(await call('saveSettings',patch)!==true)throw Error('Settings were not saved. Native storage did not acknowledge the change.');const saved=await call('getSettings');if(!settingsPatchMatches(saved,patch))throw Error('Saved settings differ from the requested change. Read preferences again.');const {useSettingsStore}=await import('../stores/settings-store');await useSettingsStore.getState().loadSettings();};
  const refreshAgents=async()=>{const {useAgentsStore}=await import('../stores/agents-store');await useAgentsStore.getState().loadAgents(job.projectId);const state=useAgentsStore.getState();if(state.selectedAgent?.projectId===job.projectId){const selectedAgent=state.agents.find(r=>r.id===state.selectedAgent?.id)??null;useAgentsStore.setState(selectedAgent?{selectedAgent}:{selectedAgent:null,conversations:[],activeConversation:null,messages:[],memories:[]});}};
  const refreshMemory=async()=>{const {useAgentsStore}=await import('../stores/agents-store');if(useAgentsStore.getState().selectedAgent?.id===a.agentId)await useAgentsStore.getState().loadMemory(a.agentId,job.projectId);};
  const conversation=async()=>{await agent();return requireProjectRecord(rows(await call('getConversations',a.agentId)).find(r=>r.id===a.conversationId),job.projectId,job.rootPath);};
  const memory=async()=>{await agent();return requireProjectRecord(rows(await call('getAgentMemory',a.agentId,job.projectId)).find(r=>r.id===a.memoryId),job.projectId,job.rootPath);};
  const bounded=(list:Row[])=>({items:list.slice(a.offset??0,(a.offset??0)+(a.limit??50)),total:list.length,nextOffset:(a.offset??0)+(a.limit??50)<list.length?(a.offset??0)+(a.limit??50):null});
  const chatIdle=(t:Row)=>{if(t.status==='running'||t.status==='waiting')throw Error('Stop this chat turn before changing draft files.');};
  switch(job.operation) {
    case 'agent_profiles': {const result=rows(await call('getAgents',job.projectId)).filter(r=>{try{return !!requireProjectRecord(r,job.projectId,job.rootPath);}catch{return false;}});await scopedPaths(result.filter(r=>r.lastCwd).map(r=>r.lastCwd));return Promise.all(result.map(revise));}
    case 'agent_profile_read': return revise(await agent());
    case 'agent_profile_create': {const result=accepted(await call('createAgent',{...a.profile,projectId:job.projectId}));await refreshAgents();return revise(result);}
    case 'agent_profile_update': {await unchanged(await agent());accepted(await call('updateAgent',a.agentId,a.profile));await refreshAgents();return revise(await agent());}
    case 'agent_profile_pin': {await unchanged(await agent());accepted(await call('updateAgent',a.agentId,{pinned:a.pinned}));await refreshAgents();return revise(await agent());}
    case 'agent_profile_duplicate': {await unchanged(await agent());const result=accepted(await call('duplicateAgent',a.agentId));await refreshAgents();return revise(result);}
    case 'agent_profile_delete': {
      await unchanged(await agent());
      if(rows(await call('getConversations',a.agentId)).some(r=>r.projectId!==job.projectId)||rows(await call('getAgentMemory',a.agentId)).some(r=>r.projectId!==job.projectId))throw Error('This profile has conversations or memory outside the approved project. Delete it manually after reviewing that data.');
      const {useTerminalStore}=await import('../stores/terminal-store');
      if(useTerminalStore.getState().sessions.some(t=>Number(t.agentId)===a.agentId))throw Error('Close sessions using this profile before deleting it.');
      await active();
      await call('deleteAgent',a.agentId);if(rows(await call('getAgents',job.projectId)).some(r=>r.id===a.agentId))throw Error('Agent deletion did not complete.');await refreshAgents();return {deleted:a.agentId};
    }
    case 'agent_conversations': await agent();return bounded(await Promise.all(rows(await call('getConversations',a.agentId)).filter(r=>r.projectId===job.projectId).map(revise)));
    case 'agent_conversation_read': {const row=await conversation();return {conversation:await revise(row),...bounded(rows(await call('getMessages',a.conversationId)))};}
    case 'agent_conversation_create': {await agent();await active();const result=accepted(await call('createConversation',{agentId:a.agentId,title:a.title,projectId:job.projectId}));const {useAgentsStore}=await import('../stores/agents-store');if(useAgentsStore.getState().selectedAgent?.id===a.agentId)await useAgentsStore.getState().loadConversations(a.agentId);return revise(result);}
    case 'agent_conversation_delete': {await unchanged(await conversation());await call('deleteConversation',a.conversationId);if(rows(await call('getConversations',a.agentId)).some(r=>r.id===a.conversationId))throw Error('Conversation deletion did not complete.');const {useAgentsStore}=await import('../stores/agents-store');if(useAgentsStore.getState().activeConversation?.id===a.conversationId)await useAgentsStore.getState().selectConversation(null);if(useAgentsStore.getState().selectedAgent?.id===a.agentId)await useAgentsStore.getState().loadConversations(a.agentId);return {deleted:a.conversationId};}
    case 'agent_memories': await agent();return bounded(await Promise.all(rows(await call('getAgentMemory',a.agentId,job.projectId)).filter(r=>r.projectId===job.projectId).map(revise)));
    case 'agent_memory_create': {await agent();await active();const result=accepted(await call('addAgentMemory',{agentId:a.agentId,projectId:job.projectId,memoryType:a.memoryType,key:a.key,content:a.content}));await refreshMemory();return revise(result);}
    case 'agent_memory_update': await unchanged(await memory());accepted(await call('updateAgentMemory',a.memoryId,a.content));await refreshMemory();return revise(await memory());
    case 'agent_memory_delete': await unchanged(await memory());await call('deleteAgentMemory',a.memoryId);if(rows(await call('getAgentMemory',a.agentId,job.projectId)).some(r=>r.id===a.memoryId))throw Error('Memory deletion did not complete.');await refreshMemory();return {deleted:a.memoryId};
    case 'history_list': return {scope:'signed-in account, all projects',entries:await call('getHistory',a.limit)};
    case 'history_pin': case 'history_delete': {
      const list=rows(await call('getHistory',10000)),row=list.find(r=>r.id===a.id);if(!row)throw Error('History entry is unavailable in the latest 10,000 entries.');await unchanged(row);
      if(job.operation==='history_pin'&&row.pinned===a.pinned)return {unchanged:true};
      await call(job.operation==='history_pin'?'togglePin':'deleteHistory',a.id);
      const after=rows(await call('getHistory',10000)).find(r=>r.id===a.id);if(job.operation==='history_pin'?after?.pinned!==a.pinned:!!after)throw Error('History change did not complete.');
      const {useHistoryStore}=await import('../stores/history-store');await useHistoryStore.getState().load();return {id:a.id};
    }
    case 'history_entry': {const row=rows(await call('getHistory',10000)).find(r=>r.id===a.id);if(!row)throw Error('History entry is unavailable in the latest 10,000 entries.');return revise(row);}
    case 'history_clear': {await call('clearHistory');const {useHistoryStore}=await import('../stores/history-store');await useHistoryStore.getState().load();if(useHistoryStore.getState().entries.length)throw Error('History clear did not complete.');return {cleared:true,scope:'signed-in account, all projects'};}
    case 'provider_history_list': {const result=await call('providerHistoryList',{provider:a.provider,offset:a.offset,limit:a.limit}),entries=rows(result.entries??[]).filter(r=>withinRoot(r.cwd??'',job.rootPath));await scopedPaths(entries.map(r=>r.cwd));return {...result,entries};}
    case 'provider_history_read': {const result=await call('providerHistoryRead',{provider:a.provider,id:a.id,cursor:a.cursor});if(!withinRoot(result.cwd??'',job.rootPath))throw Error('Provider history is outside this project.');await scopedPaths([result.cwd]);return result;}
    case 'chat_list_page': return call('chatThreads','list',{cwd:job.rootPath,limit:a.limit,before:a.before});
    case 'chat_read_page': {await c.chat();const result=accepted(await call('chatThreads','get',{id:a.id,limit:a.limit,before:a.before}));if(!withinRoot(result.thread?.cwd??'',job.rootPath))throw Error('Chat folder changed.');return {thread:result.thread};}
    case 'chat_configuration': {const t=await c.chat();return revise({id:t.id,provider:t.provider,model:t.model,effort:t.effort,mode:t.mode,plan:t.plan,status:t.status});}
    case 'chat_configure': {
      let t=await c.chat();const snapshot=(t:Row)=>({id:t.id,provider:t.provider,model:t.model,effort:t.effort,mode:t.mode,plan:t.plan,status:t.status});await unchanged(snapshot(t));
      const caps=accepted(await call('chatThreads','models',{provider:a.provider}));const patch=safeChatConfiguration(t,a,caps);
      t=await c.chat();await unchanged(snapshot(t));safeChatConfiguration(t,a,caps);
      const {useChatStore}=await import('../stores/chat-store');await useChatStore.getState().open(a.id);await active();await useChatStore.getState().configure(a.id,patch);
      const after=await c.chat();if(Object.entries(patch).some(([k,v])=>after[k]!==v))throw Error('Chat configuration did not complete.');return revise(snapshot(after));
    }
    case 'chat_draft_read': {const t=await c.chat();return {id:a.id,text:t.draft,draftRevision:t.draftRevision,attachments:(t.draftAttachments??[]).map((f:Row)=>({id:f.id,name:f.name,mimeType:f.mimeType,size:f.size}))};}
    case 'chat_draft_write': {const t=await c.chat();chatIdle(t);if(t.draftRevision!==a.expectedDraftRevision)throw Error('The chat draft changed. Refresh it first.');const {useChatStore}=await import('../stores/chat-store');const live=useChatStore.getState();if(live.busy[a.id]||(live.drafts[a.id]?.loaded&&live.drafts[a.id].value!==t.draft))throw Error('The chat composer has pending user edits. Wait for its save.');await active();const result=accepted(await call('chatThreads','draft',{id:a.id,draft:a.text,draftRevision:a.expectedDraftRevision}));await useChatStore.getState().reloadDraft(a.id);return result;}
    case 'chat_attachment_add': {const t=await c.chat();chatIdle(t);const stat=await call('fsStat',a.path);if(!stat.isFile||stat.size>20*1024*1024)throw Error('Choose a regular project file no larger than 20 MiB.');await active();const result=accepted(await call('chatThreads','attach',{id:a.id,path:a.path}));const {useChatStore}=await import('../stores/chat-store');const f=result.attachment;useChatStore.setState(state=>({attachments:{...state.attachments,[a.id]:[...(state.attachments[a.id]??[]).filter(existing=>existing.id!==f.id),f]}}));return {attachment:{id:f.id,name:f.name,mimeType:f.mimeType,size:f.size}};}
    case 'chat_attachment_remove': {const t=await c.chat();chatIdle(t);if(!(t.draftAttachments??[]).some((f:Row)=>f.id===a.attachmentId))throw Error('Select a current draft attachment.');await active();accepted(await call('chatThreads','detach',{id:a.id,attachmentId:a.attachmentId}));const {useChatStore}=await import('../stores/chat-store');useChatStore.setState(state=>({attachments:{...state.attachments,[a.id]:(state.attachments[a.id]??[]).filter(existing=>existing.id!==a.attachmentId)}}));return {detached:a.attachmentId};}
    case 'chat_send_attachments': {const t=await c.chat();chatIdle(t);if(new Set(a.attachmentIds).size!==a.attachmentIds.length||a.attachmentIds.some((id:string)=>!(t.draftAttachments??[]).some((f:Row)=>f.id===id)))throw Error('Select distinct current draft attachment IDs.');await active();return accepted(await call('chatThreads','send',{id:a.id,text:a.text,attachments:a.attachmentIds,requestId:`a:${job.sessionId.slice(0,16)}:${job.requestId}`}));}
    case 'study_configuration': {const {useStudyStore}=await import('../stores/study-store');return revise(useStudyStore.getState().config);}
    case 'study_configure': {const {useStudyStore}=await import('../stores/study-store');await unchanged(useStudyStore.getState().config);useStudyStore.getState().configure(a.settings);return revise(useStudyStore.getState().config);}
    case 'study_stopwatch_read': {const {useStudyStore}=await import('../stores/study-store');const s=useStudyStore.getState();return {running:s.stopwatchRunning,elapsedMs:s.stopwatchMs,laps:s.stopwatchLaps};}
    case 'study_stopwatch_lap': {const {useStudyStore}=await import('../stores/study-store');const s=useStudyStore.getState();if(!s.stopwatchRunning)throw Error('Start the stopwatch before recording a lap.');s.lapStopwatch();return {laps:useStudyStore.getState().stopwatchLaps};}
    case 'settings_preferences': {const {useSettingsStore}=await import('../stores/settings-store');return revise(preferenceSnapshot(useSettingsStore.getState().settings));}
    case 'settings_preferences_update': case 'settings_terminal_display': case 'settings_notifications': case 'settings_code_assist': case 'settings_tray': case 'settings_overlay': case 'settings_shortcut': {
      const {useSettingsStore}=await import('../stores/settings-store');const store=useSettingsStore.getState();await unchanged(preferenceSnapshot(store.settings));
      let patch:Partial<AppSettings>;
      if(job.operation==='settings_preferences_update')patch=a.preferences;
      else if(job.operation==='settings_shortcut')patch={shortcuts:replaceShortcut(store.settings.shortcuts,a.id,a.keys) as AppSettings['shortcuts']};
      else {const key=({settings_terminal_display:'terminal',settings_notifications:'notifications',settings_code_assist:'codeAssist',settings_tray:'tray',settings_overlay:'overlay'} as const)[job.operation as 'settings_terminal_display'];const settings={...a.settings};if(job.operation==='settings_terminal_display'&&settings.terminalTheme){const {TERMINAL_THEMES}=await import('../../shared/constants');if(!Object.hasOwn(TERMINAL_THEMES,settings.terminalTheme))throw Error('Choose an installed terminal theme.');}if(job.operation==='settings_notifications'&&settings.soundVolume!==undefined)settings.soundVolume/=100;patch={[key]:settings};}
      await active();await persistSettings(patch);return revise(preferenceSnapshot(useSettingsStore.getState().settings));
    }
    case 'resource_settings': {const s=await call('resourceSnapshot');return revise({settings:s.settings});}
    case 'resource_settings_update': {const s=await call('resourceSnapshot');await unchanged({settings:s.settings});const {useResourceStore}=await import('../stores/resource-store');await useResourceStore.getState().configure(a.settings);const result=useResourceStore.getState().snapshot;if(!result)throw Error('Resource governor did not acknowledge the change.');try{await persistSettings({performance:result.settings});}catch(error){throw Error(`The live resource policy changed, but persistence was not confirmed: ${String(error)}`);}return revise({settings:result.settings});}
    default: throw Error('Unsupported agent, chat or settings operation.');
  }
}
