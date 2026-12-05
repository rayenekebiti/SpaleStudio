import {useGitStore} from '../stores/git-store';
import {withinRoot,pathKey} from './automation-contract';
import {panelLifecycleOwner} from './panel-lifecycle-owners';

export const FLOATING_GIT_COMPONENTS=new Set(['source-control','git-panel','git-diff','git-history','git-branches']);
export interface FloatingGitState {version:1;repoPath:string;commitMessage:string}
export function guardFloatingGitLeave(panelId:string,allowDraft=false):void {
  const state=useGitStore.getState(),owner=panelLifecycleOwner(panelId);
  if(state.isLoading||state.pendingActions||owner.blocker)throw Error(owner.blocker||'Wait for this Git action to finish.');
  if(!allowDraft&&state.commitMessage)throw Error('This Git window has an unsaved commit message. Dock it, commit it, or clear the message before closing.');
}
function parse(value:any):FloatingGitState {
  if(!value||Object.keys(value).sort().join(',')!=='commitMessage,repoPath,version'||value.version!==1
    ||typeof value.repoPath!=='string'||value.repoPath.length>32768||typeof value.commitMessage!=='string'||value.commitMessage.length>32000)throw Error('The Git window has invalid transfer state.');
  if(!withinRoot(value.repoPath,value.repoPath))throw Error('The Git repository path is not an absolute supported path.');
  return {version:1,repoPath:value.repoPath,commitMessage:value.commitMessage};
}
export function captureFloatingGit(root:string,panelId:string,component:string,allowDraft=false):FloatingGitState {
  if(!FLOATING_GIT_COMPONENTS.has(component))throw Error('Unsupported Git window.');
  const state=useGitStore.getState();
  guardFloatingGitLeave(panelId,allowDraft);
  if(!state.repoPath||!withinRoot(state.repoPath,root))throw Error('Select an existing repository inside the approved project before moving its Git view.');
  return parse({version:1,repoPath:state.repoPath,commitMessage:state.commitMessage});
}
export async function bootstrapFloatingGit(value:unknown):Promise<void> {
  const transfer=parse(value),initial=useGitStore.getState();
  if(initial.commitMessage||initial.pendingActions)throw Error('This detached Git window already owns a draft or action.');
  await initial.setRepoPath(transfer.repoPath);
  const current=useGitStore.getState();
  if(!current.repoPath||pathKey(current.repoPath)!==pathKey(transfer.repoPath)||!['active','empty'].includes(current.repoState))throw Error('The detached Git repository could not be loaded. The repository and main-window drafts were kept.');
  current.setCommitMessage(transfer.commitMessage);
}
export function adoptFloatingGit(component:string,config:any):any {
  if(!config?.gitTransfer)return config;
  if(!FLOATING_GIT_COMPONENTS.has(component))throw Error('Git state cannot be adopted by this panel.');
  const transfer=parse(config.gitTransfer),current=useGitStore.getState();
  if(!current.repoPath||pathKey(current.repoPath)!==pathKey(transfer.repoPath)||current.isLoading||current.pendingActions)throw Error('The main Git repository changed or has an action in flight. The detached draft remains open.');
  if(current.commitMessage&&transfer.commitMessage&&current.commitMessage!==transfer.commitMessage)throw Error('Both Git windows have different commit drafts. Keep or copy those drafts before docking; neither was overwritten.');
  if(transfer.commitMessage)current.setCommitMessage(transfer.commitMessage);
  const {gitTransfer:_,...metadata}=config;return metadata;
}
