import { useAndroidStore } from '../stores/android-store';
import { useOpenWorkspacesStore } from '../stores/open-workspaces-store';
import { useSwarmStore } from '../stores/swarm-store';
import { useTerminalStore } from '../stores/terminal-store';
import { useFileExplorerStore } from '../stores/file-explorer-store';
import { useEnhancedWorkspaceStore } from '../stores/enhanced-workspace-store';
import { workspaceTerminals } from '../stores/sidebar-rows';
import { withinRoot } from './automation-contract';
import type { AutomationContext } from './automation-extended';

function ownerScope(root:string):string {
  const rows=useOpenWorkspacesStore.getState(),row=rows.entries.find(r=>r.key===rows.activeKey);
  const owner=useAndroidStore.getState().activeOwnerScope;
  if(!row||owner!==`row:${row.key}`)throw Error('Open the Emulator panel in the current project workspace before starting or stopping an emulator.');
  const terminals=useTerminalStore.getState(),swarm=useSwarmStore.getState();
  const owned=workspaceTerminals(terminals.sessions,row.workspaceId,useEnhancedWorkspaceStore.getState().currentWorkspaceId);
  const terminalRoot=(owned.find(t=>t.id===terminals.activeId)??owned[0])?.cwd;
  const explorerRoot=useFileExplorerStore.getState().rootPath;
  const openedSwarm=row.swarmWorkspaceId??(row.contents.includes('swarm')?swarm.openedWorkspaceId:null);
  const path=row.contents.includes('swarm')?(openedSwarm?swarm.swarms[openedSwarm]?.rootPath:null):
    row.contents.includes('terminals')?terminalRoot||explorerRoot:explorerRoot;
  if(typeof path!=='string'||!withinRoot(path,root))throw Error('This Emulator panel has no workspace inside the approved root.');
  return owner;
}

export async function executeAndroid({job,call,active}:AutomationContext):Promise<unknown> {
  const a=job.input, s=useAndroidStore.getState();
  switch(job.operation) {
    case 'android_emulator_state': return {ownerScope:s.activeOwnerScope,ownedAvds:Object.entries(s.avdOwners).filter(([,owner])=>owner===s.activeOwnerScope).map(([name])=>({name,launchId:s.avdLaunchIds[name]??null})),selectedDeviceId:s.selectedDeviceId,boot:s.emulatorBoot,stopping:s.stoppingEmulator};
    case 'android_emulator_start': {
      const owner=ownerScope(job.rootPath);
      const avds=await call('androidListAvds');
      if(!Array.isArray(avds)||!avds.some(v=>v.name===a.name))throw Error('Refresh android_avds and select an existing AVD.');
      await active();if(ownerScope(job.rootPath)!==owner)throw Error('Emulator workspace changed.');const result=await useAndroidStore.getState().launchEmulator(a.name);
      if(!result.success)throw Error(result.error||'Emulator launch refused.');
      return {accepted:true,name:a.name,note:'Inspect android_emulator_state and android_devices for boot completion.'};
    }
    case 'android_emulator_stop': {
      const owner=ownerScope(job.rootPath);
      if(s.avdOwners[a.name]!==owner||s.avdLaunchIds[a.name]!==a.launchId)throw Error('The exact emulator launch is not owned by this workspace.');
      await active();if(ownerScope(job.rootPath)!==owner)throw Error('Emulator workspace changed.');const result=await useAndroidStore.getState().stopEmulator({deviceId:a.device,expectedAvdName:a.name,expectedLaunchId:a.launchId},owner);
      if(!result.success)throw Error(result.error||'Emulator stop refused.');return {stopped:a.name};
    }
    default: return call('automationNativeExecute',job.sessionId,job.requestId);
  }
}
