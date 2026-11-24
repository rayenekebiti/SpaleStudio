import catalogue from '../../shared/automation-catalog.json';
import { useProjectStore } from '../stores/project-store';
import { useOpenWorkspacesStore } from '../stores/open-workspaces-store';
import { useEnhancedWorkspaceStore } from '../stores/enhanced-workspace-store';
import { acceptOwnedRecord } from './entity-isolation';
import { foreignHistoryMessage } from '../../shared/entity-names';
import { useDockStore } from '../stores/dock-store';
import { useSwarmStore } from '../stores/swarm-store';
import { swarmController } from './swarm/controller';
import { getHeldRestoredSwarm } from './automation-restored-views';
import { useCliCapsStore } from '../stores/cli-caps-store';
import { useTerminalStore } from '../stores/terminal-store';
import { useFileExplorerStore } from '../stores/file-explorer-store';
import { useStudyStore } from '../stores/study-store';
import { useMediaStore } from '../stores/media-store';
import { useNotificationStore } from '../stores/notification-store';
import { useBrowserStore } from '../components/browser/browser-store';
import { useThemeStore } from '../stores/theme-store';
import { languageStatus, requestLanguage } from './language';
import { useSettingsStore } from '../stores/settings-store';
import { useNotesStore } from '../stores/notes-store';
import { useSnippetsStore } from '../stores/snippets-store';
import { useChatStore } from '../stores/chat-store';
import type { SwarmAgentConfig, SwarmRecord } from './swarm/types';
import { pathKey as key, withinRoot, safeSwarm, validateModel } from './automation-contract';
import {validateWslLaunchPlan,validateWslSwarmChoices} from './wsl-launch';
import type { ThemeMode } from '../../shared/types';
import { executeExtended } from './automation-extended';
import { requireNoteClosed, requireNotebookClosed, requireNoFloatingNotes } from './automation-note-controller';
import {prepareSwarmOptions,automationSwarmLaunchMode,automationSwarmSkillCatalogue} from './automation-swarm-options';
import {savedSpacePaths} from './automation-project-plan';
import {requireMemoryEditorsClosed,requireMemoryTreesClosed} from './automation-memory-controller';
import {useFloatingStore} from '../stores/floating-store';
import {installCliInstallObserver} from './automation-cli-install';

type Input = Record<string, any>;
export interface AutomationJob { sessionId: string; requestId: string; operation: string; input: Input; projectId: string; rootPath: string }
export interface AutomationStatus { enabled: boolean; internalTarget?:{historyKey:string;cli:string;label:string}|null; eligibility?: {eligible:boolean;reason?:string|null}; enabling?: boolean; name?: string; rootPath?: string; domains?: string[]; mutations?: string[]; expiresAt?: number; connections?: number; error?: string; recent?: Array<{at:number; operation:string; status:string}> }
export interface AutomationCatalogueOperation {name:string;domain:string;effect:string;description:string;confirmation?:string;adapter?:string;native?:boolean;inputSchema:Record<string,unknown>}
export const automationCatalogue:{version:number;domains:string[];operations:AutomationCatalogueOperation[]} = catalogue;
export const appCall = (method: string, ...args: unknown[]): Promise<any> => {
  const bridge = window.spalestudio as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  return bridge[method](...args);
};
async function execute(job: AutomationJob, signal: AbortSignal): Promise<unknown> {
  const { operation:name, input:a, rootPath:root } = job;
  const current = () => useProjectStore.getState().currentProject?.metadata.id ?? '';
  const active = async () => {
    signal.throwIfAborted();
    if (current() !== job.projectId || useProjectStore.getState().isSwitchingProject || useProjectStore.getState().isRestoringWorkspace
      || !await appCall('automationActive',job.sessionId,current())) throw Error('Automation session or project changed.');
    signal.throwIfAborted();
  };
  await active();
  const op = catalogue.operations.find(o => o.name === name);
  if (!op) throw Error('Unsupported automation operation');
  if ('native' in op && op.native === true) return appCall('automationNativeExecute',job.sessionId,job.requestId);
  const swarm = () => {
    const store = useSwarmStore.getState();
    if (!store.hydrated || store.hydratedFor !== job.projectId) throw Error('Swarm project is not ready.');
    const s = (op.effect==='read'&&['swarm_read','swarm_messages'].includes(name)?getHeldRestoredSwarm(a.workspaceId):undefined)??store.swarms[a.workspaceId];
    if (!s || !withinRoot(s.rootPath,root)) throw Error('Swarm is outside this approved project.');
    if (!acceptOwnedRecord('swarm',a.workspaceId,s,'automation',undefined,'workspaceId')) throw Error(foreignHistoryMessage('swarm'));
    return s;
  };
  const chat = async () => {
    const result=await appCall('chatThreads','get',{id:a.id,limit:100});
    if (!result.ok || !result.thread || !withinRoot(result.thread.cwd,root)) throw Error('Chat is outside this approved project or unavailable.');
    await appCall('automationCheckPaths',job.sessionId,job.requestId,[result.thread.cwd]);
    return result.thread;
  };
  if (op.domain === 'swarm' && typeof a.workspaceId === 'string') {
    const s=swarm();await appCall('automationCheckPaths',job.sessionId,job.requestId,[s.rootPath]);await active();
    if(JSON.stringify(swarm())!==JSON.stringify(s))throw Error('Swarm changed while checking its project scope; retry with the current record.');
    if (op.effect === 'mutate' && ['swarm_open','swarm_send','swarm_resume','swarm_goal','swarm_agent_add','swarm_agent_update','swarm_task_create','swarm_workflow_change','swarm_workflow_apply'].includes(name)) swarmController.sealAutomationLaunch(s.workspaceId);
  }
  if (op.domain === 'terminals' && typeof a.sessionId === 'string') {
    const t=useTerminalStore.getState().sessions.find(t=>t.id===a.sessionId);
    if(!t?.cwd||!withinRoot(t.cwd,root))throw Error('Terminal is outside the approved project.');
    await appCall('automationCheckPaths',job.sessionId,job.requestId,[t.cwd]);await active();
    if(useTerminalStore.getState().sessions.find(s=>s.id===a.sessionId)?.cwd!==t.cwd)throw Error('Terminal scope changed.');
  }
  if(['file_write','file_delete','file_move','file_rename','file_copy','editor_edit','editor_save','git_discard','git_branch_switch','git_stash','git_pull','git_stash_pop'].includes(name)
    || name==='editor_command'&&['undo','redo','indent','outdent','comment'].includes(a.command)) {
    const paths=[a.path,...(typeof a.directory==='string'?[a.directory]:[]),...(name==='file_rename'?[a.path.replace(/[^\\/]+$/,'')+a.name]:[])];
    const ids=await appCall('floatGetIds');await active();requireMemoryTreesClosed(paths,ids,useFloatingStore.getState().floatingPanels);
  }
  if ('method' in op && op.method) {
    if (['note_update','note_delete','note_duplicate','notebook_delete'].includes(name)) {
      const ids=await appCall('floatGetIds');await active();
      requireNoFloatingNotes(ids,useFloatingStore.getState().floatingPanels,name==='notebook_delete'?undefined:a.id);
      if(name==='notebook_delete')requireNotebookClosed(a.id);else requireNoteClosed(a.id);
    }
    if (name==='memory_save'||name==='memory_delete') {
      const ids=await appCall('floatGetIds');await active();requireMemoryEditorsClosed(a.path,ids,useFloatingStore.getState().floatingPanels);
    }
    if (name === 'file_write' && useFileExplorerStore.getState().openFiles.some(f => key(f.path) === key(a.path) && f.isDirty)) throw Error('The editor has unsaved changes. Save or close that buffer first.');
    if (['file_delete','file_move','file_rename','git_discard','git_branch_switch','git_stash','git_pull','git_stash_pop'].includes(name) && useFileExplorerStore.getState().openFiles.some(f=>f.isDirty && withinRoot(f.path,a.path))) throw Error('This operation affects a dirty editor. Save or close it first.');
    if (name.startsWith('browser_') && useBrowserStore.getState().workspaceId !== a.scope) throw Error('Only the current browser workspace can be controlled. Use browser_list.');
    const args = (op.args as unknown[]).map(p => typeof p === 'string' ? a[p] : p);
    const result = name==='memory_save'
      ? await appCall('automationMemoryEditorSave',job.sessionId,job.requestId,a.path,{title:a.title,body:a.content},null)
      : await appCall(op.method,...args);
    if (result && typeof result === 'object' && (result.ok === false || result.success === false || result.error)) throw Error(result.error || result.reason || 'The application refused this operation.');
    if (op.effect==='mutate' && (result===false || result===null)) throw Error('The operation did not report success.');
    if (op.effect==='mutate' && op.domain==='notes') await useNotesStore.getState().loadAll();
    if (op.effect==='mutate' && op.domain==='snippets') await useSnippetsStore.getState().load();
    if (name === 'files_list' && Array.isArray(result)) return result.filter(row => !/(^|[\\/])(\.git|\.env[^\\/]*|\.ssh|\.aws|\.codex|\.claude|\.agents|\.spalecontest|\.spalecontestswarm)([\\/]|$)/i.test(row.path ?? row.name ?? ''));
    return result;
  }
  switch (name) {
    case 'studio_status': { const p = useProjectStore.getState(); return {projectId:current(),name:p.currentProject?.metadata.name,dirty:p.isDirty,rootPath:root,workspaceCount:useOpenWorkspacesStore.getState().entries.length}; }
    case 'project_save': if (!await useProjectStore.getState().saveProject()) throw Error('The project was not saved.'); return {saved:true};
    case 'workspace_list': return useOpenWorkspacesStore.getState().entries.map(r => ({key:r.key,name:r.name,kind:r.kind,swarmWorkspaceId:r.swarmWorkspaceId}));
    case 'workspace_activate': {
      const row=()=>{const r=useOpenWorkspacesStore.getState().entries.find(r=>r.key===a.key);if(!r)throw Error('Unknown workspace');
        if(r.workspaceId&&r.workspaceId!==useEnhancedWorkspaceStore.getState().currentWorkspaceId)throw Error('This row would cold-restore saved processes. Use a reviewed space_plan or open it in the app.');
        if([...(r.workspacePanels??[]),...(r.toolWindows??[])].some(p=>!useDockStore.getState().model.getNodeById(p.id)))throw Error('This row would restore saved panels. Bring it forward in the app first.');return r;};
      const before=row();await appCall('automationCheckPaths',job.sessionId,job.requestId,savedSpacePaths(before));await active();if(row()!==before)throw Error('Workspace changed during scope validation.');
      useOpenWorkspacesStore.getState().activate(a.key);return {activated:a.key,restored:false};
    }
    case 'swarm_models': { const caps = await useCliCapsStore.getState().ensureLoaded(a.cli,30000,{final:true}); const policy=await appCall('swarmPermissionsGet');return {capabilities:caps,serviceTiers:caps?.serviceTiers ?? {},permissionMode:policy.values?.['cli.mode']}; }
    case 'swarm_skill_catalogue': return automationSwarmSkillCatalogue();
    case 'swarm_list': { const s = useSwarmStore.getState(); if (!s.hydrated || s.hydratedFor!==job.projectId) throw Error('Swarm project is not ready'); const rows=Object.values(s.swarms).filter(s=>withinRoot(s.rootPath,root));for(let i=0;i<rows.length;i+=100)await appCall('automationCheckPaths',job.sessionId,job.requestId,rows.slice(i,i+100).map(s=>s.rootPath));return rows.map(safeSwarm); }
    case 'swarm_read': return safeSwarm(swarm());
    case 'swarm_messages': return swarm().messages.slice(-100).map(m => ({id:m.id,fromAgentId:m.fromAgentId,toAgentId:m.toAgentId,content:m.content,timestamp:m.timestamp,type:m.type}));
    case 'swarm_create': {
      await swarmController.start();
      const store = useSwarmStore.getState();
      if (!store.hydrated || store.hydratedFor !== job.projectId) throw Error('Swarm project is not ready');
      const agents: SwarmAgentConfig[] = a.agents.map((c: Input) => ({...c,autoApprove:false,launchMode:automationSwarmLaunchMode(c)}));
      if (new Set(agents.map(c=>c.label.trim().toLowerCase())).size !== agents.length) throw Error('Agent labels must be unique');
      for (const config of agents) {
        if(config.wslPlanId){
          if(config.launchMode!=='normal')throw Error('WSL automation supports only normal launch mode.');
          if(config.serviceTier)throw Error('WSL automation has no reviewed service-tier override.');
          const plan=validateWslLaunchPlan(await appCall('wslPlanRead',config.wslPlanId));
          validateWslSwarmChoices(plan,{agentType:config.agentType,label:config.label,autoApprove:false,launchMode:'normal',model:config.model,effort:config.effort},a.rootPath);
          config.wslLinuxPath=plan.linuxPath;
        }else validateModel(config,await useCliCapsStore.getState().ensureLoaded(config.agentType,30000,{final:true}));
      }
      const selection=await prepareSwarmOptions(a,appCall);
      await appCall('automationCheckPaths',job.sessionId,job.requestId,[a.rootPath,...selection.supportingKnowledge.map(f=>f.sourcePath)]);
      await active();
      const workspaceId = useOpenWorkspacesStore.getState().createSwarmWorkspace();
      if (!workspaceId || useSwarmStore.getState().swarms[workspaceId]) throw Error('A fresh Swarm workspace could not be created');
      swarmController.sealAutomationLaunch(workspaceId);
      await swarmController.createSwarm(workspaceId,{name:a.name,goal:a.goal,rootPath:a.rootPath,agents,...selection},{signal});
      signal.throwIfAborted();
      const result = useSwarmStore.getState().swarms[workspaceId];
      if (!result) throw Error('Swarm creation did not produce a record');
      return {swarm:safeSwarm(result),launchSucceeded:result.agents.every(a=>a.status==='standby' || (a.status!=='error' && (!!a.sessionId || a.status==='done'))),note:'Inspect every agent status. Creation does not imply the models completed the task.'};
    }
    case 'swarm_send': { const s = swarm(); const target=a.target==='all'?'@all':s.agents.find(t=>t.id===a.target || t.label===a.target)?.label; if (!target) throw Error('Unknown target; use an exact agent label/id or all'); return {delivery:await swarmController.sendOperatorMessage(s.workspaceId,target,a.text)}; }
    case 'swarm_stop': { const s=swarm(); await swarmController.stopAll(s.workspaceId,{mode:'graceful',reason:'Approved automation request',preserveProgress:true,haltWorkspace:true}); return safeSwarm(useSwarmStore.getState().swarms[s.workspaceId]); }
    case 'swarm_resume': { const s=swarm(); if (a.agentIds.some((id:string)=>!s.agents.some(t=>t.id===id))) throw Error('Unknown agent id'); await swarmController.resumeMission(s.workspaceId,a.agentIds,{signal}); signal.throwIfAborted(); return safeSwarm(useSwarmStore.getState().swarms[s.workspaceId]); }
    case 'terminal_list': return useTerminalStore.getState().sessions.filter(t=>withinRoot(t.cwd ?? '',root)).map(t=>({id:t.id,name:t.name,cwd:t.cwd,type:t.type}));
    case 'terminal_interrupt': { const t=useTerminalStore.getState().sessions.find(t=>t.id===a.sessionId); if (!t || t.type!=='agent' || !withinRoot(t.cwd ?? '',root)) throw Error('No matching agent terminal in the approved root'); await appCall('terminalGuiInterrupt',t.id,t.archiveId ?? ''); return {interrupted:t.id}; }
    case 'notes_list': return appCall('notesGetAll');
    case 'snippet_delete': {
      const rows=await appCall('getSnippets');
      if (!rows.some((s:Input)=>s.id===a.id)) throw Error('Snippet does not exist.');
      await active();await appCall('deleteSnippet',a.id);
      if ((await appCall('getSnippets')).some((s:Input)=>s.id===a.id)) throw Error('The snippet was not deleted.');
      await useSnippetsStore.getState().load();return {deleted:a.id};
    }
    case 'chat_list': return appCall('chatThreads','list',{cwd:root,limit:100});
    case 'chat_read': { const t=await chat(); return {id:t.id,title:t.title,provider:t.provider,model:t.model,effort:t.effort,status:t.status,items:t.items,moreItems:t.moreItems}; }
    case 'chat_models': return appCall('chatThreads','models',{provider:a.provider});
    case 'chat_create': {
      const caps=await appCall('chatThreads','models',{provider:a.provider});
      const model=caps.models?.find((m:Input)=>m.id===a.model);
      if (!caps.ok || !model || !model.efforts?.some((e:Input)=>e.id===a.effort)) throw Error('Choose a model and effort advertised by chat_models.');
      await active();
      return useChatStore.getState().create({provider:a.provider,cwd:root,model:a.model,effort:a.effort,mode:'ask',plan:false},a.title);
    }
    case 'chat_send': { await chat();await active();return appCall('chatThreads','send',{id:a.id,text:a.text,requestId:`a:${job.sessionId.slice(0,16)}:${job.requestId}`,attachments:[]}); }
    case 'chat_cancel': {await chat();await active();return appCall('chatThreads','cancel',{id:a.id});}
    case 'chat_rename': {await chat();await active();return appCall('chatThreads','rename',{id:a.id,title:a.title});}
    case 'agents_list': { const rows=await appCall('getAgents',job.projectId);return rows.map((a:Input)=>({id:a.id,name:a.name,description:a.description,cliType:a.cliType})); }
    case 'editor_list': return useFileExplorerStore.getState().openFiles.filter(f=>withinRoot(f.path,root)).map(f=>({path:f.path,isDirty:f.isDirty,isReadOnly:f.isReadOnly}));
    case 'editor_open': await useFileExplorerStore.getState().openFile(a.path); if (!useFileExplorerStore.getState().openFiles.some(f=>key(f.path)===key(a.path))) throw Error('The file was not opened.'); return {opened:true};
    case 'study_timer': { const s=useStudyStore.getState(); return {mode:s.mode,state:s.state,remainingMs:s.getRemainingMs(),completedSessions:s.completedSessions,config:s.config,armedAt:s.armedAt,stopwatchMs:s.stopwatchMs,stopwatchRunning:s.stopwatchRunning}; }
    case 'study_start': if (useStudyStore.getState().state!=='idle') throw Error('A timer is already active; pause/reset explicitly.'); useStudyStore.getState().startFocus(); return {started:true};
    case 'study_pause': useStudyStore.getState().pause(); return {paused:true};
    case 'study_reset': useStudyStore.getState().reset(); return {reset:true};
    case 'settings_read': { const s=useSettingsStore.getState().settings; return {theme:s.theme,editor:s.editor}; }
    case 'language_read': return languageStatus();
    case 'language_set': return requestLanguage(a.language);
    case 'theme_set': useThemeStore.getState().setMode(a.theme as ThemeMode); return {theme:a.theme};
    case 'notifications_list': return useNotificationStore.getState().history.slice(-100).map(n=>({id:n.id,title:n.title,read:n.read}));
    case 'notifications_read': useNotificationStore.getState().markRead(a.id); return {read:a.id,localOnly:true};
    case 'browser_list': { const s=useBrowserStore.getState(); return {scope:s.workspaceId,tabs:s.tabs.map(t=>{let url='';try{const u=new URL(t.url);url=u.origin+u.pathname;}catch{} return {id:t.id,title:t.title,url,isLoading:t.isLoading};})}; }
    case 'media_status': { const s=useMediaStore.getState(); return {playing:s.isPlaying,position:s.position,duration:s.duration,volume:s.volume,hasItem:!!s.currentItem}; }
    case 'media_pause': useMediaStore.getState().pause(); return {paused:true};
    case 'media_play': if (!useMediaStore.getState().currentItem) throw Error('No selected media item'); useMediaStore.getState().play(); return {playing:true};
    case 'media_seek': useMediaStore.getState().seek(a.seconds); return {position:a.seconds};
    case 'media_volume': useMediaStore.getState().setVolume(a.percent/100); return {volume:a.percent};
    default: return executeExtended({job,signal,active,call:appCall,swarm,chat,adapter:'adapter' in op?op.adapter as string:undefined});
  }
}

export function installAutomation(): () => void {
  const stopInstallObserver=installCliInstallObserver();
  let stopped=false; let enabled=false; let polling=false; let running: {job:AutomationJob; controller:AbortController}|null=null;
  const changed=(status:AutomationStatus)=>{enabled=status.enabled;if(!enabled)running?.controller.abort();};
  const subscribe=(window.spalestudio as unknown as {onAutomationChanged?:(cb:(s:AutomationStatus)=>void)=>()=>void}).onAutomationChanged;
  const off=subscribe?.(changed);
  void appCall('automationStatus').then(changed).catch(()=>{});
  const poll = async () => {
    if (stopped || polling || !enabled) return; polling=true;
    try {
      const project = useProjectStore.getState().currentProject?.metadata.id ?? '';
      if (running) {
        if (!await appCall('automationActive',running.job.sessionId,project)) {enabled=false;running.controller.abort();}
        return;
      }
      const job = await appCall('automationTake',project) as AutomationJob|null;
      if (!job || stopped) {if(!stopped)changed(await appCall('automationStatus'));return;}
      const controller=new AbortController(); running={job,controller};
      void execute(job,controller.signal).then(
        value=>{const v=value as Input|null;const failed=v && typeof v==='object' && (v.ok===false || v.success===false);return appCall('automationComplete',job.sessionId,job.requestId,!failed,value ?? null);},
        error=>appCall('automationComplete',job.sessionId,job.requestId,false,{error:String(error?.message ?? error)}),
      ).catch(()=>{}).finally(()=>{running=null;});
    } catch { }
    finally { polling=false; }
  };
  const timer=setInterval(()=>void poll(),500);
  return () => { stopped=true;clearInterval(timer);off?.();running?.controller.abort();stopInstallObserver(); };
}
