import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { closeWorkspaceBatch } from '../src/renderer/lib/close-workspaces';
import { flushSessionSnapshot, FLUSH_SESSION_EVENT } from '../src/renderer/lib/flush-session';

async function main() {
  let checks=0;
  const check=(name:string,fn:()=>unknown)=>{fn();checks++;console.log('PASS '+name);};
  const opened=new Set(['space','swarm','memory']);const stopped:string[]=[];let saves=0,current=true;
  const port={isCurrent:()=>current,isOpen:(id:string)=>opened.has(id),close:async(id:string)=>{stopped.push(id);opened.delete(id);if(id==='space')opened.add('created-later');},persist:async()=>{saves++;return true;}};
  const result=await closeWorkspaceBatch([...opened],port);
  check('confirmed snapshot closes every captured row once',()=>assert.deepEqual(stopped,['space','swarm','memory']));
  check('a workspace created during close remains open',()=>assert.deepEqual([...opened],['created-later']));
  check('closed set is persisted only after all closes acknowledge',()=>assert.equal(result==='closed'&&saves===1,true));
  opened.clear();opened.add('cancel');opened.add('keep');saves=0;stopped.length=0;
  const cancelled=await closeWorkspaceBatch([...opened],{...port,close:async id=>{stopped.push(id);}});
  check('cancelled or failed row stops the batch without persisting a false empty state',()=>assert.equal(cancelled==='cancelled'&&saves===0&&stopped.join()==='cancel',true));
  const changed=await closeWorkspaceBatch([...opened],{...port,close:async id=>{opened.delete(id);current=false;}});
  check('switching project stops the batch and leaves the next row untouched',()=>assert.equal(changed==='cancelled'&&opened.has('keep')&&saves===0,true));
  current=true;opened.clear();const failed=await closeWorkspaceBatch([],{...port,persist:async()=>false});
  check('snapshot write failure is distinct from successful close',()=>assert.equal(failed,'save-failed'));

  const target=new EventTarget();let timeout:(()=>void)|undefined;
  Object.assign(globalThis,{window:{dispatchEvent:target.dispatchEvent.bind(target),setTimeout:(fn:()=>void)=>{timeout=fn;return 1;},clearTimeout:()=>{}}});
  const ack=(e:Event)=>(e as CustomEvent).detail.complete(true);
  target.addEventListener(FLUSH_SESSION_EVENT,ack);
  check('explicit flush waits for app writer acknowledgement',()=>{});
  assert.equal(await flushSessionSnapshot(),true);target.removeEventListener(FLUSH_SESSION_EVENT,ack);
  const pending=flushSessionSnapshot();timeout!();assert.equal(await pending,false);
  check('missing writer cannot report persistence success',()=>{});
  const app=readFileSync('src/renderer/App.tsx','utf8'),sidebar=readFileSync('src/renderer/components/layout/Sidebar.tsx','utf8');
  check('empty saved open set resets dock before applying old layouts',()=>assert.match(app,/if \(savedRows && savedRows.entries.length === 0\)[\s\S]{0,220}resetModel\(\)[\s\S]{0,200}return;/));
  check('saved unopened workspaces stay in chooser rather than count',()=>assert.match(sidebar,/sidebarRows\(entries, workspaceList\)\.filter\(\(r\) => r.entryKey !== null\)/));
  check('bulk uses hard Swarm stop and normal owned-process cleanup',()=>{assert.match(sidebar,/stopAll\(swarmWs,[\s\S]{0,100}mode: 'hard'/);assert.match(sidebar,/closeRow\(row, true, \(\) => sameProject\(\) && sameOwner\(key\)\)/);assert.match(sidebar,/persist: flushSessionSnapshot/);});
  console.log(`${checks} workspace close checks passed.`);
}
main().catch(error=>{console.error(error);process.exitCode=1;});