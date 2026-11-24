import React, {useEffect,useRef,useState} from 'react';
import {useMediaStore} from '../stores/media-store';
import {useStudyStore, type StudyStore} from '../stores/study-store';
import {useProjectStore} from '../stores/project-store';
import {PlaylistPanel, type PlaylistController} from '../components/media/PlaylistPanel';
import {QueuePanel, type QueueController} from '../components/media/QueuePanel';
import {StudyTimerPanel,type StudyPanelController} from '../components/notes/StudyTimerPanel';
import {PanelLifecycleOwner,panelLifecycleOwner} from './panel-lifecycle-owners';
import {createOwnerController,type OwnerComponent,type OwnerInput,type OwnerRequest,type OwnerSnapshot} from './automation-owner-controller';

const call=(name:string,...args:unknown[]) => (window.spalestudio as unknown as Record<string,(...args:unknown[])=>Promise<any>>)[name](...args);
export const OWNER_VIEW_COMPONENTS=new Set<string>(['playlist','queue','study-timer']);
const busyOwners=new Set<string>();
export function ownerViewLeave(panelId:string):void {
  if(busyOwners.has(panelId))throw Error('Wait for this view command to finish before moving or closing the window.');
  const reason=panelLifecycleOwner(panelId).blocker;if(reason)throw Error(reason);
}

export function installOwnerViews():()=>void {
  if(window.spalestudio.isFloatingWindow?.())return()=>{};
  const controller=createOwnerController({media:useMediaStore,study:useStudyStore,
    project:()=>useProjectStore.getState().currentProject?.metadata.id??null,
    pickFiles:()=>call('selectFile'),check:id=>call('ownerViewCheck',id),epoch:crypto.randomUUID()});
  let stopped=false;
  const listen=(window.spalestudio as unknown as {onOwnerViewRequest:(callback:(value:{requestId:string})=>void)=>()=>void}).onOwnerViewRequest;
  const off=listen?.(async({requestId})=>{
    if(stopped)return;let request:OwnerRequest;
    try{request=await call('ownerViewClaim',requestId);}catch{return;}
    if(stopped)return;
    try{
      const result=await controller.execute(request);
      await call('ownerViewComplete',requestId,result);
    }catch(error){
      try{
        const snapshot=controller.snapshot(request.component),message=String(error instanceof Error?error.message:error);
        const small=new TextEncoder().encode(JSON.stringify(snapshot)).length<900000;
        await call('ownerViewComplete',requestId,{error:message.slice(0,2000),...(small?{snapshot}:{})});
      }catch{}
    }
  });
  return()=>{stopped=true;off?.();};
}

export function FloatingOwnerView({panelId,component}:{panelId:string;component:OwnerComponent}) {
  const [snapshot,setSnapshot]=useState<OwnerSnapshot|null>(null),[error,setError]=useState(''),[pending,setPending]=useState(false);
  const current=useRef<OwnerSnapshot|null>(null),mounted=useRef(true),chain=useRef(Promise.resolve()),polling=useRef(false),commands=useRef(0);
  const adopt=(value:OwnerSnapshot)=>{if(value.component!==component)throw Error('Owner snapshot identity changed.');current.current=value;if(mounted.current)setSnapshot(value);};
  useEffect(()=>{
    mounted.current=true;let stopped=false;
    const poll=async()=>{
      if(stopped||polling.current||commands.current)return;
      polling.current=true;
      const work=async()=>{try{
        const response=await call('ownerViewRequest',panelId,{action:'snapshot',args:[],expectedRevision:''} satisfies OwnerInput);
        if(!stopped){if(response.error)throw Error(response.error);adopt(response.snapshot);}
      }catch(reason){if(!stopped){setError(String(reason instanceof Error?reason.message:reason));current.current=null;}}finally{polling.current=false;}};
      chain.current=chain.current.then(work,work);await chain.current;
    };
    void poll();const timer=setInterval(()=>void poll(),400);
    return()=>{stopped=true;mounted.current=false;clearInterval(timer);};
  },[panelId,component]);
  const command=(action:string,args:unknown[]=[],throwError=false):Promise<any>=>{
    if(commands.current){const reason='Wait for the current view command to finish.';setError(reason);return throwError?Promise.reject(Error(reason)):Promise.resolve(undefined);}
    const expectedRevision=current.current?.revision;
    commands.current++;busyOwners.add(panelId);setPending(true);
    const work=async()=>{
      try{
        if(!mounted.current||!current.current)throw Error('The main owner is unavailable. Refresh this view before changing it.');
        const response=await call('ownerViewRequest',panelId,{action,args,expectedRevision:expectedRevision??''} satisfies OwnerInput);
        if(response.snapshot)adopt(response.snapshot);
        if(response.error)throw Error(response.error);
        if(mounted.current)setError('');return response.result;
      }catch(reason){if(mounted.current)setError(String(reason instanceof Error?reason.message:reason));if(throwError)throw reason;}
      finally{commands.current--;if(!commands.current){busyOwners.delete(panelId);if(mounted.current)setPending(false);}}
    };
    const promise=chain.current.then(work,work);chain.current=promise.then(()=>{},()=>{});return promise;
  };
  const media=snapshot?.media,study=snapshot?.study;
  const playlist:PlaylistController|null=media?{playlists:media.playlists,activePlaylistId:media.activePlaylistId,currentItem:media.currentItem,
    createPlaylist:name=>command('playlistCreate',[name],true),deletePlaylist:id=>{void command('playlistDelete',[id]);},renamePlaylist:(id,name)=>command('playlistRename',[id,name],true),
    togglePinPlaylist:id=>{void command('playlistPin',[id]);},setActivePlaylist:id=>{void command('playlistSelect',[id]);},playPlaylist:(id,index=0)=>{void command('playlistPlay',[id,index]);},
    removeFromPlaylist:(id,index)=>{void command('playlistRemove',[id,index]);},reorderPlaylist:(id,from,to)=>{void command('playlistReorder',[id,from,to]);},
    addToPlaylist:()=>{throw Error('Use the native file picker to add media.');},pickFiles:async()=>{if(media.activePlaylistId)await command('playlistAddFiles',[media.activePlaylistId]);},
  }:null;
  const queue:QueueController|null=media?{queue:media.queue,queueIndex:media.queueIndex,currentItem:media.currentItem,isPlaying:media.isPlaying,
    removeFromQueue:index=>{void command('queueRemove',[index]);},clearQueue:()=>{void command('queueClear');},playFromQueue:index=>{void command('queuePlay',[index]);}}:null;
  const timer=study?{...study,configure:(patch:Parameters<StudyStore['configure']>[0])=>{void command('studyConfigure',[patch]);},
    startFocus:()=>{void command('studyFocus');},startBreak:(long?:boolean)=>{void command('studyBreak',[long??null]);},pause:()=>{void command('studyPause');},resume:()=>{void command('studyResume');},reset:()=>{void command('studyReset');},skip:()=>{void command('studySkip');},
    startStopwatch:()=>{void command('studyStopwatchStart');},pauseStopwatch:()=>{void command('studyStopwatchPause');},resetStopwatch:()=>{void command('studyStopwatchReset');},lapStopwatch:()=>{void command('studyLap');},loadAll:async()=>{},
    getRemainingMs:()=>Math.max(0,study.totalMs-study.elapsedMs),getProgress:()=>study.totalMs===0?0:Math.min(1,study.elapsedMs/study.totalMs),getNextMode:()=>study.mode==='focus'?((study.completedSessions+1)%study.config.interval===0?'long-break':'short-break'):'focus',
  } satisfies StudyPanelController:undefined;
  return <PanelLifecycleOwner id={panelId}><div style={{height:'100%',display:'flex',flexDirection:'column'}}>
    {error&&<div role="alert" style={{padding:8,color:'var(--danger)'}}>{error} <button type="button" onClick={()=>setError('')}>Dismiss</button></div>}
    {!snapshot?<div role="status" style={{padding:16}}>Connecting to the main window…</div>:<fieldset disabled={pending||!current.current} style={{border:0,padding:0,margin:0,minWidth:0,flex:1,overflow:'hidden'}}>
      {component==='playlist'&&playlist?<PlaylistPanel controller={playlist}/>:component==='queue'&&queue?<QueuePanel controller={queue}/>:timer?<StudyTimerPanel controller={timer}/>:null}
    </fieldset>}
  </div></PanelLifecycleOwner>;
}
