import { configureLocalTechnicalHistory, flushLocalTechnicalHistory, localTechnicalHistoryEnabled, readLocalTechnicalHistory, subscribeLocalTechnicalHistory } from './local-technical-history';
import type { subscribeTerminalCloses } from './terminal-close';
import type { useOpenWorkspacesStore } from '../stores/open-workspaces-store';
import type { useTerminalStore } from '../stores/terminal-store';
import type { useDockStore } from '../stores/dock-store';
import type { useFloatingStore } from '../stores/floating-store';
import type { useProjectStore } from '../stores/project-store';
import type { useDestinationStore } from '../stores/destination-store';
import type { useSpaceLaunchStore } from '../stores/space-launch-store';
import type { useSettingsStore } from '../stores/settings-store';
import type { useSwarmStore } from '../stores/swarm-store';
import { finishSession } from './startup-metrics';
const closeRun = (): void => { finishSession(); flushLocalTechnicalHistory(); };
import { LIFECYCLE_SCHEMA, type LifecycleEntity, type LifecycleKind, type LifecyclePhase } from '../../shared/lifecycle-journal';
import { mountedLifecycleJournal, LIFECYCLE_CAPACITY } from './lifecycle-journal';
export interface LifecycleSources {terminalCloses:typeof subscribeTerminalCloses; rows:typeof useOpenWorkspacesStore;terminals:typeof useTerminalStore;dock:typeof useDockStore;floating:typeof useFloatingStore;project:typeof useProjectStore;destination:typeof useDestinationStore;launch:typeof useSpaceLaunchStore;settings:typeof useSettingsStore;swarm:typeof useSwarmStore }
type Item={entity:LifecycleEntity;ref:number;owner?:number;kind:LifecycleKind;phase:LifecyclePhase};
const kind=(value:unknown):LifecycleKind=>value==='terminals'?'space':value==='skills'?'addons':(LIFECYCLE_SCHEMA.kinds as readonly unknown[]).includes(value)?value as LifecycleKind:'unknown';
const phase=(value:unknown):LifecyclePhase=>(LIFECYCLE_SCHEMA.phases as readonly unknown[]).includes(value)?value as LifecyclePhase:'unknown';
const componentKind:Record<string,LifecycleKind>={'terminal':'terminal','agent':'agent','editor':'editor','file-editor':'editor','spale-swarm':'swarm','spale-board':'board','spalecontest-memory':'memory','browser':'browser','android-preview':'emulator'};
export function observeLifecycle(s:LifecycleSources,devWindow?:Window,localWindow?:Window):()=>void {
 const journal=mountedLifecycleJournal();let disposed=false,initial=true,previous=new Map<string,Item>(),selection=new Map<string,number>();
 let summary={workspaceCount:0,windowCount:0,terminalCount:0,observedLimit:2048};
 const key=(entity:string,id:string)=>entity+':'+(s.project.getState().currentProject?.metadata.id??'none')+':'+id;
 const ref=(entity:string,id:string)=>journal.alias(key(entity,id));
 function capture(){
  if(disposed)return;const next=new Map<string,Item>();
  const add=(id:string,item:Item)=>{if(next.size<2048)next.set(id,item);};
  const projectId=s.project.getState().currentProject?.metadata.id;
  if(projectId)add('project',{entity:'project',ref:ref('project',projectId),kind:'unknown',phase:'active'});
  const rows=s.rows.getState(),byWorkspace=new Map<string,number>(),byTerminal=new Map<string,number>(),byWindow=new Map<string,number>();
  for(const row of rows.entries.slice(0,2048)){
   const id=ref('workspace',row.key);if(row.workspaceId)byWorkspace.set(row.workspaceId,id);
   for(const tool of row.toolWindows??[])byWindow.set(tool.id,id);
   if(row.swarmWorkspaceId)for(const agent of s.swarm.getState().swarms[row.swarmWorkspaceId]?.agents??[])if(agent.sessionId)byTerminal.set(agent.sessionId,id);
   add(key('workspace',row.key),{entity:'workspace',ref:id,kind:kind(row.kind),phase:row.spaceDraftId?'setup':'active'});
  }
  for(const session of s.terminals.getState().sessions.slice(0,2048)){
   const owner=byTerminal.get(session.id)??(session.workspaceId?byWorkspace.get(session.workspaceId):undefined);
   add(key('terminal',session.id),{entity:'terminal',ref:ref('terminal',session.id),owner,kind:kind(session.type),phase:phase(session.launchState??(session.workspaceParked?'parked':session.runtimeState??(session.isActive?'active':'inactive')))});
  }
  const activeRow=rows.entries.find(row=>row.key===rows.activeKey);
  s.dock.getState().model.visitNodes(node=>{
   if(node.getType()!=='tab'||next.size>=2048)return;const tab=node as import('flexlayout-react').TabNode,id=tab.getId(),config=tab.getConfig();
   const owner=byWindow.get(id)??(typeof config?.ownerRowKey==='string'?ref('workspace',config.ownerRowKey):tab.getComponent()==='spale-swarm'&&activeRow?.swarmWorkspaceId?ref('workspace',activeRow.key):undefined);
   add(key('window',id),{entity:'window',ref:ref('window',id),owner,kind:componentKind[tab.getComponent()??'']??'unknown',phase:'docked'});
  });
  for(const panel of Object.values(s.floating.getState().floatingPanels).slice(0,2048))add(key('window',panel.panelId),{entity:'window',ref:ref('window',panel.panelId),owner:byWindow.get(panel.panelId),kind:componentKind[panel.component]??'unknown',phase:'floating'});
  const launch=s.launch.getState().launch;
  if(launch&&launch.projectId===(projectId??null))for(const row of launch.rows.slice(0,2048)){
   const id=row.sessionId??'opening:'+launch.token+':'+row.key,owner=launch.ownerRowKey?ref('workspace',launch.ownerRowKey):launch.workspaceId?byWorkspace.get(launch.workspaceId):undefined;
   add(key('terminal',id),{entity:'terminal',ref:ref('terminal',id),owner,kind:'terminal',phase:phase(row.phase)});
  }
  for(const [id,old]of previous)if(!next.has(id))journal.record({...old,action:'removed'});
  for(const [id,item]of next){const old=previous.get(id);if(!old)journal.record({...item,action:initial?'observed':'added'});else if(item.ref!==old.ref||item.phase!==old.phase||item.owner!==old.owner||item.kind!==old.kind)journal.record({...item,action:'state'});}
  previous=next;
  const selections:Array<[LifecycleEntity,number,LifecycleKind]>=[['workspace',rows.activeKey?ref('workspace',rows.activeKey):0,activeRow?kind(activeRow.kind):'unknown'],['terminal',s.terminals.getState().activeId?ref('terminal',s.terminals.getState().activeId!):0,'terminal']];
  const selected=s.dock.getState().model.getActiveTabset()?.getSelectedNode();selections.push(['window',selected?ref('window',selected.getId()):0,'unknown']);
  const destination=s.destination.getState().open;selections.push(['surface',destination?journal.alias('surface:'+destination):0,kind(destination)]);
  for(const [entity,id,k]of selections)if(selection.get(entity)!==id){selection.set(entity,id);journal.record({entity,ref:id,action:initial?'observed':'selected',kind:k,phase:id?'active':'none'});}
  initial=false;
  summary={workspaceCount:rows.entries.length,windowCount:[...next.values()].filter(i=>i.entity==='window').length,terminalCount:s.terminals.getState().sessions.length,observedLimit:2048};
 }
 const safeCapture=()=>{try{capture();}catch{}};
 const syncLocalPreference=()=>{const state=s.settings.getState();if(state.loaded)configureLocalTechnicalHistory(state.settings.privacy?.localDiagnostics===true);};
 syncLocalPreference();
 journal.record({entity:'observer',ref:0,action:'mounted'});
 safeCapture();
 const unsubscribes=[s.rows,s.terminals,s.dock,s.floating,s.project,s.destination,s.launch,s.swarm].map(store=>store.subscribe(safeCapture));
 unsubscribes.push(s.terminalCloses((id,p)=>journal.record({entity:'terminal',ref:ref('terminal',id),kind:'terminal',action:p==='closing'?'closing':'state',phase:p})));
 const reader=Object.freeze({read:()=>({mounted:!disposed,capacity:LIFECYCLE_CAPACITY,...journal.read(),current:{...summary}}),readFull:()=>disposed?null:readLocalTechnicalHistory()});
 const target=localWindow??devWindow;
 const expose=()=>{if(!target)return;if(devWindow||localTechnicalHistoryEnabled())Object.defineProperty(target,'__spaleLifecycleJournal',{value:reader,configurable:true,writable:false,enumerable:false});else if((target as Window&{__spaleLifecycleJournal?:unknown}).__spaleLifecycleJournal===reader)delete (target as Window&{__spaleLifecycleJournal?:unknown}).__spaleLifecycleJournal;};
 expose();
 unsubscribes.push(s.settings.subscribe(syncLocalPreference));
 let lastLocalEnabled=localTechnicalHistoryEnabled();
 unsubscribes.push(subscribeLocalTechnicalHistory(()=>{const enabled=localTechnicalHistoryEnabled(),started=enabled&&!lastLocalEnabled;lastLocalEnabled=enabled;expose();if(started){previous=new Map();initial=true;safeCapture();}}));
 target?.addEventListener?.('pagehide',closeRun);
 return()=>{if(disposed)return;disposed=true;unsubscribes.forEach(off=>off());journal.record({entity:'observer',ref:0,action:'unmounted'});closeRun();target?.removeEventListener?.('pagehide',closeRun);if(target&&(target as Window&{__spaleLifecycleJournal?:unknown}).__spaleLifecycleJournal===reader)delete (target as Window&{__spaleLifecycleJournal?:unknown}).__spaleLifecycleJournal;};
}
