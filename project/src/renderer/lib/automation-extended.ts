import { useProjectStore } from '../stores/project-store';
import { spacesInScope, useEnhancedWorkspaceStore } from '../stores/enhanced-workspace-store';
import { useOpenWorkspacesStore } from '../stores/open-workspaces-store';
import { duplicateEntityNameMessage, entityNameError, foreignHistoryMessage } from '../../shared/entity-names';
import { acceptOwnedRecord } from './entity-isolation';
import { prepareWorkspaceHistoryBranch } from './workspace-terminal-history';
import { useTerminalStore } from '../stores/terminal-store';
import { useFileExplorerStore } from '../stores/file-explorer-store';
import { useSwarmStore } from '../stores/swarm-store';
import { swarmController } from './swarm/controller';
import { useCliCapsStore } from '../stores/cli-caps-store';
import { useStudyStore, TIMER_PRESETS } from '../stores/study-store';
import { useNotesStore, NOTE_TEMPLATES } from '../stores/notes-store';
import { useMediaStore } from '../stores/media-store';
import { useBrowserStore } from '../components/browser/browser-store';
import { useRunnerStore } from '../stores/runner-store';
import { useSettingsStore } from '../stores/settings-store';
import { useNotificationStore } from '../stores/notification-store';
import { useTrustStore } from '../stores/trust-store';
import { SPV_MAGIC, SPV_FORMAT_VERSION } from '../../shared/types';
import { withinRoot, pathKey, safeSwarm, validateModel } from './automation-contract';
import { acquireWorkflowRuntime } from './swarm/workflow-runtime';
import { workflowCapabilities, listWorkflowRequests, denyWorkflowRequest, revokeWorkflowRequest, applyAuthorizedWorkflowRequest, approveWorkflowPlan } from './swarm/role-requests';
import { workflowContext } from './swarm/role-changes';
import type { AutomationJob } from './automation';
import type { SwarmRecord } from './swarm/types';
import { executeAndroid } from './automation-android';
import { executeWorkspace } from './automation-workspace';
import { savedSpaceRevision, savedSpacePaths, savedSpaceManifest } from './automation-project-plan';
import { useDockStore } from '../stores/dock-store';
import {executeAgentsSettings} from './automation-agents-settings';
import {executeFilesGit} from './automation-files-git';
import {executeProjects} from './automation-projects';
import {executeContent} from './automation-content';
import {executeAssist} from './automation-assist';
import {executeBrowser} from './automation-browser';
import {executeHistory} from './automation-history';
import {executeReports} from './automation-reports';
import {executeLayoutLifecycle} from './automation-layout-lifecycle';
import {executeRunnerControls} from './automation-runner-controls';
import {executeMetadata} from './automation-metadata';
import {executeAndroidControls} from './automation-android-controls';
import {executeOs} from './automation-os';
import {executeGlobalSettings} from './automation-global-settings';
import {executeAndroidSetup} from './automation-android-setup';
import {executeWsl} from './automation-wsl';
import {executeAssistModels} from './automation-assist-models';
import {executeSetupMetadata} from './automation-setup-metadata';
import {executeExplorer} from './automation-explorer';
import {executeAndroidDisconnect} from './automation-android-disconnect';
import {executeAndroidAvds} from './automation-android-avds';
import {executePairInterjection} from './automation-pair-interjection';
import {executeTerminalTransfer} from './automation-terminal-transfer';
import {executeTeleport} from './automation-teleport';
import {executeMcp} from './automation-mcp';
import {executeHostSettings} from './automation-host-settings';
import {executeAndroidWifi} from './automation-android-wifi';
import {executeAndroidInstall} from './automation-android-install';
import {executeChatFolder} from './automation-chat-folder';
import {executeCliInstall} from './automation-cli-install';
import {executeAndroidSigning} from './automation-android-signing';
import {executeMcpProbe} from './automation-mcp-probe';
import {executeAdminConsole} from './automation-admin-console';
import {executeTerminalInsert} from './automation-terminal-insert';
import {executeProviderSettings} from './automation-provider-settings';

type Row = Record<string, any>;
export interface AutomationContext {
  adapter?: string;
  job:AutomationJob; signal:AbortSignal; active:()=>Promise<void>;
  call:(method:string,...args:any[])=>Promise<any>; swarm:()=>SwarmRecord; chat:()=>Promise<Row>;
}
function requireValue<T>(value:T, message:string):NonNullable<T> { if (value === false || value == null) throw Error(message); return value as NonNullable<T>; }
function checkResult(value:any) { if (value?.ok===false || value?.success===false || value?.error) throw Error(value.error || value.message || value.reason || value.code || 'Application refused the operation.'); return value; }
export async function executeExtended(c:AutomationContext):Promise<unknown> {
  const {job,call,active,swarm,signal}=c,{input:a,operation:name,rootPath:root}=job;
  const space=async()=>{const row=await call('workspaceRead',a.id);if(!row || row.projectId!==job.projectId)throw Error('Space does not belong to this project.');if(!acceptOwnedRecord('space',a.id,row,'automation'))throw Error(foreignHistoryMessage('space'));return row;};
  const freeSpaceNameOrThrow=async(wanted:string,exceptId?:string)=>{const list=spacesInScope(await call('workspaceList',job.projectId)??[],job.projectId);const problem=entityNameError('space',list,wanted,exceptId);if(problem)throw Error(problem);};
  const terminal=()=>{const t=useTerminalStore.getState().sessions.find(t=>t.id===a.sessionId);if(!t || !withinRoot(t.cwd??'',root))throw Error('Terminal is outside the approved project.');return t;};
  const idle=async()=>{
    for(const t of useTerminalStore.getState().sessions) if(await call('terminalHasChild',t.id))throw Error('A terminal has active work. Stop it explicitly before changing projects or Spaces.');
    if(useRunnerStore.getState().tasks.some(t=>t.status==='running'))throw Error('A build or run task is active.');
    if(useFileExplorerStore.getState().hasUnsavedFiles())throw Error('Save or close dirty editor files before changing projects or Spaces.');
    await active();
  };
  const routineInScope=(r:Row)=>r.target?.kind==='space'?withinRoot(r.target.cwd??'',root):r.target?.kind==='swarm'&&!!useSwarmStore.getState().swarms[r.target.workspaceId]&&withinRoot(useSwarmStore.getState().swarms[r.target.workspaceId].rootPath,root);
  const routineOutput=(r:Row)=>({...r,routines:r.routines?.filter(routineInScope)});
  const routineTarget=async(t:Row)=>{
    if(!routineInScope({target:t}))throw Error('Routine target is outside this approved project.');
    await call('automationCheckPaths',job.sessionId,job.requestId,[t.kind==='space'?t.cwd:useSwarmStore.getState().swarms[t.workspaceId].rootPath]);
    if(t.kind==='space'){const caps=await useCliCapsStore.getState().ensureLoaded(t.cli,30000,{final:true});if(!caps?.installed || caps.pending || caps.partial)throw Error('Routine CLI is not available.');}
  };
  switch(name) {
    case 'project_recent': return (await call('projectGetRecent')).filter((p:Row)=>withinRoot(p.filePath??p.file_path??'',root));
    case 'project_create': {
      const stat=await call('fsStat',a.path);if(!stat.isDirectory)throw Error('Choose an existing project directory.');
      const made=checkResult(await call('fsCreateFile',a.path,`${a.name}.spv`));requireValue(made?.path,'Project file could not be created.');
      const now=new Date().toISOString();const data={magic:SPV_MAGIC,formatVersion:SPV_FORMAT_VERSION,appVersion:'1.0.0',metadata:{id:crypto.randomUUID(),name:a.name,description:a.description??'',createdAt:now,updatedAt:now},layout:null,terminals:[],openRows:{entries:[],activeKey:null},activeTerminalIndex:0,sidebarCollapsed:false,activeView:'terminals',drafts:{},snippets:[]};
      requireValue(await call('projectSave',made.path,data),'Project data could not be saved; the empty file remains.');
      return {path:made.path,projectId:data.metadata.id,opened:false};
    }
    case 'project_open': {
      const currentPath=useProjectStore.getState().currentFilePath;
      if(currentPath&&pathKey(currentPath)===pathKey(a.path))return {opened:true,alreadyOpen:true,path:currentPath};
      throw Error('Opening another saved project can restore commands, permission modes and provider histories from both its file and a later crash-recovery snapshot. Those two reads are not an immutable approved transaction. Open that project in the app, then enable a fresh Agent Access grant for it. Project creation and Save As remain available.');
    }
    case 'project_close': await idle();return {closed:requireValue(await useProjectStore.getState().requestCloseProject(),'Project was kept open.')};
    case 'space_list': return call('workspaceList',job.projectId);
    case 'space_read': {const s=await space();return {id:s.id,name:s.name,description:s.description,projectId:s.projectId,revision:await savedSpaceRevision(s),...savedSpaceManifest(s,root),openFilePaths:s.openFilePaths?.filter((p:string)=>withinRoot(p,root))??[]};}
    case 'space_create': {await freeSpaceNameOrThrow(a.name);const id=requireValue(await call('workspaceSaveAs',a.name,{name:a.name,description:a.description??'',projectId:job.projectId,layout:null,terminals:[],openFilePaths:[],terminalSessionIds:[],activeTerminalId:null}),duplicateEntityNameMessage('space',a.name)+' Or the Space could not be saved.');await useEnhancedWorkspaceStore.getState().loadWorkspaceList();return {id,opened:false};}
    case 'space_save': {const s=useEnhancedWorkspaceStore.getState();requireValue(s.currentWorkspaceId,'No Space is selected.');await s.saveWorkspace(()=>s.gatherLiveState());if(useEnhancedWorkspaceStore.getState().isDirty)throw Error('Space save did not complete.');return {saved:true,id:s.currentWorkspaceId};}
    case 'space_duplicate': {
      const s=await space();await freeSpaceNameOrThrow(a.name);await active();
      const branch=await prepareWorkspaceHistoryBranch(s,[],window.spalestudio);
      const id=requireValue(await call('workspaceSaveAs',a.name,{...branch.data,id:undefined,ownerKey:undefined,projectId:job.projectId}),'Space was not copied.');await useEnhancedWorkspaceStore.getState().loadWorkspaceList();return {id,opened:false};
    }
    case 'space_rename': await space();await freeSpaceNameOrThrow(a.name,a.id);await active();if(!await useEnhancedWorkspaceStore.getState().renameWorkspace(a.id,a.name))throw Error(duplicateEntityNameMessage('space',a.name)+' Or the rename could not be saved.');if((await space()).name!==a.name)throw Error('Space rename did not complete.');return {id:a.id,name:a.name};
    case 'space_open': {
      const s=await space();if(await savedSpaceRevision(s)!==a.expectedRevision)throw Error('Saved Space changed; read space_read again.');
      const current=()=>{
        if(useEnhancedWorkspaceStore.getState().currentWorkspaceId!==a.id)throw Error(savedSpaceManifest(s,root).restoreBlocker);
        const sessions=useTerminalStore.getState().sessions.filter(t=>!t.background&&!t.chatOwned&&(!t.workspaceId||t.workspaceId===a.id));
        const row=useOpenWorkspacesStore.getState().entries.find(r=>r.workspaceId===a.id&&r.kind==='terminals');
        if(!sessions.length||!row)throw Error('This saved Space has no current live grid. Open it interactively or reconstruct a reviewed space_plan.');
        const dock=useDockStore.getState();
        if([...(row.workspacePanels??[]),...(row.toolWindows??[])].some(p=>!dock.model.getNodeById(p.id)))throw Error('Opening this row would restore a saved panel. Bring it forward in the app first.');
        return {sessions,row};
      };
      const before=current();const paths=[...new Set([...savedSpacePaths(s),...savedSpacePaths(before.row),...before.sessions.map(t=>t.cwd)])];
      checkResult(await call('automationCheckPaths',job.sessionId,job.requestId,paths));await active();
      if(await savedSpaceRevision(await space())!==a.expectedRevision)throw Error('Saved Space changed during scope validation.');await active();
      const {row}=current();useOpenWorkspacesStore.getState().setFrontView(row.key,'workspace');useOpenWorkspacesStore.getState().activate(row.key);
      return {opened:true,restored:false,launched:false,id:a.id};
    }
    case 'space_delete': await space();if(useOpenWorkspacesStore.getState().entries.some(r=>r.workspaceId===a.id))throw Error('Close this Space before deleting its saved record.');await active();return {deleted:requireValue(await useEnhancedWorkspaceStore.getState().deleteWorkspace(a.id),'Space was not deleted.')};
    case 'workspace_rename': {const s=useOpenWorkspacesStore.getState();if(!s.entries.some(r=>r.key===a.key))throw Error('Unknown row.');s.rename(a.key,a.name);return {renamed:a.key};}
    case 'workspace_reorder': {const s=useOpenWorkspacesStore.getState();if(a.keys.length!==s.entries.length || new Set(a.keys).size!==s.entries.length || a.keys.some((k:string)=>!s.entries.some(r=>r.key===k)))throw Error('Supply every current row once.');s.reorder(a.keys);return {reordered:true};}
    case 'terminal_rename': {const t=terminal();if(!useTerminalStore.getState().renameSession(t.id,a.name))throw Error('Another terminal in this workspace already has that name');return {id:t.id,name:a.name};}
    case 'terminal_focus': {const t=terminal();useTerminalStore.getState().setActive(t.id);return {focused:t.id};}
    case 'terminal_close': {const t=terminal();await useTerminalStore.getState().closeSessionAndWait(t.id);return {closed:t.id};}
    case 'terminal_transcript': {const t=terminal();if(!t.archiveId)throw Error('No retained archive for this terminal.');return call('terminalArchiveRead',t.archiveId,a.cursor??0,a.limit);}
    case 'editor_read': {const f=requireValue(useFileExplorerStore.getState().getOpenFile(a.path),'File is not open.');return {path:f.path,content:f.content,isDirty:f.isDirty};}
    case 'editor_edit': {const s=useFileExplorerStore.getState(),f=requireValue(s.getOpenFile(a.path),'File is not open.');if(f.isReadOnly)throw Error('This editor is read only.');if(f.content!==a.expectedContent)throw Error('Editor content changed; read it again.');s.updateFileContent(a.path,a.content);return {edited:true,saved:false};}
    case 'editor_save': return {saved:requireValue(await useFileExplorerStore.getState().saveFile(a.path),'File was not saved.')};
    case 'editor_close': return {closed:requireValue(await useFileExplorerStore.getState().requestCloseFile(a.path),'Editor file was kept open.')};
    case 'editor_focus': {const s=useFileExplorerStore.getState();requireValue(s.getOpenFile(a.path),'File is not open.');s.setActiveFile(a.path);return {focused:a.path};}
    case 'note_templates': return NOTE_TEMPLATES;
    case 'note_from_template': if(!NOTE_TEMPLATES.some(t=>t.id===a.template))throw Error('Unknown template.');return requireValue(await useNotesStore.getState().createFromTemplate(a.template),'Template note was not created.');
    case 'note_journal': if(!/^\d{4}-\d{2}-\d{2}$/.test(a.date)||Number.isNaN(Date.parse(a.date))||new Date(a.date).toISOString().slice(0,10)!==a.date)throw Error('Invalid ISO calendar date.');return requireValue(await useNotesStore.getState().createJournalEntry(a.date),'Journal was not created.');
    case 'study_presets': return TIMER_PRESETS;
    case 'study_preset': {const p=TIMER_PRESETS.find(p=>p.id===a.id);if(!p)throw Error('Unknown preset.');useStudyStore.getState().setPreset(p);return {preset:p};}
    case 'study_custom': useStudyStore.getState().setCustomDurations(a.focusMinutes,a.breakMinutes);return {configured:true};
    case 'study_resume': useStudyStore.getState().resume();return {state:useStudyStore.getState().state};
    case 'study_break': useStudyStore.getState().startBreak(a.long);return {mode:useStudyStore.getState().mode};
    case 'study_skip': useStudyStore.getState().skip();return {mode:useStudyStore.getState().mode};
    case 'study_stopwatch': {const s=useStudyStore.getState();if(a.action==='start')s.startStopwatch();else if(a.action==='pause')s.pauseStopwatch();else s.resetStopwatch();return {running:useStudyStore.getState().stopwatchRunning};}
    case 'study_link_note': {if(a.id!==null && !(await call('notesGetAll')).some((n:Row)=>n.id===a.id))throw Error('Unknown note.');useStudyStore.getState().setLinkedNote(a.id);useStudyStore.getState().setLinkedCategory(a.category);return {linked:true};}
    case 'study_sound': {const s=useStudyStore.getState();if(s.soundEnabled!==a.enabled)s.toggleSound();return {enabled:a.enabled};}
    case 'browser_tab_create': if(useBrowserStore.getState().workspaceId!==a.scope)throw Error('Browser workspace changed.');return useBrowserStore.getState().newTab(a.url??'about:blank',a.activate);
    case 'browser_tab_close': case 'browser_tab_activate': {const s=useBrowserStore.getState();if(s.workspaceId!==a.scope||!s.tabs.some(t=>t.id===a.id))throw Error('No tab in this browser workspace.');if(name==='browser_tab_close')s.closeTab(a.id);else s.activateTab(a.id);return {id:a.id};}
    case 'chat_delete': {await c.chat();await active();return checkResult(await call('chatThreads','delete',{id:a.id}));}
    case 'chat_export': {const t=await c.chat();return {id:t.id,title:t.title,provider:t.provider,model:t.model,items:t.items,moreItems:t.moreItems};}
    case 'notifications_clear': useNotificationStore.getState().clearAll();return {cleared:true,localOnly:true};
    case 'settings_editor': await useSettingsStore.getState().updateSettings({editor:{...useSettingsStore.getState().settings.editor,...a.editor}});return {saved:true};
    case 'media_stop': useMediaStore.getState().stop();return {stopped:true};
    case 'media_next': useMediaStore.getState().playNext();return {advanced:true};
    case 'media_previous': useMediaStore.getState().playPrevious();return {advanced:true};
    case 'media_repeat': useMediaStore.getState().setRepeat(a.mode);return {mode:a.mode};
    case 'media_shuffle': {const s=useMediaStore.getState();if(s.shuffle!==a.enabled)s.toggleShuffle();return {enabled:a.enabled};}
    case 'media_playlists': return useMediaStore.getState().playlists;
    case 'media_playlist_create': return {id:useMediaStore.getState().createPlaylist(a.name)};
    case 'media_playlist_rename': case 'media_playlist_delete': case 'media_playlist_play': {
      const s=useMediaStore.getState(),p=s.playlists.find(p=>p.id===a.id);if(!p)throw Error('Unknown playlist.');
      if(name==='media_playlist_play'&&(!(p.items.length) || (a.index??0)>=p.items.length))throw Error('Playlist has no item at this index.');
      if(name==='media_playlist_rename')s.renamePlaylist(a.id,a.name);else if(name==='media_playlist_delete')s.deletePlaylist(a.id);else s.playPlaylist(a.id,a.index??0);return {id:a.id};
    }
    case 'routines_list': return routineOutput(checkResult(await call('routinesList')));
    case 'memory_hubs': return (await call('memoryHubsGet')).filter((h:Row)=>withinRoot(h.path,root));
    case 'memory_graph': {const g=await call('memoryGraph');const nodes=g.nodes.filter((n:Row)=>withinRoot(n.id,root));const ids=new Set(nodes.map((n:Row)=>n.id));return {nodes,edges:g.edges.filter((e:Row)=>ids.has(e.from)&&ids.has(e.to)),metadataPartial:g.metadataPartial};}
    case 'git_diff': return checkResult(await call('gitReviewDiffs',a.path,{staged:a.staged,includeUntracked:false,maxBytes:131072,maxFiles:100}));
    case 'memory_notes': return (await call('memoryNotesGet')).filter((n:Row)=>withinRoot(n.id,root));
    case 'memory_keep': return checkResult(await call('memoryCaptureNote',a.path,a.title,a.content));
    case 'memory_recall': return checkResult(await call('memoryRecall',a.path,a.limit));
    case 'routine_create': await routineTarget(a.draft.target);await active();return routineOutput(checkResult(await call('routinesCreate',{expectedRevision:a.expectedRevision,draft:{...a.draft,enabled:false}})));
    case 'routine_update': case 'routine_enabled': case 'routine_delete': case 'routine_run': {
      const list=checkResult(await call('routinesList'));const r=list.routines.find((r:Row)=>r.id===a.id);if(!r||!routineInScope(r))throw Error('Routine is not in this project.');
      if(a.expectedRevision!==list.revision)throw Error('Routines changed; read the current list.');
      if(name==='routine_update')await routineTarget(a.update.target);else if(name==='routine_run'||a.enabled)await routineTarget(r.target);
      await active();const method={routine_update:'routinesUpdate',routine_enabled:'routinesSetEnabled',routine_delete:'routinesDelete',routine_run:'routinesRunNow'}[name]!;
      return routineOutput(checkResult(await call(method,{...a,requestId:`automation:${job.sessionId}:${job.requestId}`})));
    }
    case 'swarm_goal': {const s=swarm();await swarmController.rebrief(s.workspaceId,a.goal);if(useSwarmStore.getState().swarms[s.workspaceId]?.goal!==a.goal.trim())throw Error('Goal was not updated.');return safeSwarm(useSwarmStore.getState().swarms[s.workspaceId]);}
    case 'swarm_agent_add': {const s=swarm();const config={...a.agent,autoApprove:false,launchMode:'normal' as const};validateModel(config,await useCliCapsStore.getState().ensureLoaded(config.agentType,30000,{final:true}));await active();const id=requireValue(await swarmController.addAgent(s.workspaceId,config,{signal}),'Agent was not added.');signal.throwIfAborted();return {agentId:id};}
    case 'swarm_agent_update': {const s=swarm(),agent=s.agents.find(t=>t.id===a.agentId);if(!agent)throw Error('Unknown agent.');const config={...agent,...a.settings};validateModel(config,await useCliCapsStore.getState().ensureLoaded(agent.agentType,30000,{final:true}));await active();swarmController.updateAgent(s.workspaceId,agent.id,a.settings);return {updated:agent.id,appliesOnNextLaunch:true};}
    case 'swarm_agent_stop': {const s=swarm();if(!s.agents.some(t=>t.id===a.agentId))throw Error('Unknown agent.');await swarmController.stopAgent(s.workspaceId,a.agentId,'graceful');return safeSwarm(useSwarmStore.getState().swarms[s.workspaceId]);}
    case 'swarm_agent_remove': {const s=swarm(),agent=s.agents.find(t=>t.id===a.agentId);if(!agent)throw Error('Unknown agent.');if(agent.sessionId||agent.status==='spawning')throw Error('Stop the agent explicitly before removing it.');swarmController.removeAgent(s.workspaceId,a.agentId);return {removed:a.agentId};}
    case 'swarm_task_remove': {const s=swarm();if(!s.tasks.some(t=>t.id===a.taskId))throw Error('Unknown task.');await swarmController.removeTask(s.workspaceId,a.taskId);return safeSwarm(useSwarmStore.getState().swarms[s.workspaceId]);}
    case 'swarm_task_create': {const s=swarm();const taskId=await swarmController.createOperatorTask(s.workspaceId,a.task,a.rosterRevision,a.taskRevision,signal);return {taskId,swarm:safeSwarm(useSwarmStore.getState().swarms[s.workspaceId]),note:'Assignment is recorded. Agent execution follows existing Swarm permissions and capacity; inspect agent status.'};}
    case 'swarm_open': {const s=swarm();if(!useOpenWorkspacesStore.getState().ensureSwarmWorkspaceRow(s.workspaceId))throw Error('The Swarm row could not be opened.');useSwarmStore.getState().openSaved(s.workspaceId);if(!await useSwarmStore.getState().ensureHistoryLoaded(s.workspaceId))throw Error('Swarm history could not be restored.');return safeSwarm(swarm());}
    case 'swarm_workflow_change': {
      const s=swarm();if(a.plan.workspaceId!==s.workspaceId)throw Error('Plan belongs to another Swarm.');
      const release=acquireWorkflowRuntime();try{await active();return approveWorkflowPlan(a.plan);}finally{release();}
    }
    case 'swarm_delete': {const s=swarm();if(s.agents.some(a=>a.sessionId||a.status==='spawning'))throw Error('Stop all agents before deleting this Swarm.');await swarmController.destroySwarm(s.workspaceId);return {deleted:s.workspaceId};}
    case 'swarm_workflow': {const s=swarm(),release=acquireWorkflowRuntime();try{const context=workflowContext(s);if(!context.ok)throw Error(context.code);return {capabilities:await workflowCapabilities(),context:context.value,requests:await listWorkflowRequests(s.workspaceId,context.value.scopeId)};}finally{release();}}
    case 'swarm_workflow_apply': case 'swarm_workflow_deny': case 'swarm_workflow_revoke': {
      const s=swarm(),release=acquireWorkflowRuntime();try{const ctx=workflowContext(s);if(!ctx.ok)throw Error(ctx.code);const rows=await listWorkflowRequests(s.workspaceId,ctx.value.scopeId);const request=rows.find(r=>r.requestId===a.workflowRequestId);if(!request)throw Error('No bound workflow request.');await active();
        if(name==='swarm_workflow_apply')return applyAuthorizedWorkflowRequest(request.requestId);
        const out=name==='swarm_workflow_deny'?await denyWorkflowRequest(request.requestId):await revokeWorkflowRequest(request.requestId);return {decided:out.state==='denied'||out.state==='revoked',state:out.state,code:'code' in out?out.code:undefined};
      }finally{release();}
    }
    case 'runner_tasks': {const s=useRunnerStore.getState();return {tasks:s.tasks.filter(t=>withinRoot(t.cwd,root)),problems:s.problems.filter(p=>withinRoot(p.file??'',root))};}
    case 'runner_targets': case 'runner_plan': return call('automationRunnerRead',job.sessionId,job.requestId);
    case 'runner_start': {
      if(useTrustStore.getState().isReadOnly(a.path))throw Error('This folder is read only; its Run permission has not been granted.');
      if(useFileExplorerStore.getState().hasUnsavedFiles())throw Error('Save or close dirty editor buffers before approving a run. Automation never saves unrelated editors.');
      await active();const result=checkResult(await call('automationRunnerStart',job.sessionId,job.requestId));
      if(!result?.session?.id || !result?.plan)throw Error('Native launch did not produce a task.');
      const taskId=useRunnerStore.getState().adoptApprovedRun(result.plan,result.session);
      return {taskId,terminalId:result.session.id,accepted:true,note:'The task is visible in Studio. Inspect runner_tasks and terminal_transcript for completion; revoking access does not stop an accepted task.'};
    }
    case 'runner_stop': {const s=useRunnerStore.getState(),t=s.tasks.find(t=>t.id===a.id&&withinRoot(t.cwd,root));if(!t)throw Error('No run task in this project.');s.stopTask(t.id);return {stopRequested:t.id};}
    default:
      if(c.adapter==='agents-settings')return executeAgentsSettings(c);
      if(c.adapter==='files-git')return executeFilesGit(c);
      if(c.adapter==='projects')return executeProjects(c);
      if(c.adapter==='content')return executeContent(c);
      if(c.adapter==='assist')return executeAssist(c);
      if(c.adapter==='browser')return executeBrowser(c);
      if(c.adapter==='history')return executeHistory(c);
      if(c.adapter==='reports')return executeReports(c);
      if(c.adapter==='layout-lifecycle')return executeLayoutLifecycle(c);
      if(c.adapter==='runner-controls')return executeRunnerControls(c);
      if(c.adapter==='metadata')return executeMetadata(c);
      if(c.adapter==='android-controls')return executeAndroidControls(c);
      if(c.adapter==='os')return executeOs(c);
      if(c.adapter==='global-settings')return executeGlobalSettings(c);
      if(c.adapter==='android-setup')return executeAndroidSetup(c);
      if(c.adapter==='wsl')return executeWsl(c);
      if(c.adapter==='assist-models')return executeAssistModels(c);
      if(c.adapter==='setup-metadata')return executeSetupMetadata(c);
      if(c.adapter==='explorer')return executeExplorer(c);
      if(c.adapter==='android-disconnect')return executeAndroidDisconnect(c);
      if(c.adapter==='android-avds')return executeAndroidAvds(c);
      if(c.adapter==='android-avd-create')return executeAndroidAvds(c);
      if(c.adapter==='pair-interjection')return executePairInterjection(c);
      if(c.adapter==='terminal-transfer')return executeTerminalTransfer(c);
      if(c.adapter==='teleport')return executeTeleport(c);
      if(c.adapter==='mcp')return executeMcp(c);
      if(c.adapter==='host-settings')return executeHostSettings(c);
      if(c.adapter==='android-wifi')return executeAndroidWifi(c);
      if(c.adapter==='android-install')return executeAndroidInstall(c);
      if(c.adapter==='chat-folder')return executeChatFolder(c);
      if(c.adapter==='cli-install')return executeCliInstall(c);
      if(c.adapter==='android-signing')return executeAndroidSigning(c);
      if(c.adapter==='mcp-probe')return executeMcpProbe(c);
      if(c.adapter==='admin-console')return executeAdminConsole(c);
      if(c.adapter==='terminal-insert')return executeTerminalInsert(c);
      if(c.adapter==='provider-settings')return executeProviderSettings(c);
      return name.startsWith('android_')?executeAndroid(c):executeWorkspace(c);
  }
}
