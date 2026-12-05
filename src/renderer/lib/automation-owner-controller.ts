import type { MediaStore } from '../stores/media-store';
import type { StudyStore } from '../stores/study-store';
import type { MediaFile } from '../../shared/types';

export type OwnerComponent='playlist'|'queue'|'study-timer';
export interface OwnerInput {action:string;args:unknown[];expectedRevision:string}
export interface OwnerRequest {requestId:string;panelId:string;component:OwnerComponent;generation:string;scope:{projectId:string|null};input:OwnerInput}
type Data<T> = Pick<T,{[K in keyof T]:T[K] extends (...args:any[])=>any?never:K}[keyof T]>;
export interface OwnerSnapshot {component:OwnerComponent;revision:string;media?:Data<MediaStore>;study?:Data<StudyStore>}
interface Ports {media:{getState:()=>MediaStore};study:{getState:()=>StudyStore};project:()=>string|null;pickFiles:()=>Promise<unknown>;check:(id:string)=>Promise<unknown>;epoch:string}
const data=<T extends object>(state:T):Data<T>=>Object.fromEntries(Object.entries(state).filter(([,value])=>typeof value!=='function')) as Data<T>;
const copy=<T>(value:T):T=>JSON.parse(JSON.stringify(value));

export function createOwnerController(p:Ports) {
  const versions={media:{key:'',n:0},study:{key:'',n:0}};
  function snapshot(component:OwnerComponent):OwnerSnapshot {
    const isStudy=component==='study-timer',state=isStudy?data(p.study.getState()):data(p.media.getState());
    const keyData={...state} as Record<string,unknown>;
    for(const key of isStudy?['elapsedMs','stopwatchMs']:['position','duration'])delete keyData[key];
    const key=JSON.stringify(keyData),version=versions[isStudy?'study':'media'];
    if(key!==version.key){version.key=key;version.n++;}
    return copy({component,revision:p.epoch+':'+version.n,...(isStudy?{study:state}:{media:state})}) as OwnerSnapshot;
  }
  function valid(request:OwnerRequest) {
    if(p.project()!==request.scope.projectId)throw Error('The main project changed; reopen this detached view.');
    if(request.input.action!=='snapshot'&&snapshot(request.component).revision!==request.input.expectedRevision)throw Error('The owner changed since this view was read. Review the refreshed state and retry.');
  }
  async function execute(request:OwnerRequest) {
    valid(request);const {action,args:a}=request.input;let result:unknown=null;
    const s=p.study.getState(),m=p.media.getState();
    const id=()=>{const id=a[0];if(typeof id!=='string'||!m.playlists.some(row=>row.id===id))throw Error('This playlist no longer exists.');return id;};
    const playlistIndex=(index:unknown)=>{const list=m.playlists.find(row=>row.id===id())!;if(!Number.isInteger(index)||(index as number)<0||(index as number)>=list.items.length)throw Error('The selected playlist item changed.');return index as number;};
    const queueIndex=()=>{if(!Number.isInteger(a[0])||(a[0] as number)<0||(a[0] as number)>=m.queue.length)throw Error('The selected queue item changed.');return a[0] as number;};
    if(action==='snapshot')return {snapshot:snapshot(request.component),result};
    if(request.component==='playlist')switch(action){
      case 'playlistCreate':result=m.createPlaylist(a[0] as string);break;
      case 'playlistDelete':m.deletePlaylist(id());break;
      case 'playlistRename':m.renamePlaylist(id(),a[1] as string);break;
      case 'playlistPin':m.togglePinPlaylist(id());break;
      case 'playlistSelect':m.setActivePlaylist(a[0]===null?null:id());break;
      case 'playlistPlay':m.playPlaylist(id(),playlistIndex(a[1]));break;
      case 'playlistRemove':m.removeFromPlaylist(id(),playlistIndex(a[1]));break;
      case 'playlistReorder':m.reorderPlaylist(id(),playlistIndex(a[1]),playlistIndex(a[2]));break;
      case 'playlistAddFiles':{
        const playlist=id(),selected=await p.pickFiles();await p.check(request.requestId);valid(request);
        const files=Array.isArray(selected)?selected:selected?[selected]:[];
        if(files.length>1000||files.some(file=>!file||typeof file.path!=='string'||typeof file.name!=='string'||typeof file.format!=='string'||!['audio','video','html','image','pdf','code'].includes(file.mediaType)))throw Error('The picker returned unsupported media metadata.');
        if(files.length)p.media.getState().addToPlaylist(playlist,files as MediaFile[]);break;
      }
      default:throw Error('Unsupported playlist command.');
    }else if(request.component==='queue')switch(action){
      case 'queuePlay':m.playFromQueue(queueIndex());break;case 'queueRemove':m.removeFromQueue(queueIndex());break;case 'queueClear':m.clearQueue();break;default:throw Error('Unsupported queue command.');
    }else if(request.component==='study-timer')switch(action){
      case 'studyConfigure':s.configure(a[0] as Parameters<StudyStore['configure']>[0]);break;
      case 'studyFocus':s.startFocus();break;case 'studyBreak':s.startBreak(a[0]===null?undefined:a[0] as boolean);break;
      case 'studyPause':s.pause();break;case 'studyResume':s.resume();break;case 'studyReset':s.reset();break;case 'studySkip':s.skip();break;
      case 'studyStopwatchStart':s.startStopwatch();break;case 'studyStopwatchPause':s.pauseStopwatch();break;case 'studyStopwatchReset':s.resetStopwatch();break;case 'studyLap':s.lapStopwatch();break;
      default:throw Error('Unsupported Study command.');
    }else throw Error('Unsupported owner component.');
    return {snapshot:snapshot(request.component),result};
  }
  return {snapshot,execute};
}
