import { create } from 'zustand';
import type { StudySession, StudySessionInput, StudyStats } from '../../shared/types';

export interface TimerPreset {
  id: string;
  name: string;
  focusMinutes: number;
  shortBreakMinutes: number;
  longBreakMinutes: number;
  sessionsBeforeLong: number;
}

export const TIMER_PRESETS: TimerPreset[] = [
  { id: 'pomodoro', name: 'Pomodoro', focusMinutes: 25, shortBreakMinutes: 5, longBreakMinutes: 15, sessionsBeforeLong: 4 },
  { id: 'deep-work', name: 'Deep Work', focusMinutes: 50, shortBreakMinutes: 10, longBreakMinutes: 30, sessionsBeforeLong: 2 },
  { id: 'short-sprint', name: 'Short Sprint', focusMinutes: 15, shortBreakMinutes: 3, longBreakMinutes: 10, sessionsBeforeLong: 4 },
  { id: 'extended', name: 'Extended', focusMinutes: 90, shortBreakMinutes: 15, longBreakMinutes: 30, sessionsBeforeLong: 2 },
];

export type TimerMode = 'idle' | 'focus' | 'short-break' | 'long-break';
export type TimerState = 'idle' | 'running' | 'paused';

export interface StudyConfig {
  presetId:string; presetName:string; focus:number; shortBreak:number; longBreak:number; interval:number;
  autoStart:boolean; sound:boolean; goal:number; setupOpen:boolean; label:string;
}
export const STUDY_CONFIG_KEY='stp_settings_v1';
export const STUDY_RANGE={focus:{min:1,max:240},shortBreak:{min:1,max:60},longBreak:{min:1,max:120},interval:{min:1,max:12},goal:{min:1,max:24}};
export const DEFAULT_STUDY_CONFIG:StudyConfig={presetId:'pomodoro',presetName:'Pomodoro',focus:25,shortBreak:5,longBreak:15,interval:4,autoStart:true,sound:true,goal:6,setupOpen:true,label:''};
export function parseStudyConfig(value:unknown):StudyConfig {
  const raw=value&&typeof value==='object'?value as Record<string,unknown>:{};
  const result={...DEFAULT_STUDY_CONFIG};
  for(const key of ['focus','shortBreak','longBreak','interval','goal'] as const){const v=raw[key],bounds=STUDY_RANGE[key];if(typeof v==='number'&&Number.isFinite(v))result[key]=Math.min(bounds.max,Math.max(bounds.min,Math.round(v)));}
  for(const key of ['autoStart','sound','setupOpen'] as const)if(typeof raw[key]==='boolean')result[key]=raw[key];
  if(typeof raw.label==='string')result.label=raw.label.slice(0,60);
  const matching=TIMER_PRESETS.find(p=>p.id===raw.presetId&&p.focusMinutes===result.focus&&p.shortBreakMinutes===result.shortBreak&&p.longBreakMinutes===result.longBreak&&p.sessionsBeforeLong===result.interval);
  if(matching){result.presetId=matching.id;result.presetName=matching.name;}
  else if(raw.presetId!==undefined){result.presetId='custom';result.presetName='Custom';}
  return result;
}
function presetFor(config:StudyConfig):TimerPreset{return {id:config.presetId,name:config.presetName,focusMinutes:config.focus,shortBreakMinutes:config.shortBreak,longBreakMinutes:config.longBreak,sessionsBeforeLong:config.interval};}

export interface StudyStore {
  config:StudyConfig; armedAt:number|null; configure:(patch:Partial<StudyConfig>)=>void;
  mode:TimerMode;state:TimerState;preset:TimerPreset;customFocusMinutes:number;customBreakMinutes:number;useCustom:boolean;
  totalMs:number;elapsedMs:number;startedAt:number|null;pausedAt:number|null;completedSessions:number;linkedNoteId:number|null;linkedCategory:string;
  isStopwatch:boolean;stopwatchLaps:number[];lapStopwatch:()=>void;stopwatchMs:number;stopwatchRunning:boolean;stopwatchStartedAt:number|null;sessions:StudySession[];stats:StudyStats;soundEnabled:boolean;
  setPreset:(preset:TimerPreset)=>void;setCustomDurations:(focus:number,breakMin:number)=>void;toggleCustom:()=>void;
  startFocus:()=>void;startBreak:(long?:boolean)=>void;pause:()=>void;resume:()=>void;reset:()=>void;skip:()=>void;tick:()=>void;completeSession:(automatic?:boolean)=>void;
  startStopwatch:()=>void;pauseStopwatch:()=>void;resetStopwatch:()=>void;tickStopwatch:()=>void;
  setLinkedNote:(id:number|null)=>void;setLinkedCategory:(category:string)=>void;toggleSound:()=>void;
  loadSessions:()=>Promise<void>;loadStats:()=>Promise<void>;loadAll:()=>Promise<void>;getRemainingMs:()=>number;getProgress:()=>number;getNextMode:()=>TimerMode;
}
interface StudyRuntime {
  now:()=>number; storage:Pick<Storage,'getItem'|'setItem'>|null;
  save:(input:StudySessionInput)=>Promise<unknown>;sessions:()=>Promise<StudySession[]>;stats:()=>Promise<StudyStats>;
  notify:(mode:TimerMode,sound:boolean)=>void; schedule:(tick:()=>void,period:number)=>()=>void;
}
const defaultRuntime:StudyRuntime={
  now:()=>Date.now(),get storage(){try{return typeof window==='undefined'?null:localStorage;}catch{return null;}},
  save:input=>window.spalestudio.studySessionSave(input),sessions:()=>window.spalestudio.studySessionsGet(50),stats:()=>window.spalestudio.studyStatsGet(),
  notify:(mode,sound)=>{
    void import('./notification-store').then(({nativeNotifyUnlessMuted})=>nativeNotifyUnlessMuted(mode==='focus'?'Focus session complete!':'Break is over!',mode==='focus'?'Time for a break.':'Ready to focus?')).catch(()=>{});
    if(sound)try{const context=new AudioContext(),osc=context.createOscillator(),gain=context.createGain();osc.connect(gain);gain.connect(context.destination);osc.frequency.value=mode==='focus'?523.25:440;osc.type='sine';gain.gain.value=0.3;osc.onended=()=>{void context.close();};osc.start();gain.gain.exponentialRampToValueAtTime(0.001,context.currentTime+0.8);osc.stop(context.currentTime+0.8);}catch{}
  },
  schedule:(tick,period)=>{const timer=setInterval(tick,period);return ()=>clearInterval(timer);},
};

export function createStudyStore(overrides:Partial<StudyRuntime>={}) {
  const runtime={...defaultRuntime,...overrides};
  let initial=DEFAULT_STUDY_CONFIG;
  try{initial=parseStudyConfig(JSON.parse(runtime.storage?.getItem(STUDY_CONFIG_KEY)??'null'));}catch{}
  const store=create<StudyStore>((set,get)=>({
    config:initial,armedAt:null,mode:'idle',state:'idle',preset:presetFor(initial),customFocusMinutes:initial.focus,customBreakMinutes:initial.shortBreak,useCustom:initial.presetId==='custom',totalMs:0,elapsedMs:0,startedAt:null,pausedAt:null,completedSessions:0,linkedNoteId:null,linkedCategory:initial.label.trim(),isStopwatch:false,stopwatchLaps:[],stopwatchMs:0,stopwatchRunning:false,stopwatchStartedAt:null,sessions:[],stats:{todaySessions:0,todayMinutes:0,weekSessions:0,weekMinutes:0,totalSessions:0,totalMinutes:0},soundEnabled:initial.sound,
    configure:patch=>{const config=parseStudyConfig({...get().config,...patch});set({config,preset:presetFor(config),customFocusMinutes:config.focus,customBreakMinutes:config.shortBreak,useCustom:config.presetId==='custom',soundEnabled:config.sound,linkedCategory:config.label.trim()});try{runtime.storage?.setItem(STUDY_CONFIG_KEY,JSON.stringify(config));}catch{}},
    setPreset:p=>get().configure({presetId:p.id,presetName:p.name,focus:p.focusMinutes,shortBreak:p.shortBreakMinutes,longBreak:p.longBreakMinutes,interval:p.sessionsBeforeLong}),
    setCustomDurations:(focus,shortBreak)=>get().configure({presetId:'custom',focus,shortBreak,longBreak:shortBreak*3}),
    toggleCustom:()=>{if(get().useCustom)get().setPreset(TIMER_PRESETS[0]);else get().configure({presetId:'custom'});},
    startFocus:()=>set({mode:'focus',state:'running',totalMs:get().config.focus*60000,elapsedMs:0,startedAt:runtime.now(),pausedAt:null,armedAt:null,isStopwatch:false,stopwatchRunning:false,stopwatchStartedAt:null}),
    startBreak:long=>{const s=get(),isLong=long??(s.completedSessions>0&&s.completedSessions%s.config.interval===0);set({mode:isLong?'long-break':'short-break',state:'running',totalMs:(isLong?s.config.longBreak:s.config.shortBreak)*60000,elapsedMs:0,startedAt:runtime.now(),pausedAt:null,armedAt:null,isStopwatch:false,stopwatchRunning:false,stopwatchStartedAt:null});},
    pause:()=>{const s=get();if(s.state!=='running'||s.startedAt===null)return;const now=runtime.now();set({state:'paused',pausedAt:now,elapsedMs:Math.min(s.totalMs,Math.max(0,now-s.startedAt))});},
    resume:()=>{const s=get();if(s.state!=='paused')return;set({state:'running',startedAt:runtime.now()-s.elapsedMs,pausedAt:null,armedAt:null});},
    reset:()=>set({mode:'idle',state:'idle',totalMs:0,elapsedMs:0,startedAt:null,pausedAt:null,armedAt:null}),
    skip:()=>{if(get().mode==='focus')get().completeSession(false);else if(get().mode!=='idle')get().startFocus();},
    tick:()=>{const s=get();if(s.state!=='running'||s.startedAt===null)return;const elapsedMs=Math.min(s.totalMs,Math.max(0,runtime.now()-s.startedAt));set({elapsedMs});if(elapsedMs>=s.totalMs)get().completeSession(true);},
    completeSession:(automatic=true)=>{
      const s=get();if(s.mode==='idle'||s.state==='idle'||s.armedAt!==null)return;
      const actualMs=s.state==='running'&&s.startedAt!==null?Math.min(s.totalMs,Math.max(0,runtime.now()-s.startedAt)):s.elapsedMs;
      set({state:'idle'});
      try{runtime.notify(s.mode,s.soundEnabled);}catch{}
      try{void runtime.save({type:s.mode,durationMs:s.totalMs,actualMs,noteId:s.linkedNoteId,category:s.linkedCategory}).then(()=>get().loadAll()).catch(()=>{});}catch{}
      if(s.mode==='focus'){set({completedSessions:s.completedSessions+1});get().startBreak();}else get().startFocus();
      if(automatic&&!s.config.autoStart)set({state:'paused',elapsedMs:0,pausedAt:runtime.now(),armedAt:runtime.now()});
    },
    startStopwatch:()=>set({isStopwatch:true,stopwatchRunning:true,stopwatchStartedAt:runtime.now()-get().stopwatchMs,mode:'idle',state:'idle',startedAt:null,pausedAt:null,armedAt:null}),
    pauseStopwatch:()=>{const s=get();if(s.stopwatchRunning&&s.stopwatchStartedAt!==null)set({stopwatchMs:Math.max(0,runtime.now()-s.stopwatchStartedAt),stopwatchRunning:false,stopwatchStartedAt:null});},
    resetStopwatch:()=>set({stopwatchMs:0,stopwatchRunning:false,stopwatchStartedAt:null,stopwatchLaps:[]}),
    lapStopwatch:()=>{const s=get();if(!s.stopwatchRunning||s.stopwatchStartedAt===null)return;if(s.stopwatchLaps.length>=1000)throw Error('At most 1000 stopwatch laps can be retained; reset the stopwatch first.');set({stopwatchLaps:[...s.stopwatchLaps,Math.max(0,runtime.now()-s.stopwatchStartedAt)]});},
    tickStopwatch:()=>{const s=get();if(s.stopwatchRunning&&s.stopwatchStartedAt!==null)set({stopwatchMs:Math.max(0,runtime.now()-s.stopwatchStartedAt)});},
    setLinkedNote:id=>set({linkedNoteId:id}),setLinkedCategory:label=>get().configure({label}),toggleSound:()=>get().configure({sound:!get().soundEnabled}),
    loadSessions:async()=>{try{set({sessions:await runtime.sessions()});}catch{}},loadStats:async()=>{try{set({stats:await runtime.stats()});}catch{}},loadAll:async()=>{await Promise.all([get().loadSessions(),get().loadStats()]);},
    getRemainingMs:()=>Math.max(0,get().totalMs-get().elapsedMs),getProgress:()=>get().totalMs===0?0:Math.min(1,get().elapsedMs/get().totalMs),
    getNextMode:()=>get().mode==='focus'?((get().completedSessions+1)%get().config.interval===0?'long-break':'short-break'):'focus',
  }));
  let cancel:(()=>void)|null=null,period=0;
  store.subscribe(state=>{const next=state.stopwatchRunning?100:state.state==='running'?250:0;if(next===period)return;cancel?.();period=next;cancel=next?runtime.schedule(()=>{const s=store.getState();s.tick();s.tickStopwatch();},next):null;});
  return store;
}
const detached=typeof window!=='undefined'&&!!window.spalestudio?.isFloatingWindow?.();
export const useStudyStore=createStudyStore(detached?{storage:null,schedule:()=>()=>{},save:async()=>{throw Error('Study persistence belongs to the main window');},notify:()=>{}}:{});
