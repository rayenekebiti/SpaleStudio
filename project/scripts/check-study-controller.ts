import assert from 'node:assert/strict';
import { createStudyStore, DEFAULT_STUDY_CONFIG, parseStudyConfig, STUDY_CONFIG_KEY, TIMER_PRESETS } from '../src/renderer/stores/study-store';
import type { StudySessionInput } from '../src/shared/types';

async function main() {
  let now=0,next=1;
  const scheduled=new Map<number,()=>void>(),saved:StudySessionInput[]=[],notifications:string[]=[],persisted=new Map<string,string>();
  persisted.set(STUDY_CONFIG_KEY,JSON.stringify({...DEFAULT_STUDY_CONFIG,focus:1,shortBreak:1,longBreak:2,interval:2,autoStart:false,sound:false,label:'Physics',goal:3,presetId:'custom'}));
  const store=createStudyStore({now:()=>now,storage:{getItem:key=>persisted.get(key)??null,setItem:(key,value)=>{persisted.set(key,value);}},save:async input=>{saved.push(input);},sessions:async()=>[],stats:async()=>({todaySessions:0,todayMinutes:0,weekSessions:0,weekMinutes:0,totalSessions:0,totalMinutes:0}),notify:(mode,sound)=>notifications.push(`${mode}:${sound}`),schedule:(tick)=>{const id=next++;scheduled.set(id,tick);return ()=>{scheduled.delete(id);};}});
  const s=()=>store.getState(),advance=(ms:number)=>{now+=ms;for(const tick of [...scheduled.values()])tick();};
  assert.equal(s().config.label,'Physics');assert.equal(s().soundEnabled,false);assert.equal(s().preset.focusMinutes,1);assert.equal(scheduled.size,0);
  s().pause();assert.equal(s().state,'idle');s().resume();assert.equal(s().state,'idle');
  s().startFocus();assert.equal(scheduled.size,1);assert.equal(s().startedAt,0);
  advance(15000);assert.equal(s().getRemainingMs(),45000);
  s().pause();assert.equal(scheduled.size,0);advance(10000);assert.equal(s().elapsedMs,15000);
  s().resume();assert.equal(scheduled.size,1);advance(45000);
  assert.equal(saved.length,1);assert.equal(saved[0].actualMs,60000);assert.equal(saved[0].category,'Physics');assert.equal(s().mode,'short-break');assert.equal(s().state,'paused');assert.equal(s().elapsedMs,0);assert.equal(s().armedAt,70000);assert.equal(scheduled.size,0);
  s().tick();s().completeSession();assert.equal(saved.length,1,'an armed segment cannot be completed twice');advance(500000);assert.equal(saved.length,1,'closed panel does not start an armed break');
  s().resume();assert.equal(s().armedAt,null);advance(60000);assert.equal(saved.length,2);assert.equal(saved[1].type,'short-break');assert.equal(s().mode,'focus');assert.equal(s().state,'paused');
  s().configure({autoStart:true,label:'Algebra'});s().resume();advance(60000);assert.equal(s().mode,'long-break');assert.equal(s().state,'running');assert.equal(s().completedSessions,2);assert.equal(saved[2].category,'Algebra');assert.equal(s().totalMs,120000);
  s().setPreset(TIMER_PRESETS[1]);assert.equal(s().config.focus,50);assert.equal(s().preset.id,'deep-work');assert.equal(s().totalMs,120000,'configuration does not rewrite the active segment');
  s().setLinkedCategory('Review');s().toggleSound();assert.equal(s().config.label,'Review');assert.equal(s().config.sound,true);assert.equal(JSON.parse(persisted.get(STUDY_CONFIG_KEY)!).label,'Review');
  s().reset();assert.equal(scheduled.size,0);assert.equal(s().armedAt,null);
  s().startStopwatch();advance(1234);assert.equal(s().stopwatchMs,1234);s().lapStopwatch();assert.deepEqual(s().stopwatchLaps,[1234]);s().pauseStopwatch();advance(2000);assert.equal(s().stopwatchMs,1234);assert.equal(scheduled.size,0);
  s().startStopwatch();advance(1000);assert.equal(s().stopwatchMs,2234);s().startFocus();assert.equal(s().stopwatchRunning,false);assert.equal(scheduled.size,1,'timer replaces the stopwatch ticker');
  s().configure({autoStart:false});advance(1000);s().skip();assert.equal(s().mode,'short-break');assert.equal(s().state,'running','explicit Skip immediately starts the chosen next segment');assert.equal(saved.at(-1)?.actualMs,1000);
  s().reset();s().resetStopwatch();assert.equal(scheduled.size,0);assert.deepEqual(s().stopwatchLaps,[]);
  assert.deepEqual(notifications.slice(0,2),['focus:false','short-break:false']);
  const invalid=parseStudyConfig({focus:10000,shortBreak:-4,longBreak:'oops',interval:0,goal:200,autoStart:'false',sound:null,label:'x'.repeat(100),presetId:'invented',presetName:'Injected'});
  assert.equal(invalid.focus,240);assert.equal(invalid.shortBreak,1);assert.equal(invalid.longBreak,15);assert.equal(invalid.interval,1);assert.equal(invalid.goal,24);assert.equal(invalid.autoStart,true);assert.equal(invalid.sound,true);assert.equal(invalid.label.length,60);assert.equal(invalid.presetName,'Custom');
  await Promise.resolve();
  console.log('PASS Study controller without a mounted panel: persistence migration, shared presets/category/sound, pause/resume, single ticking, exact rollover/auto-start, no duplicate saves, long-break cycles, stopwatch and bounded configuration.');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
