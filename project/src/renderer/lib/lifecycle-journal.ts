import { recordLocalLifecycle } from './local-technical-history';
import { sanitizeLifecycleTimeline, type LifecycleEvent, type LifecycleTimeline } from '../../shared/lifecycle-journal';
export const LIFECYCLE_CAPACITY=256;
export function createLifecycleJournal(now:()=>number=()=>globalThis.performance?.now()??Date.now(), sink?:(event:LifecycleEvent)=>void) {
 let targetSink=sink;
 const start=now();let total=0,nextRef=0;const events:LifecycleEvent[]=[],aliases=new Map<string,number>();
 const elapsed=()=>Math.min(1e12,Math.max(0,Math.floor(now()-start)));
 return {
  setSink(next:typeof sink):void {targetSink=next;},
  alias(key:string):number {const prior=aliases.get(key);if(prior!==undefined)return prior;if(aliases.size>=4096)aliases.delete(aliases.keys().next().value!);const id=++nextRef;aliases.set(key,id);return id;},
  record(input:Omit<LifecycleEvent,'seq'|'atMs'>):void {const entry={...input,seq:++total,atMs:elapsed()};const safe=sanitizeLifecycleTimeline({schema:1,elapsedMs:entry.atMs,total,events:[entry]});if(safe?.events[0]){events.push(safe.events[0]);targetSink?.(safe.events[0]);if(events.length>LIFECYCLE_CAPACITY)events.shift();}},
  read(limit=LIFECYCLE_CAPACITY):LifecycleTimeline {return sanitizeLifecycleTimeline({schema:1,elapsedMs:elapsed(),total,events},limit)!;},
 };
}
type Journal=ReturnType<typeof createLifecycleJournal>;
const runtime=(import.meta.hot?.data.lifecycle as {journal:Journal}|undefined)??{journal:createLifecycleJournal(undefined,recordLocalLifecycle)};
if(typeof (runtime.journal as Partial<Journal>).setSink!=='function')runtime.journal=createLifecycleJournal();
runtime.journal.setSink(recordLocalLifecycle);
if(import.meta.hot)import.meta.hot.data.lifecycle=runtime;
export function mountedLifecycleJournal():Journal{return runtime.journal;}
