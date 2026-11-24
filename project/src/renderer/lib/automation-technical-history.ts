import type {LocalTechnicalSnapshot} from './local-technical-history';
export type TechnicalHistoryPort={read:()=>LocalTechnicalSnapshot;clear:()=>void};
const encode=(value:unknown)=>JSON.stringify(value);
const revision=async(text:string)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text)))).map(b=>b.toString(16).padStart(2,'0')).join('');
async function capture(port:TechnicalHistoryPort){const snapshot=port.read(),text=encode(snapshot);if(new TextEncoder().encode(text).length>4*1024*1024||snapshot.events.length>10000)throw Error('Technical history exceeds its supported export limit.');return {snapshot,text,revision:await revision(text)};}
export async function technicalHistoryPage(port:TechnicalHistoryPort,offset:number,limit:number){
  if(!Number.isInteger(offset)||offset<0||offset>10000||!Number.isInteger(limit)||limit<1||limit>200)throw Error('Choose a technical-history page of 1–200 events.');
  const view=await capture(port),{events,latestGeometry,...metadata}=view.snapshot;
  return {scope:'app-wide-local-technical-metadata',...metadata,revision:view.revision,events:events.slice(offset,offset+limit),retainedEvents:events.length,nextOffset:offset+limit<events.length?offset+limit:null,latestGeometry:latestGeometry.slice(0,256)};
}
async function reviewed(port:TechnicalHistoryPort,expected:string,active:()=>Promise<void>){
  const captured=await capture(port);if(captured.revision!==expected)throw Error('Technical history changed; read reports_technical_history again.');
  await active();if(encode(port.read())!==captured.text)throw Error('Technical history changed during review; read it again.');return captured;
}
export async function clearTechnicalHistory(port:TechnicalHistoryPort,expected:string,active:()=>Promise<void>){
  const captured=await reviewed(port,expected,active);
  if(encode(port.read())!==captured.text)throw Error('Technical history changed before clearing; read it again.');
  port.clear();const after=port.read();
  if(after.events.length||after.total)throw Error('Technical history clear was not confirmed.');
  return {clearedInMemory:true,persistenceConfirmed:after.storageAvailable,recordingEnabled:after.enabled,uploaded:false};
}
export async function exportTechnicalHistory(port:TechnicalHistoryPort,expected:string,path:string,active:()=>Promise<void>,write:(path:string,content:string)=>Promise<unknown>){
  const captured=await reviewed(port,expected,active);return write(path,JSON.stringify(captured.snapshot,null,2));
}
