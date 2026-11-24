import { useDockStore, terminalFullscreen, toggleTerminalFullscreen } from '../stores/dock-store';
import { useTerminalStore } from '../stores/terminal-store';
import { useFileExplorerStore } from '../stores/file-explorer-store';
import { useMediaStore } from '../stores/media-store';
import { withinRoot } from './automation-contract';
import { editorSelection, editorAction } from './automation-editor';
import {viewerState,viewerAction} from './automation-view';
import type { AutomationContext } from './automation-extended';
import type { MediaFile } from '../../shared/types';

const instance=crypto.randomUUID();let layoutVersion=0,mediaVersion=0;
useDockStore.subscribe(()=>layoutVersion++);useTerminalStore.subscribe(()=>layoutVersion++);
useMediaStore.subscribe((s,p)=>{if(s.queue!==p.queue||s.playlists!==p.playlists)mediaVersion++;});
const layoutRevision=()=>`${instance}:layout:${layoutVersion}`;
const mediaRevision=()=>`${instance}:media:${mediaVersion}`;
const mediaFormats:Record<string,MediaFile['mediaType']>={mp3:'audio',wav:'audio',ogg:'audio',flac:'audio',m4a:'audio',aac:'audio',mp4:'video',webm:'video',mkv:'video',mov:'video',avi:'video'};

export async function executeWorkspace({job,call,active}:AutomationContext):Promise<unknown> {
  const {operation:name,input:a,rootPath:root}=job;
  const dock=useDockStore.getState(),term=useTerminalStore.getState(),media=useMediaStore.getState();
  const terminal=(id:string)=>{const t=term.sessions.find(t=>t.id===id&&withinRoot(t.cwd,root));if(!t)throw Error('Terminal is outside this approved project.');return t;};
  const file=(path:string)=>{if(!useFileExplorerStore.getState().getOpenFile(path))throw Error('File is not open.');};
  const tab=(id:string)=>{const t=dock.openTabs.get(id);if(!t)throw Error('Panel is not open.');if(t.sessionId)terminal(t.sessionId);if(t.filePath&&!withinRoot(t.filePath,root))throw Error('Panel is outside this project.');return t;};
  if(name.startsWith('layout_')&&name!=='layout_read'&&a.expectedRevision!==layoutRevision())throw Error('Layout changed; read layout_read again.');
  if(name.startsWith('media_')&&name!=='media_queue'&&a.expectedRevision!==mediaRevision())throw Error('Media collection changed; read media_queue again.');
  switch(name) {
    case 'viewer_state': return viewerState(a.path);
    case 'viewer_action': return viewerAction(a.path,a.expectedRevision,a.action,a.value);
    case 'editor_selection': return editorSelection(a.path);
    case 'editor_select': return editorAction(a.path,a.expectedRevision,'select',a.ranges);
    case 'editor_command': return editorAction(a.path,a.expectedRevision,a.command);
    case 'layout_read': return {revision:layoutRevision(),columns:dock.gridColumns,panels:[...dock.openTabs.values()].filter(t=>(!t.filePath||withinRoot(t.filePath,root))&&(!t.sessionId||term.sessions.some(s=>s.id===t.sessionId&&withinRoot(s.cwd,root)))).map(t=>({...t,placement:dock.getPanelPlacement(t.id)??null})),terminals:term.sessions.filter(t=>withinRoot(t.cwd,root)).map(t=>({id:t.id,minimized:term.minimizedIds.has(t.id),focused:terminalFullscreen(t.id)}))};
    case 'layout_columns': dock.setGridColumns(a.columns);return {revision:layoutRevision()};
    case 'layout_terminal': {
      terminal(a.sessionId);
      if(a.action==='minimize')term.minimizeSession(a.sessionId);else if(a.action==='restore')term.restoreSession(a.sessionId);else if(a.action==='focus') {if(!terminalFullscreen(a.sessionId))toggleTerminalFullscreen(a.sessionId);}else if(a.action==='unfocus'){if(terminalFullscreen(a.sessionId))toggleTerminalFullscreen(a.sessionId);}else term.moveSessionOrder(a.sessionId,a.action);
      return {revision:layoutRevision()};
    }
    case 'layout_terminal_drop': terminal(a.sessionId);terminal(a.targetId);if(a.sessionId===a.targetId)throw Error('Choose two distinct terminals.');dock.dropTerminal(a.sessionId,a.targetId,a.zone,a.span);return {revision:layoutRevision()};
    case 'layout_panel': tab(a.id);if(a.action==='activate')dock.activateTab(a.id);else if(a.action==='split')dock.togglePanelSplit(a.id);else {if(!dock.canMovePanelBlock(a.id))throw Error('This panel has no movable block.');dock.movePanelBlock(a.id,a.action==='left'?-1:1);}return {revision:layoutRevision()};
    case 'layout_editor_join': file(a.path);file(a.hostPath);if(!dock.joinEditorGroup(a.path,a.hostPath,a.index))throw Error('The editor group could not be joined.');return {revision:layoutRevision()};
    case 'layout_editor_reorder': file(a.path);if(a.index>=dock.editorGroup(a.path).paths.length)throw Error('Tab index is outside the editor group.');dock.moveEditorTab(a.path,a.index);return {revision:layoutRevision()};
    case 'media_queue': return {revision:mediaRevision(),items:media.queue,index:media.queueIndex,muted:media.muted,playlists:media.playlists,activePlaylistId:media.activePlaylistId};
    case 'media_mute': if(media.muted!==a.muted)media.toggleMute();return {muted:a.muted,revision:mediaRevision()};
    case 'media_queue_clear': media.clearQueue();return {revision:mediaRevision()};
    case 'media_queue_remove': case 'media_queue_play': if(a.index>=media.queue.length)throw Error('Queue index is no longer available.');if(name==='media_queue_play')media.playFromQueue(a.index);else media.removeFromQueue(a.index);return {revision:mediaRevision()};
    case 'media_playlist_select': case 'media_playlist_pin': case 'media_playlist_remove': case 'media_playlist_reorder': {
      const p=media.playlists.find(p=>p.id===a.id);if(!p)throw Error('Playlist no longer exists.');
      if(name==='media_playlist_select')media.setActivePlaylist(a.id);
      else if(name==='media_playlist_pin'){if(p.pinned!==a.pinned)media.togglePinPlaylist(a.id);}
      else {if(a.index>=p.items.length || name==='media_playlist_reorder'&&a.toIndex>=p.items.length)throw Error('Playlist item index is no longer available.');if(name==='media_playlist_remove')media.removeFromPlaylist(a.id,a.index);else media.reorderPlaylist(a.id,a.index,a.toIndex);}
      return {revision:mediaRevision()};
    }
    case 'media_import': {
      if(a.playlistId!==null&&!media.playlists.some(p=>p.id===a.playlistId))throw Error('Playlist no longer exists.');
      const items:MediaFile[]=[];
      for(const path of a.paths as string[]){const format=path.split('.').pop()!.toLowerCase(),mediaType=mediaFormats[format];if(!mediaType)throw Error('Only supported local audio/video formats can be imported.');const stat=await call('fsStat',path);if(!stat?.isFile)throw Error('Choose regular media files.');items.push({path,name:path.replace(/\\/g,'/').split('/').pop()!,format,mediaType,size:stat.size});}
      await active();if(a.expectedRevision!==mediaRevision())throw Error('Media collection changed during import.');
      if(a.playlistId===null)media.addToQueue(items);else media.addToPlaylist(a.playlistId,items);return {added:items.length,revision:mediaRevision()};
    }
    default: throw Error('Operation has no supported implementation.');
  }
}
