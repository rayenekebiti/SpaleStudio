import {create} from 'zustand';
import {captureReviewedBrowser,installReviewedBrowser,openReviewedBrowser,clearReviewedBrowsers} from '../components/browser/browser-store';
import {useRightPanelStore} from '../components/right-panel/right-panel-store';
import {useProjectStore} from '../stores/project-store';
import {useSwarmStore} from '../stores/swarm-store';
import {useTerminalStore} from '../stores/terminal-store';
import {swarmController} from './swarm/controller';
import {prepareReviewedLaunch} from './automation-resume';
import {savedSpaceRevision} from './automation-project-plan';
import type {AutomationContext} from './automation-extended';
import type {SwarmRecord} from './swarm/types';
import {mailScript,swarmScript,notifyScript,cmdWrapper,shWrapper} from './swarm/scripts';
export interface RestoredSwarmView {token:string;projectId:string;record:SwarmRecord;released:boolean}
export const useRestoredSwarmViews=create<{views:Record<string,RestoredSwarmView>}>(()=>({views:{}}));
export function clearRestoredViews(){useRestoredSwarmViews.setState({views:{}});clearReviewedBrowsers();}
export function restoredSwarmKey(project:string|null|undefined,workspace:string){return `${project??''}/${workspace}`;}
export function getHeldRestoredSwarm(workspaceId:string){const view=useRestoredSwarmViews.getState().views[restoredSwarmKey(useProjectStore.getState().currentProject?.metadata.id,workspaceId)];return view&&!view.released?structuredClone(view.record):undefined;}
export async function prepareRestoreViews(c:AutomationContext,snapshot:any){
  if(!c.job.operation.endsWith('_plan'))return snapshot;
  const row=snapshot.record.openRows?.entries?.find((r:any)=>r.key===snapshot.record.openRows.activeKey);
  return c.call('automationRestoreViewsPrepare',c.job.sessionId,c.job.requestId,{workspaceId:snapshot.record.id,sourceRevision:snapshot.revision,browser:captureReviewedBrowser(snapshot.record.id,row?`row:${row.key}`:undefined)});
}
export function installRestoreViews(snapshot:any){
  const data=snapshot.views;if(!data)throw Error('The restore has no immutable view snapshot. Prepare a new plan.');
  installReviewedBrowser(data.viewsId,data.workspaceId,data.browser,data.browserScopes);
  for(const record of data.swarms as SwarmRecord[]){
    const key=restoredSwarmKey(data.projectId,record.workspaceId);
    if(useTerminalStore.getState().sessions.some(t=>t.workspaceId===record.workspaceId))throw Error('A live terminal owns the saved Swarm; focus its current view.');
    swarmController.holdReviewedRestore(record);
    useRestoredSwarmViews.setState(s=>({views:{...s.views,[key]:{token:data.viewsId,projectId:data.projectId,record:structuredClone(record),released:false}}}));
  }
}
export async function executeRestoredView(c:AutomationContext){
  await c.active();const snapshot=await c.call('automationNativeExecute',c.job.sessionId,c.job.requestId);
  if(c.job.operation==='browser_restored_open'){
    await c.active();openReviewedBrowser(snapshot.viewsId,snapshot.workspaceId,snapshot.tab.id);
    const panel=useRightPanelStore.getState();panel.setView('browser');panel.setCollapsed(false);
    return {accepted:true,tabId:snapshot.tab.id,manifest:snapshot.manifest};
  }
  const record=snapshot.record as SwarmRecord,key=restoredSwarmKey(useProjectStore.getState().currentProject?.metadata.id,record.workspaceId);
  const held=useRestoredSwarmViews.getState().views[key];if(!held||held.token!==snapshot.viewsId)throw Error('Restore this exact Swarm view before resuming it.');
  const helpers=snapshot.manifest.helpers;
  const expected:Record<string,string>={'sp-mail.cjs':mailScript(),'sp-mail':shWrapper('sp-mail'),'sp-mail.cmd':cmdWrapper('sp-mail'),'sp-swarm.cjs':swarmScript(),'sp-swarm':shWrapper('sp-swarm'),'sp-swarm.cmd':cmdWrapper('sp-swarm'),'sp-notify.cjs':notifyScript()};
  for(const [name,content]of Object.entries(expected)){
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(content))),b=>b.toString(16).padStart(2,'0')).join('');
    if(helpers.hashes[name]!==hash)throw Error('Saved Swarm helpers differ from this installed app. Prepare its mailbox explicitly in the app before resuming.');
  }
  const launches=await Promise.all(snapshot.manifest.targets.map((t:any)=>prepareReviewedLaunch(t,c.job.rootPath)));
  const runtime=useSwarmStore.getState().swarms[record.workspaceId];
  const runtimeRevision=await savedSpaceRevision(runtime??held.record);
  const launchRevision=await savedSpaceRevision({native:snapshot.revision,runtime:runtimeRevision,launches:launches.map(p=>p.revision)});
  if(c.job.operation==='swarm_restored_resume_plan')return {revision:snapshot.revision,launchRevision,manifest:snapshot.manifest};
  if(c.job.input.expectedLaunchRevision!==launchRevision)throw Error('Saved Swarm, live state or provider capabilities changed; review swarm_restored_resume_plan again.');
  await c.active();
  const current=useSwarmStore.getState().swarms[record.workspaceId];if(await savedSpaceRevision(current??held.record)!==runtimeRevision)throw Error('Swarm changed before acceptance.');
  let sessions:string[];
  try{sessions=await swarmController.resumeReviewedRestore(record,launches,c.signal,helpers);}
  finally{if(useSwarmStore.getState().swarms[record.workspaceId]?.agents.some(a=>a.sessionId&&useTerminalStore.getState().sessions.some(t=>t.id===a.sessionId)))useRestoredSwarmViews.setState(s=>({views:{...s.views,[key]:{...held,released:true}}}));}
  return {accepted:true,workspaceId:record.workspaceId,sessionIds:sessions,permissions:'normal',automaticProcessLaunches:false,persistentIntegrationChanges:false};
}
