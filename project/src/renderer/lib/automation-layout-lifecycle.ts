import type { AutomationContext } from './automation-extended';
import type { SpaceAgentSlot, SpaceShellSlot } from './automation-project-plan';
import { parseSpacePlan, spaceAgentLaunch } from './automation-project-plan';
import { savedSpaceRevision, savedSpacePaths } from './automation-project-plan';
import { withinRoot } from './automation-contract';
import { guardAutomationDockBack } from './automation-floating-transfer';
import { noteEditorRead } from './automation-note-controller';
import { panelLifecycleOwner } from './panel-lifecycle-owners';
import {FLOATING_GIT_COMPONENTS,captureFloatingGit} from './automation-git-transfer';
import { flushPendingSwarmDrafts, hasPendingSwarmDrafts } from './swarm-wizard-drafts';

export const LIFECYCLE_PANELS = {
  problems: ['dock_problems','Problems'], playlist: ['dock_playlist','Playlists'],
  queue: ['dock_queue','Queue'], 'source-control': ['dock_source_control','Source Control'],
  'git-diff': ['dock_git_diff','Diff'], 'git-history': ['dock_git_history','History'],
  'git-branches': ['dock_git_branches','Branches'], 'notes-browser': ['dock_notes_browser','Notes'],
  journal: ['dock_journal','Journal'], 'study-timer': ['dock_study_timer','Study Timer'],
} as const;
const cleanViews = new Set(['problems','playlist','queue','git-panel','source-control','git-diff','git-history','git-branches','notes-browser','study-timer','journal','spale-board','spale-swarm']);
const guardedViews = new Set(['playlist','git-panel','source-control','git-history','git-branches','spale-board','spale-swarm']);
type Slot = SpaceAgentSlot | SpaceShellSlot;
export interface LifecyclePanel {
  id:string; component:string; name:string; floating:boolean; retained:boolean; pinned:boolean;
  sessionId:string|null; paths:string[]; closeBlocker:string|null; floatBlocker:string|null;
  dockBlocker?:string|null;
}
export interface LifecycleRow {
  key:string; name:string; workspaceId:string|null; sessionIds:string[]; panelIds:string[];
  paths:string[]; closeBlocker:string|null; resizeBlocker:string|null;
}
export interface LifecycleSnapshot {
  revision:string; panels:LifecyclePanel[]; rows:LifecycleRow[];
  sessions:Array<{id:string;name:string;cwd:string;workspaceId:string|null}>;
}
export interface LifecyclePorts {
  snapshot():LifecycleSnapshot;
  active():Promise<void>;
  checkPaths(paths:string[]):Promise<void>;
  openPanel(component:keyof typeof LIFECYCLE_PANELS):void;
  closePanel(panel:LifecyclePanel):Promise<void>;
  floatPanel(panel:LifecyclePanel):Promise<void>;
  dockPanel(panel:LifecyclePanel):Promise<void>;
  pinPanel(panel:LifecyclePanel,pinned:boolean):Promise<void>;
  closeRow(row:LifecycleRow):Promise<void>;
  closeSessions(ids:string[]):Promise<void>;
  prepare(slots:Slot[],path:string):Promise<{revision:string;spawn(slot:Slot):Promise<string>}>;
  settleSpace(row:LifecycleRow,created:string[]):void;
}
const sameIds=(actual:string[],expected:unknown)=>Array.isArray(expected)
  && expected.length===new Set(expected).size && actual.length===expected.length
  && [...actual].sort().every((value,index)=>value===[...expected].sort()[index]);
const unchanged=(p:LifecyclePorts,revision:string)=>{if(p.snapshot().revision!==revision)throw Error('Lifecycle changed. Read lifecycle_read and review the exact affected owners again.');};
function resizeSlots(value:unknown,path:string):Slot[] {
  if(!Array.isArray(value)||value.length>12)throw Error('Choose at most 12 bounded additions.');
  if(!value.length)return [];
  return parseSpacePlan({version:1,name:'Allocation',path,preset:'custom',slots:value}).slots;
}

export async function runLayoutLifecycle(p:LifecyclePorts,name:string,a:Record<string,any>):Promise<unknown> {
  const before=p.snapshot();
  if(name==='lifecycle_read')return before;
  if(name!=='space_resize_plan')unchanged(p,a.expectedRevision);
  if(name==='panel_open') {
    if(!Object.hasOwn(LIFECYCLE_PANELS,a.component))throw Error('Unsupported named panel.');
    await p.active();unchanged(p,a.expectedRevision);p.openPanel(a.component);return p.snapshot();
  }
  if(name.startsWith('panel_')) {
    const panel=before.panels.find(panel=>panel.id===a.id);if(!panel)throw Error('This panel is not owned by the approved project.');
    await p.checkPaths(panel.paths);await p.active();unchanged(p,a.expectedRevision);
    if(name==='panel_close') {
      if(panel.closeBlocker)throw Error(panel.closeBlocker);
      if(a.expectedSessionId!==panel.sessionId||!sameIds(panel.paths,a.expectedFilePaths))throw Error('The exact panel tasks or files were not reviewed.');
      await p.closePanel(panel);
    }else if(name==='panel_float') {
      if(panel.floating||panel.retained||panel.floatBlocker)throw Error(panel.floatBlocker||'Select a docked, mounted panel.');
      await p.floatPanel(panel);
    }else if(name==='panel_dock') {
      if(!panel.floating)throw Error('This panel is not detached.');
      if(['note-editor','spalecontest-memory'].includes(panel.component)&&typeof a.expectedDraftRevision!=='string')throw Error('Read this detached draft, save it if dirty, and provide expectedDraftRevision before docking.');
      await p.dockPanel(panel);
    }else if(name==='panel_pin') {
      if(!panel.floating)throw Error('Only detached windows support pinning.');
      await p.pinPanel(panel,a.pinned);
    }else throw Error('Unsupported panel action.');
    return p.snapshot();
  }
  const row=before.rows.find(row=>row.key===a.rowKey);if(!row)throw Error('This workspace row is not owned by the approved project.');
  if(name==='workspace_row_close') {
    if(row.closeBlocker)throw Error(row.closeBlocker);
    if(!sameIds(row.sessionIds,a.expectedSessionIds)||!sameIds(row.panelIds,a.expectedPanelIds)||!sameIds(row.paths,a.expectedFilePaths))throw Error('Review the exact workspace task, panel and file lists.');
    await p.checkPaths(row.paths);await p.active();unchanged(p,a.expectedRevision);
    await p.closeRow(row);return {...p.snapshot(),closedRow:row.key,savedWorkspaceDeleted:false};
  }
  if(name==='space_resize_plan'||name==='space_resize') {
    if(row.resizeBlocker)throw Error(row.resizeBlocker);
    const remove=a.removeSessionIds as string[];
    if(!Array.isArray(remove)||remove.length>12||new Set(remove).size!==remove.length||remove.some(id=>!row.sessionIds.includes(id)))throw Error('Remove only distinct exact sessions in this Space.');
    const additions=resizeSlots(a.additions,a.path),count=row.sessionIds.length-remove.length+additions.length;
    if(count<1||count>12)throw Error('The resulting Space must have 1 to 12 terminals.');
    const removedPanels=before.panels.filter(panel=>panel.sessionId&&remove.includes(panel.sessionId));
    if(removedPanels.some(panel=>panel.closeBlocker))throw Error(removedPanels.find(panel=>panel.closeBlocker)!.closeBlocker!);
    await p.checkPaths([...new Set([...row.paths,a.path])]);
    const prepared=await p.prepare(additions,a.path);
    await p.active();unchanged(p,before.revision);
    if(name==='space_resize_plan')return {revision:before.revision,capabilitiesRevision:prepared.revision,rowKey:row.key,removeSessionIds:remove,additions,path:a.path,resultingCount:count,permissions:'normal',saved:false};
    if(prepared.revision!==a.expectedCapabilitiesRevision)throw Error('Provider capabilities changed. Read space_resize_plan again.');
    const created:string[]=[];
    try {
      await p.closeSessions(remove);
      const after=p.snapshot(),live=after.rows.find(item=>item.key===row.key);
      const retained=row.sessionIds.filter(id=>!remove.includes(id));
      if(!live||live.resizeBlocker||!sameIds(live.sessionIds,retained))throw Error('Space ownership changed during shutdown; no new terminals were started.');
      for(const slot of additions) {
        await p.active();
        const current=p.snapshot().rows.find(item=>item.key===row.key);
        if(!current||current.resizeBlocker||!sameIds(current.sessionIds,[...retained,...created]))throw Error('Space ownership changed during allocation.');
        created.push(await prepared.spawn(slot));
      }
      p.settleSpace(row,created);
    }catch(error) {
      p.settleSpace(row,created);
      throw Error('Allocation stopped after acknowledged removals and '+created.length+' accepted additions ('+created.join(', ')+'): '+String(error)+'. Inspect lifecycle_read before retrying.');
    }
    return {...p.snapshot(),createdSessionIds:created,saved:false};
  }
  throw Error('Unsupported lifecycle operation.');
}

let storesPromise:ReturnType<typeof loadStores>|undefined;
let version=0;
let lastOwners='';
const instance=crypto.randomUUID();
async function loadStores() {
  const [dock,term,files,floating,rows,workspace,project,right,owners,trust,caps,settings,create,provider,io,drafts,swarm,pair,runner,git]=await Promise.all([
    import('../stores/dock-store'),import('../stores/terminal-store'),import('../stores/file-explorer-store'),
    import('../stores/floating-store'),import('../stores/open-workspaces-store'),import('../stores/enhanced-workspace-store'),
    import('../stores/project-store'),import('../components/right-panel/right-panel-store'),import('./right-panel-owners'),
    import('../stores/trust-store'),import('../stores/cli-caps-store'),import('../stores/settings-store'),
    import('./create-terminal-session'),import('./resource-provider'),import('./terminal-io'),
    import('../components/terminal/agent-session-gui-drafts'),
    import('../stores/swarm-store'),import('../stores/pair-store'),import('../stores/runner-store'),
    import('../stores/git-store'),
  ]);
  for(const store of [dock.useDockStore,term.useTerminalStore,files.useFileExplorerStore,floating.useFloatingStore,rows.useOpenWorkspacesStore,workspace.useEnhancedWorkspaceStore,project.useProjectStore,right.useRightPanelStore,swarm.useSwarmStore,pair.usePairStore,runner.useRunnerStore,git.useGitStore])store.subscribe(()=>version++);
  return {dock:dock.useDockStore,term:term.useTerminalStore,files:files.useFileExplorerStore,floating:floating.useFloatingStore,
    rows:rows.useOpenWorkspacesStore,workspace:workspace.useEnhancedWorkspaceStore,project:project.useProjectStore,right:right.useRightPanelStore,
    suspend:rows.suspendRowTrackingKeepingRows,owners,trust:trust.useTrustStore,caps:caps.useCliCapsStore,
    settings:settings.useSettingsStore,create,provider,io,drafts,serialize:term.terminalSerializeAddons,
    swarm:swarm.useSwarmStore,pair:pair.usePairStore,runner:runner.useRunnerStore,git:git.useGitStore};
}

export async function executeLayoutLifecycle(c:AutomationContext):Promise<unknown> {
  const s=await(storesPromise??=loadStores()),root=c.job.rootPath;
  const snapshot=():LifecycleSnapshot=>{
    const dock=s.dock.getState(),term=s.term.getState(),rows=s.rows.getState(),ws=s.workspace.getState(),floating=s.floating.getState();
    const sessions=term.sessions.filter(t=>!t.chatOwned&&withinRoot(t.cwd,root));
    const controlled=new Set<string>([
      ...Object.values(s.swarm.getState().swarms).flatMap(record=>record.agents.map(agent=>agent.sessionId).filter((id):id is string=>!!id)),
      ...Object.values(s.pair.getState().pairs).flatMap(pair=>pair?[pair.mainSessionId,pair.reviewerSessionId]:[]),
      ...s.runner.getState().tasks.filter(task=>task.status==='running').map(task=>task.terminalId).filter((id):id is string=>!!id),
      ...sessions.filter(t=>t.background&&!t.workspaceParked).map(t=>t.id),
    ]);
    const allPanels=new Map<string,{id:string;component:string;name:string;config:any;retained:boolean}>();
    dock.getModel().visitNodes(node=>{if(node.getType()==='tab'){const tab=node as import('flexlayout-react').TabNode;allPanels.set(tab.getId(),{id:tab.getId(),component:tab.getComponent()??'unknown',name:tab.getName(),config:tab.getConfig()??{},retained:false});}});
    for(const row of rows.entries)for(const panel of row.workspacePanels??[])if(!allPanels.has(panel.id))allPanels.set(panel.id,{...panel,config:panel.config??{},retained:true});
    for(const panel of Object.values(floating.floatingPanels))allPanels.set(panel.panelId,{id:panel.panelId,component:panel.component,name:panel.component,config:panel.config??{},retained:false});
    const panels:LifecyclePanel[]=[],ownerVersions:string[]=[];
    for(const panel of allPanels.values()){
      const sessionId=typeof panel.config.sessionId==='string'?panel.config.sessionId:null;
      if(sessionId&&!sessions.some(t=>t.id===sessionId))continue;
      const paths=[...new Set<string>([
        ...savedSpacePaths(panel.config),
        ...(FLOATING_GIT_COMPONENTS.has(panel.component)&&s.git.getState().repoPath?[s.git.getState().repoPath!]:[]),
        ...(panel.component==='spale-swarm'?(()=>{
          const row=rows.entries.find(row=>row.key===rows.activeKey&&row.contents.includes('swarm'));
          const record=row?.swarmWorkspaceId?s.swarm.getState().swarms[row.swarmWorkspaceId]:null;
          return record?.rootPath?[record.rootPath]:[];
        })():[]),
        ...(sessionId?[sessions.find(t=>t.id===sessionId)!.cwd]:[]),
        ...(typeof panel.config.filePath==='string'?dock.editorGroup(panel.config.filePath).paths.length?dock.editorGroup(panel.config.filePath).paths:[panel.config.filePath]:[]),
        ...(Array.isArray(panel.config.editorFilePaths)?panel.config.editorFilePaths:[]),
      ])];
      if(paths.some(path=>typeof path!=='string'||!withinRoot(path,root)))continue;
      const isFloating=!!floating.floatingPanels[panel.id],dirty=paths.some(path=>s.files.getState().getOpenFile(path)?.isDirty);
      let closeBlocker:string|null=null,floatBlocker:string|null=null;
      const componentOwner=panelLifecycleOwner(panel.id);
      ownerVersions.push(panel.id+':'+JSON.stringify(componentOwner));
      let noteBusy=false;
      if(panel.component==='note-editor'&&!isFloating){
        try{const note=noteEditorRead(panel.config.noteId);noteBusy=note.dirty||note.saving;ownerVersions.push(note.revision);}
        catch{noteBusy=true;}
      }
      ownerVersions.push(panel.id+':'+s.owners.hasRightPanelUnsaved('tool:'+panel.id));
      if(panel.retained)closeBlocker='Activate this retained panel before closing it; its draft owner must be mounted.';
      else if(isFloating)closeBlocker='Dock this window back first so its current drafts and identity are acknowledged.';
      else if(panel.component==='editor'&&dirty)closeBlocker='Save this editor group before closing it; automation never discards unsaved buffers.';
      else if(panel.component==='note-editor'&&noteBusy)closeBlocker='Save this Note and keep one mounted editor before closing or detaching it.';
      else if(panel.component==='spalecontest-memory'&&s.owners.hasRightPanelUnsaved('tool:'+panel.id))closeBlocker='Save this Memory window before closing or detaching it.';
      else if(!cleanViews.has(panel.component)&&!['terminal','agent','editor','spalecontest-memory','note-editor'].includes(panel.component))closeBlocker='This panel owns private drafts or a separate controller. Close it through its app owner.';
      if(sessionId&&s.drafts.hasUnsavedAgentDrafts())closeBlocker='Wait for agent drafts to finish saving before stopping a terminal.';
      if(sessionId&&controlled.has(sessionId))closeBlocker='This session belongs to Swarm, Pair, Runner or a background controller. Stop it through that owner first.';
      if(!isFloating&&guardedViews.has(panel.component)&&(!componentOwner.mounted||componentOwner.blocker))closeBlocker=componentOwner.blocker||'Activate this panel so its draft owner can confirm it is clean.';
      if(panel.component==='spale-swarm'&&(hasPendingSwarmDrafts()||s.drafts.hasUnsavedAgentDrafts()))closeBlocker='Save this Swarm setup and pending agent drafts before hiding its view.';
      if(panel.component==='editor'&&dirty)floatBlocker='Save this editor group before detaching; native window creation has no editor-adoption acknowledgement.';
      else if(panel.component==='note-editor'&&noteBusy)floatBlocker='Save this Note and keep one mounted editor before closing or detaching it.';
      else if(panel.component==='spalecontest-memory'&&s.owners.hasRightPanelUnsaved('tool:'+panel.id))floatBlocker='Save this Memory window before closing or detaching it.';
      else if(!['terminal','agent','editor','problems','source-control','git-panel','git-diff','git-history','git-branches','notes-browser','journal','note-editor','spalecontest-memory','spale-board','playlist','queue','study-timer'].includes(panel.component))floatBlocker='This panel has no supported state-transfer owner. Use its app controls.';
      if(FLOATING_GIT_COMPONENTS.has(panel.component)&&!isFloating){
        try{captureFloatingGit(root,panel.id,panel.component);}catch(error){floatBlocker=String(error);}
      }
      if(sessionId&&s.drafts.hasUnsavedAgentDrafts())floatBlocker='Wait for agent drafts to finish saving before moving their terminal.';
      if(!isFloating&&guardedViews.has(panel.component)&&(!componentOwner.mounted||componentOwner.blocker))floatBlocker=componentOwner.blocker||'Activate this panel so its draft owner can confirm it is clean.';
      panels.push({id:panel.id,component:panel.component,name:panel.name,floating:isFloating,retained:panel.retained,pinned:!!floating.floatingPanels[panel.id]?.alwaysOnTop,sessionId,paths,closeBlocker,floatBlocker,dockBlocker:null});
    }
    const mapped:LifecycleRow[]=rows.entries.map(row=>{
      const owned=term.sessions.filter(t=>!t.chatOwned&&row.contents.includes('terminals')&&!row.spaceDraftId&&(
        !!row.workspaceId&&t.workspaceId===row.workspaceId||(!t.background||t.workspaceParked)&&!t.workspaceId&&(row.workspaceId??null)===ws.currentWorkspaceId));
      const legacyIds=row.contents.flatMap(kind=>{
        if(row.toolWindows?.some(window=>window.kind===kind))return [];
        const id=kind==='swarm'?'dock_spale_swarm':kind==='board'?'dock_spale_board':kind==='memory'?'dock_spale_memory':null;
        return id&&panels.some(panel=>panel.id===id)?[id]:[];
      });
      const panelIds=[...new Set([...legacyIds,...(row.workspacePanels??[]).map(p=>p.id),...(row.toolWindows??[]).map(p=>p.id),
        ...panels.filter(p=>p.sessionId&&owned.some(t=>t.id===p.sessionId)).map(p=>p.id)])];
      const state=s.right.getState().states['row:'+row.key],rowPanels=panelIds.map(id=>panels.find(panel=>panel.id===id));
      const swarmRoot=row.swarmWorkspaceId?s.swarm.getState().swarms[row.swarmWorkspaceId]?.rootPath:null;
      const paths=[...new Set([...owned.map(t=>t.cwd),...rowPanels.flatMap(p=>p?.paths??[]),...(state?.editorTabs??[]),...(swarmRoot?[swarmRoot]:[])])];
      let closeBlocker:string|null=null;
      if(row.spaceDraftId)closeBlocker='Finish or cancel this retained Space setup in the app before closing its row.';
      else if(row.contents.some(kind=>!['terminals','windows','board','memory','swarm'].includes(kind)))closeBlocker='Close this row-owned device or application destination through its own app controls.';
      else if(rowPanels.some(p=>!p||!!p.closeBlocker))closeBlocker='A row panel is detached, retained, dirty or has a private owner. Resolve that panel before closing the row.';
      else if(s.owners.hasRightPanelUnsaved('row:'+row.key))closeBlocker='Save or finish this workspace right-panel draft before closing.';
      else if(state?.openViews.includes('emulator'))closeBlocker='Close the emulator through its device owner before closing the row.';
      else if(s.drafts.hasUnsavedAgentDrafts())closeBlocker='Wait for pending agent drafts before closing a workspace.';
      if(owned.some(session=>controlled.has(session.id)))closeBlocker='This workspace includes controller-owned background, Swarm, Pair or Runner sessions. Stop them through their controllers first.';
      const swarm=row.swarmWorkspaceId?s.swarm.getState().swarms[row.swarmWorkspaceId]:null;
      if(row.contents.includes('swarm')&&(hasPendingSwarmDrafts()||swarm?.agents.some(agent=>agent.sessionId)))closeBlocker='Run swarm_stop and save the setup before terminating this Swarm row. panel_close only hides the view and preserves its running work.';
      ownerVersions.push(row.key+':'+s.owners.hasRightPanelUnsaved('row:'+row.key));
      const resizeBlocker=owned.some(session=>controlled.has(session.id))?'Disarm Pair and stop owned Runner/Swarm/background work before reallocating this Space.':
        !row.workspaceId||row.workspaceId!==ws.currentWorkspaceId||row.key!==rows.activeKey||row.contents.some(kind=>!['terminals','windows'].includes(kind))||row.spaceDraftId
        ?'Select an existing live Space row before reallocating its terminals.':null;
      return {key:row.key,name:row.name,workspaceId:row.workspaceId??null,sessionIds:owned.map(t=>t.id),panelIds,paths,closeBlocker,resizeBlocker};
    }).filter(row=>row.paths.every(path=>withinRoot(path,root)));
    const owners=JSON.stringify([...ownerVersions,s.drafts.hasUnsavedAgentDrafts()]);
    if(owners!==lastOwners){lastOwners=owners;version++;}
    return {revision:instance+':lifecycle:'+version,panels:panels.slice(0,256),rows:mapped.slice(0,128),sessions:sessions.slice(0,256).map(t=>({id:t.id,name:t.name,cwd:t.cwd,workspaceId:t.workspaceId??null}))};
  };
  const checkPaths=async(paths:string[])=>{if(paths.length>100||paths.some(path=>!withinRoot(path,root)))throw Error('The affected paths exceed the approved project scope.');if(paths.length&&await c.call('automationCheckPaths',c.job.sessionId,c.job.requestId,paths)!==true)throw Error('Native project-path verification failed.');};
  const current=async()=>{await c.active();if(s.project.getState().currentProject?.metadata.id!==c.job.projectId)throw Error('Project changed.');};
  const closeSessionViews=async(ids:string[])=>{
    const model=s.dock.getState().getModel(),tabs:Array<{id:string;node:import('flexlayout-react').TabNode;sessionId:string}>=[];
    model.visitNodes(value=>{if(value.getType()==='tab'){const node=value as import('flexlayout-react').TabNode,sessionId=node.getConfig()?.sessionId;if(ids.includes(sessionId))tabs.push({id:node.getId(),node,sessionId});}});
    try{await s.term.getState().closeSessionsAndWait(ids);}
    finally{
      if(s.dock.getState().getModel()===model)for(const tab of tabs)
        if(!s.term.getState().sessions.some(t=>t.id===tab.sessionId)&&model.getNodeById(tab.id)===tab.node)s.dock.getState().removeTab(tab.id);
    }
  };
  const ports:LifecyclePorts={
    snapshot,active:current,checkPaths,
    openPanel(component){const [id,title]=LIFECYCLE_PANELS[component];if(s.floating.getState().isFloating(id))throw Error('This panel is already detached. Dock it back first.');s.dock.getState().addDockTab(id,title,component);if(!s.dock.getState().getModel().getNodeById(id))throw Error('The panel did not open.');},
    async closePanel(panel){
      if(snapshot().panels.find(item=>item.id===panel.id)?.closeBlocker)throw Error('The panel owner became busy or dirty before close.');
      if(panel.component==='spale-swarm'){
        const owner=s.rows.getState().entries.find(row=>row.key===s.rows.getState().activeKey&&row.contents.includes('swarm'));
        if(!owner)throw Error('The selected Swarm view owner changed.');
        flushPendingSwarmDrafts();
        await current();unchanged(ports,c.job.input.expectedRevision);
        await s.suspend(async()=>{
          const saved=s.dock.getState().takePanelForWorkspaceMove(panel.id);
          if(!saved)throw Error('The Swarm view could not be retained.');
          const state=s.rows.getState().exportRows();
          s.rows.getState().importRows({...state,activeKey:null,entries:state.entries.map(row=>row.key===owner.key?{
            ...row,workspacePanels:[...(row.workspacePanels??[]).filter(item=>item.id!==panel.id),
              {id:panel.id,name:panel.name,component:'spale-swarm',config:saved.config??{}}],
          }:row)});
          s.rows.getState().parkSelection();
        });
        return;
      }
      if(panel.component==='spalecontest-memory'){
        if(s.owners.hasRightPanelUnsaved('tool:'+panel.id)||!await s.owners.confirmRightPanelClose('tool:'+panel.id))throw Error('Save this Memory window before closing.');
        await current();if(s.owners.hasRightPanelUnsaved('tool:'+panel.id))throw Error('Memory changed during close.');
        unchanged(ports,c.job.input.expectedRevision);
      }
      if(panel.sessionId){
        await closeSessionViews([panel.sessionId]);await current();
        if(s.term.getState().sessions.some(t=>t.id===panel.sessionId))throw Error('The terminal was replaced during shutdown. Its panel remains open.');
        return;
      }
      else if(panel.component==='editor')for(const path of panel.paths)if(s.files.getState().getOpenFile(path))s.files.getState().closeFile(path);
      s.dock.getState().removeTab(panel.id);
    },
    async floatPanel(panel){
      const {freezeAgentWindowInput}=await import('./agent-draft-close');
      const thaw=freezeAgentWindowInput(document.getElementById('root'));
      try {
      if(panel.component==='spalecontest-memory'&&(s.owners.hasRightPanelUnsaved('tool:'+panel.id)||!await s.owners.confirmRightPanelClose('tool:'+panel.id)))throw Error('Save this Memory window before detaching.');
      await current();
      unchanged(ports,c.job.input.expectedRevision);
      if(snapshot().panels.find(item=>item.id===panel.id)?.floatBlocker)throw Error('The panel owner became busy or dirty before detach.');
      const dock=s.dock.getState(),node=dock.getModel().getNodeById(panel.id) as import('flexlayout-react').TabNode;
      const editorPaths=panel.component==='editor'?dock.editorGroup(node.getConfig()?.filePath).paths:[];
      const files=editorPaths.map(path=>s.files.getState().getOpenFile(path)!);
      if(panel.component==='editor'&&!files.length)throw Error('Open this editor group before detaching.');
      if(files.some(file=>!file))throw Error('All editor buffers must be mounted before detaching.');
      const noteRevision=panel.component==='note-editor'?noteEditorRead(node.getConfig()?.noteId).revision:null;
      const gitTransfer=FLOATING_GIT_COMPONENTS.has(panel.component)?captureFloatingGit(root,panel.id,panel.component):null;
      const session=panel.sessionId?s.term.getState().sessions.find(t=>t.id===panel.sessionId):undefined;
      let scrollback:string|undefined;try{if(panel.sessionId)scrollback=s.serialize.get(panel.sessionId)?.serialize();}catch{}
      const config={...node.getConfig(),placement:dock.getPanelPlacement(panel.id),
        ...(session?{session,sessionId:session.id,scrollback}:{}),
        ...(files.length?{editorFiles:files.map(file=>({...file})),editorFilePaths:files.map(file=>file.path),filePath:files[0].path}:{}),
        ...(gitTransfer?{gitTransfer}:{}),
        rootPath:root};
      await s.floating.getState().undockPanel(panel.id,panel.component,config);
      if(!s.floating.getState().isFloating(panel.id))throw Error('Window creation failed; the original panel remains open.');
      await current();
      if(s.dock.getState().getModel()!==dock.getModel()||dock.getModel().getNodeById(panel.id)!==node
        ||files.some(file=>s.files.getState().getOpenFile(file.path)!==file)
        ||noteRevision&&noteEditorRead(node.getConfig()?.noteId).revision!==noteRevision
        ||gitTransfer&&JSON.stringify(captureFloatingGit(root,panel.id,panel.component))!==JSON.stringify(gitTransfer)
        ||panel.component==='spalecontest-memory'&&s.owners.hasRightPanelUnsaved('tool:'+panel.id)
        ||session&&s.term.getState().sessions.find(t=>t.id===session.id)!==session)throw Error('The source changed during transfer. Its original buffers remain open; inspect both windows before retrying.');
      const fileTabs:string[]=[];
      dock.getModel().visitNodes(value=>{if(value.getType()==='tab'&&files.some(file=>file.path===(value as import('flexlayout-react').TabNode).getConfig()?.filePath))fileTabs.push(value.getId());});
      for(const id of fileTabs)s.dock.getState().removeTab(id);
      for(const file of files)s.files.getState().closeFile(file.path);
      s.dock.getState().removeTab(panel.id);
      }finally{thaw();}
    },
    async dockPanel(panel){
      const release=guardAutomationDockBack(panel.id,async(component,config)=>{
        if(component!==panel.component)throw Error('The detached owner changed.');
        const paths:string[]=component==='editor'
          ?Array.isArray(config?.editorFiles)?config.editorFiles.map((file:any)=>file.path):[config?.filePath]
          :savedSpacePaths(config);
        if(component==='editor'&&paths.some(path=>!panel.paths.includes(path)))throw Error('The detached editor file list changed. Return it through its app controls.');
        if(panel.sessionId&&(config?.sessionId!==panel.sessionId||config?.replaceSessionId))throw Error('The detached terminal generation changed.');
        if(['note-editor','spalecontest-memory'].includes(component)){
          const transfer=config?.automationDraftTransfer;
          if(transfer?.component!==component||transfer?.state?.revision!==c.job.input.expectedDraftRevision||transfer.state.dirty||transfer.state.saving)throw Error('The reviewed detached draft changed or is not saved.');
          const {floatingDraftPaths}=await import('./automation-floating-editors');
          paths.push(...floatingDraftPaths(component,transfer.state,config.toolWindowState));
        }
        await checkPaths(paths);await current();
      });
      let succeeded=false;
      try{
        if(['note-editor','spalecontest-memory'].includes(panel.component))await c.call('automationFloatingExecute',c.job.sessionId,c.job.requestId,panel.id);
        else await c.call('floatRequestDockBack',panel.id);
        if((await c.call('floatGetIds')).includes(panel.id))throw Error('Dock-back has not acknowledged window closure.');
        succeeded=true;
      }finally{release(succeeded);}
    },
    async pinPanel(panel,pinned){const captured=s.floating.getState().floatingPanels[panel.id];await c.call('floatSetAlwaysOnTop',panel.id,pinned);await current();if(s.floating.getState().floatingPanels[panel.id]!==captured)throw Error('The detached window changed during pinning.');s.floating.setState(state=>({floatingPanels:{...state.floatingPanels,[panel.id]:{...captured,alwaysOnTop:pinned}}}));},
    async closeRow(row){
      const scope='row:'+row.key,captured=s.rows.getState().entries.find(item=>item.key===row.key);
      if(!await s.owners.confirmRightPanelClose(scope))throw Error('Workspace owner refused close.');
      await current();
      unchanged(ports,c.job.input.expectedRevision);
      const latest=snapshot().rows.find(item=>item.key===row.key);
      if(!latest||latest.closeBlocker||!sameIds(latest.sessionIds,row.sessionIds)||!sameIds(latest.panelIds,row.panelIds)||!sameIds(latest.paths,row.paths))throw Error('Workspace ownership changed before closing.');
      await s.suspend(async()=>{
        if(captured?.contents.includes('swarm')&&captured.swarmWorkspaceId){
          const {swarmController}=await import('./swarm/controller');
          await current();unchanged(ports,c.job.input.expectedRevision);
          const record=s.swarm.getState().swarms[captured.swarmWorkspaceId];
          if(record?.agents.some(agent=>agent.sessionId))throw Error('Swarm work resumed; stop it before closing its row.');
          await swarmController.stopAll(captured.swarmWorkspaceId,{agentIds:new Set(),mode:'graceful',haltWorkspace:true,preserveProgress:true,reason:'Close reviewed idle workspace'});
          swarmController.detach(captured.swarmWorkspaceId);
        }
        await closeSessionViews(row.sessionIds);await current();
        const after=snapshot().rows.find(item=>item.key===row.key);
        if(!after||after.sessionIds.length||after.closeBlocker||!sameIds(after.panelIds.filter(id=>!row.panelIds.includes(id)),[]))throw Error('Workspace changed during shutdown. The row was retained.');
        if(s.rows.getState().entries.find(item=>item.key===row.key)!==captured)throw Error('Workspace owner changed during shutdown.');
        if(!await s.owners.runRightPanelCleanup(scope))throw Error('Workspace cleanup was refused.');
        await current();
        const final=snapshot().rows.find(item=>item.key===row.key);
        if(!final||final.sessionIds.length||final.closeBlocker||final.panelIds.some(id=>!row.panelIds.includes(id))
          ||s.rows.getState().entries.find(item=>item.key===row.key)!==captured)throw Error('New owners arrived during cleanup. The row was retained.');
        s.rows.getState().close(row.key,{landOnDashboard:true});
        if(s.rows.getState().entries.some(item=>item.key===row.key))throw Error('Workspace remains open.');
      });
    },
    async closeSessions(ids){await s.suspend(()=>closeSessionViews(ids));},
    async prepare(slots,path){
      if(!s.trust.getState().isInsideTrusted(path)||s.trust.getState().isReadOnly(path))throw Error('The folder is not trusted for execution.');
      const capabilities:Record<string,any>={},launches:Record<string,ReturnType<typeof spaceAgentLaunch>>={};
      for(const slot of slots)if(slot.kind==='agent'){const cap=capabilities[slot.cli]??await s.caps.getState().ensureLoaded(slot.cli,30000,{final:true});capabilities[slot.cli]=cap;launches[slot.name]=spaceAgentLaunch(slot,cap);}
      const revision=await savedSpaceRevision({slots,path,capabilities});
      return {revision,async spawn(slot){
        await current();await checkPaths([path]);
        if(!s.trust.getState().isInsideTrusted(path)||s.trust.getState().isReadOnly(path))throw Error('Execution trust changed.');
        const ws=s.workspace.getState().currentWorkspaceId,agent=slot.kind==='agent';
        const resolution=agent?await s.provider.resolveAgentCli(slot.cli):null;
        if(resolution&&'error'in resolution)throw Error(resolution.error);
        await current();if(s.workspace.getState().currentWorkspaceId!==ws)throw Error('Space changed during provider resolution.');
        const choice=agent?launches[slot.name]:null;
        const session=await s.create.createQueuedTerminal({cwd:path,name:slot.name,background:false,requireExistingCwd:true,
          ...(agent?{launch:s.provider.resolvedTerminalLaunch(slot.cli,resolution as any,choice!.args),env:choice!.env,cliId:slot.cli,agentLabel:slot.name,autoConfirmTrust:false,logInput:s.settings.getState().settings.agentLog?.enabled!==false,resourceProvider:slot.cli,resourceProfile:s.provider.buildResourceProfile(slot.cli,resolution as any,path,'automation-space-resize')}:{})},{signal:c.signal,guardWorkspace:true});
        if(s.workspace.getState().currentWorkspaceId!==ws||c.signal.aborted){
          await c.call('terminalClose',session.id);
          throw Error('Space changed during launch. The unpublished new terminal was closed.');
        }
        session.type=agent?'agent':'terminal';session.workspaceId=ws??undefined;if(agent)session.cliId=slot.cli;
        s.io.beginTerminalIO(session.id);s.term.getState().addSession(session);
        return session.id;
      }};
    },
    settleSpace(row){if(s.workspace.getState().currentWorkspaceId===row.workspaceId)s.workspace.getState().markDirty();},
  };
  const result=await runLayoutLifecycle(ports,c.job.operation,c.job.input);
  if(c.job.operation==='lifecycle_read'){
    const before=result as LifecycleSnapshot;
    await checkPaths([...new Set([...before.panels.flatMap(panel=>panel.paths),...before.rows.flatMap(row=>row.paths),...before.sessions.map(session=>session.cwd)])]);
    await current();unchanged(ports,before.revision);
  }
  return result;
}
