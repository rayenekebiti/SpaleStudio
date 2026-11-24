export const LIFECYCLE_SCHEMA = {"entities":["observer","project","workspace","window","terminal","surface"],"actions":["mounted","unmounted","added","removed","selected","state","closing","observed"],"kinds":["unknown","space","swarm","board","memory","terminal","agent","editor","browser","emulator","chat","dashboard","routines","plugins","addons"],"phases":["unknown","none","setup","pending","queued","starting","conversation","history","ready","failed","closing","closed","detached","active","inactive","parked","docked","floating","agent","shell","ended"]} as const;
export type LifecycleEntity = typeof LIFECYCLE_SCHEMA.entities[number];
export type LifecycleAction = typeof LIFECYCLE_SCHEMA.actions[number];
export type LifecycleKind = typeof LIFECYCLE_SCHEMA.kinds[number];
export type LifecyclePhase = typeof LIFECYCLE_SCHEMA.phases[number];
export interface LifecycleEvent { seq:number; atMs:number; entity:LifecycleEntity; action:LifecycleAction; ref:number; owner?:number; kind?:LifecycleKind; phase?:LifecyclePhase }
export interface LifecycleTimeline { schema:1; elapsedMs:number; total:number; omitted:number; events:LifecycleEvent[] }
const object=(v:unknown):Record<string,unknown>=>v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:{};
const integer=(v:unknown)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&v<=1e12?v:undefined;
export function sanitizeLifecycleTimeline(raw:unknown,limit=64):LifecycleTimeline|undefined {
 const v=object(raw),elapsedMs=integer(v.elapsedMs),total=integer(v.total);
 if(v.schema!==1||elapsedMs===undefined||total===undefined||!Array.isArray(v.events))return undefined;
 const events:LifecycleEvent[]=[];
 const cap=Number.isFinite(limit)?Math.min(256,Math.max(0,Math.floor(limit))):64;
 for(const item of cap?v.events.slice(-cap):[]){
  const e=object(item),seq=integer(e.seq),atMs=integer(e.atMs),ref=integer(e.ref);
  if(seq===undefined||seq<1||seq>total||atMs===undefined||atMs>elapsedMs||ref===undefined||!(LIFECYCLE_SCHEMA.entities as readonly unknown[]).includes(e.entity)||!(LIFECYCLE_SCHEMA.actions as readonly unknown[]).includes(e.action))continue;
  if(events.length&&seq<=events[events.length-1].seq)continue;
  const event:LifecycleEvent={seq,atMs,entity:e.entity as LifecycleEntity,action:e.action as LifecycleAction,ref};
  const owner=integer(e.owner);if(owner!==undefined)event.owner=owner;
  if((LIFECYCLE_SCHEMA.kinds as readonly unknown[]).includes(e.kind))event.kind=e.kind as LifecycleKind;
  if((LIFECYCLE_SCHEMA.phases as readonly unknown[]).includes(e.phase))event.phase=e.phase as LifecyclePhase;
  events.push(event);
 }
 return {schema:1,elapsedMs,total,omitted:Math.max(0,total-events.length),events};
}
