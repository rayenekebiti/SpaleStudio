import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { GuiInputRequests, sendAgentGuiInput, editStudioTerminalDraft, sendStudioTerminalInput, type StudioTerminalDraft, type AgentGuiInputPorts } from '../src/renderer/lib/agent-session-input';
import type { TerminalSession } from '../src/shared/types';
if (!globalThis.crypto) Object.defineProperty(globalThis, 'crypto', { value: webcrypto });
const storage = new Map<string,string>();
Object.defineProperty(globalThis, 'sessionStorage', { value: {
  getItem: (key:string) => storage.get(key) ?? null,
  setItem: (key:string,value:string) => {storage.set(key,value);},
  removeItem: (key:string) => {storage.delete(key);},
}, configurable:true });
const base:TerminalSession = {id:'gui-test',archiveId:'archive-a',pid:10,type:'agent',name:'Test',cwd:'test',shell:'shell',createdAt:1,isActive:true,cliId:'future-provider'};
function setup() {
  let current={...base}; let native={...base}; let prompt=false; let children:boolean|null=true;
  const writes:Array<[string,string,string,string,number,string?,string?]>=[];
  const ports:AgentGuiInputPorts={current:()=>current,archiveId:()=>current.archiveId,provider:()=>current.cliId,
    parserReady:()=>true,parsed:async()=>{},parsedSequence:()=>7,screen:()=>prompt?'permission':'ready',awaitingPrompt:screen=>screen==='permission',
    list:async()=>[native],hasChildren:async()=>children,write:async(...args)=>{writes.push(args);return {ok:true};}};
  return {ports,writes,setCurrent:(value:TerminalSession)=>{current=value;},setNative:(value:TerminalSession)=>{native=value;},
    prompt:()=>{prompt=true;},children:(value:boolean|null)=>{children=value;}};
}
async function main() {
  let s=setup();
  await sendAgentGuiInput(base.id,'a message',s.ports,new GuiInputRequests());
  assert.equal(s.writes.length,1); assert.deepEqual(s.writes[0].slice(0,3),[base.id,base.archiveId,'a message']);
  assert.match(s.writes[0][3],/^[a-f0-9-]{36}$/,'unknown providers use the same guarded path');

  s=setup(); s.setCurrent({...base,pid:0});
  await sendAgentGuiInput(base.id,'held descriptor acquired a native PID',s.ports,new GuiInputRequests());
  assert.equal(s.writes.length,1,'archive identity safely binds a deferred launch whose store PID was zero');

  for (const child of [false,null]) {
    s=setup();s.setNative({...base,type:'terminal'});s.children(child);
    await assert.rejects(sendAgentGuiInput(base.id,'never run this as a shell command',s.ports,new GuiInputRequests()),/no longer running/);
    assert.equal(s.writes.length,0);
  }
  s=setup();s.setNative({...base,type:'terminal'});
  await sendAgentGuiInput(base.id,'live wrapper',s.ports,new GuiInputRequests()); assert.equal(s.writes.length,1);

  s=setup();s.ports.list=async()=>{s.setCurrent({...base,pid:99});return [{...base}];};
  await assert.rejects(sendAgentGuiInput(base.id,'stale',s.ports,new GuiInputRequests()),/ended or changed/);assert.equal(s.writes.length,0);
  s=setup();s.ports.parsed=async()=>{s.prompt();};
  await assert.rejects(sendAgentGuiInput(base.id,'do not answer a newly painted menu',s.ports,new GuiInputRequests()),/choice or permission/);assert.equal(s.writes.length,0);
  s=setup();s.ports.parsed=async()=>{s.setCurrent({...base,archiveId:'different'});};
  await assert.rejects(sendAgentGuiInput(base.id,'stale archive',s.ports,new GuiInputRequests()),/changing/);assert.equal(s.writes.length,0);
  s=setup();s.ports.parsed=async()=>{s.setCurrent({...base,runtimeProcessId:'replacement-cli'});};
  await assert.rejects(sendAgentGuiInput(base.id,'stale process',s.ports,new GuiInputRequests()),/changing/);assert.equal(s.writes.length,0);
  s=setup();let reviewed:any;let released:any;
  s.ports.admit=async intent=>{reviewed=intent;return 'exact-lease';};
  s.ports.release=async intent=>{released=intent;};
  await sendAgentGuiInput(base.id,'exact reviewed message',s.ports,new GuiInputRequests());
  assert.equal(reviewed.text,s.writes[0][2]);assert.equal(reviewed.requestId,s.writes[0][3]);
  assert.equal(reviewed.kind,'gui');assert.equal(s.writes[0][6],'exact-lease');
  assert.equal(released,reviewed);assert.equal(Object.isFrozen(reviewed),true);
  s=setup();released=undefined;s.ports.admit=async()=>{s.prompt();return 'held-lease';};
  s.ports.release=async intent=>{released=intent;};
  await assert.rejects(sendAgentGuiInput(base.id,'permission changed',s.ports,new GuiInputRequests()),/choice or permission/);
  assert.equal(s.writes.length,0);assert.equal(released.text,'permission changed');
  s=setup();s.ports.parserReady=()=>false;
  await assert.rejects(sendAgentGuiInput(base.id,'replay is in progress',s.ports,new GuiInputRequests()),/not ready/);assert.equal(s.writes.length,0);
  s=setup();s.setNative({...base,isActive:false});
  await assert.rejects(sendAgentGuiInput(base.id,'closed CLI',s.ports,new GuiInputRequests()),/ended or changed/);assert.equal(s.writes.length,0);

  s=setup();let fail=true;const ledger=new GuiInputRequests();
  s.ports.write=async(...args)=>{s.writes.push(args);if(fail)throw new Error('uncertain acknowledgement');return {ok:true};};
  await assert.rejects(sendAgentGuiInput(base.id,'retry this exact attempt',s.ports,ledger),/uncertain/);
  assert.equal(s.writes.length,1,'a failed acknowledgement is never automatically retried');fail=false;
  await sendAgentGuiInput(base.id,'retry this exact attempt',s.ports,new GuiInputRequests());
  assert.equal(s.writes[0][3],s.writes[1][3],'same uncertain request survives renderer/session-storage rehydration');
  await sendAgentGuiInput(base.id,'retry this exact attempt',s.ports,ledger);
  assert.notEqual(s.writes[1][3],s.writes[2][3],'acknowledged explicit repetition is a new user request');

  for (const value of [undefined, 0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    s=setup(); s.ports.parsedSequence=()=>value;
    await assert.rejects(sendAgentGuiInput(base.id,'unwitnessed output',s.ports,new GuiInputRequests()),/not been confirmed/);
    assert.equal(s.writes.length,0);
  }
  s=setup(); s.ports.write=async(...args)=>{s.writes.push(args);throw new Error('Output changed before native input admission');};
  await assert.rejects(sendAgentGuiInput(base.id,'stale parser witness',s.ports,new GuiInputRequests()),/Output changed/);
  assert.equal(s.writes[0][4],7,'Native receives the exact parser-applied output sequence');

  s=setup();s.ports.write=async()=>({ok:false});
  await assert.rejects(sendAgentGuiInput(base.id,'bad RPC acknowledgement',s.ports,new GuiInputRequests()),/could not be confirmed/);

  const cleanup=new GuiInputRequests();await cleanup.request(base.id,'close-me','draft');cleanup.forget(base.id);
  assert.equal(storage.has('spale.gui-send.close-me'),false,'session close releases pending retry metadata');
  s=setup();let entered!:()=>void;const enteredPromise=new Promise<void>(resolve=>{entered=resolve;});
  let done!:()=>void;const pending=new Promise<void>(resolve=>{done=resolve;});
  s.ports.write=async(...args)=>{s.writes.push(args);entered();await pending;return {ok:true};};
  const first=sendAgentGuiInput(base.id,'first',s.ports,new GuiInputRequests());await enteredPromise;
  await assert.rejects(sendAgentGuiInput(base.id,'second',s.ports,new GuiInputRequests()),/still awaiting confirmation/);
  done();await first;assert.equal(s.writes.length,1);
  const draft = (): StudioTerminalDraft => ({text:'',cursor:0,status:'',sending:false});
  let d=draft();
  assert.equal(editStudioTerminalDraft(d,'hello \u{1f9e5}'),'handled');
  editStudioTerminalDraft(d,'\x7f');assert.equal(d.text,'hello ','Unicode backspace removes a code point');
  editStudioTerminalDraft(d,'\x01');editStudioTerminalDraft(d,'Good ');assert.equal(d.text,'Good hello ');
  editStudioTerminalDraft(d,'\x1b[200~pasted\r\ntext\x1b[201~');assert.equal(d.text,'Good pasted\ntexthello ');
  assert.equal(editStudioTerminalDraft(d,'\x1b[1;1R'),'raw','terminal protocol replies are never edited or attributed');
  d=draft();
  for (const key of ['\x7f','\b','\x1b[3~','\x15','\x0b','\x1b[D','\x1b[C','\x1b[H','\x1b[F'])
    assert.equal(editStudioTerminalDraft(d,key),'raw','an empty draft hands back '+JSON.stringify(key));
  assert.equal(editStudioTerminalDraft(d,'ab'),'handled');
  assert.equal(editStudioTerminalDraft(d,'\x7f'),'handled','with text drafted the erase is the draft own');
  assert.equal(d.text,'a');
  s=setup();d={...draft(),text:'hello from the keyboard',cursor:23};
  await sendStudioTerminalInput(base.id,'Builder 5',d,s.ports,new GuiInputRequests());
  assert.equal(s.writes[0][2],'[Operator -> Builder 5]: hello from the keyboard');
  assert.equal(d.text,'');assert.equal(d.status,'Sent as Operator.');
  assert.equal(s.writes[0][5],'[Operator -> Builder 5]: ','only the identified Operator composer supplies the prefix');
  for (const body of ['C:/shots/one.png', 'C:/shots/one.png "C:/my shots/two three.jpg"\nPlease inspect both']) {
    s=setup();d={...draft(),text:body,cursor:body.length};
    await sendStudioTerminalInput(base.id,'Coordinator 1',d,s.ports,new GuiInputRequests());
    assert.equal(s.writes.length,1,'images remain one identified send');
    assert.equal(s.writes[0][2],'[Operator -> Coordinator 1]: '+body,'all paths and user text remain exact');
    assert.equal(s.writes[0][5],'[Operator -> Coordinator 1]: ');
  }
  s=setup();await sendAgentGuiInput(base.id,'[Operator -> Pretend]: C:/shots/one.png',s.ports,new GuiInputRequests());
  assert.equal(s.writes[0][5],undefined,'generic input cannot gain composer metadata by matching a text pattern');
  s=setup();d={...draft(),text:'/help',cursor:5};
  await sendStudioTerminalInput(base.id,'Coordinator 1',d,s.ports,new GuiInputRequests());
  assert.equal(s.writes[0][2],'/help');assert.equal(s.writes[0][5],undefined,'slash commands keep their original framing');

  s=setup();d={...draft(),text:'keep busy input',cursor:15};let busy=true;
  s.ports.heldReason=()=>busy?'This agent is busy and can answer after its current step.':undefined;
  await sendStudioTerminalInput(base.id,'Builder 5',d,s.ports,new GuiInputRequests());
  assert.equal(s.writes.length,0);assert.equal(d.text,'keep busy input');assert.match(d.status,/Held:.*busy/);
  busy=false;await sendStudioTerminalInput(base.id,'Builder 5',d,s.ports,new GuiInputRequests());assert.equal(s.writes.length,1);
  s=setup();d={...draft(),text:'race with busy',cursor:14};busy=false;s.ports.heldReason=()=>busy?'busy':undefined;
  s.ports.parsed=async()=>{busy=true;};await sendStudioTerminalInput(base.id,'Builder 5',d,s.ports,new GuiInputRequests());assert.equal(s.writes.length,0);
  s=setup();d={...draft(),text:'exact retry',cursor:11};const accepted=new Set<string>();let deliveries=0,lost=true;
  s.ports.write=async(...args)=>{s.writes.push(args);if(!accepted.has(args[3])){accepted.add(args[3]);deliveries++;}if(lost){lost=false;throw Error('lost acknowledgement');}return {ok:true};};
  await sendStudioTerminalInput(base.id,'Builder 5',d,s.ports,new GuiInputRequests());assert.equal(d.text,'exact retry');
  await sendStudioTerminalInput(base.id,'Builder 5',d,s.ports,new GuiInputRequests());assert.equal(deliveries,1);assert.equal(s.writes[0][3],s.writes[1][3]);assert.equal(s.writes[0][5],s.writes[1][5]);assert.equal(d.text,'');
  s=setup();d={...draft(),archiveId:'old-archive',text:'old session text',cursor:16};
  await sendStudioTerminalInput(base.id,'Builder 5',d,s.ports,new GuiInputRequests());assert.equal(s.writes.length,0);assert.equal(d.text,'old session text');
  s=setup();d={...draft(),text:'/status',cursor:7};await sendStudioTerminalInput(base.id,'Builder 5',d,s.ports,new GuiInputRequests());assert.equal(s.writes[0][2],'/status','CLI commands remain commands');
  {
    const { tryTerminalExecution } = await import('../src/renderer/lib/resource-client');
    const bridge = (fn: () => Promise<unknown>) => {
      (globalThis as { window?: unknown }).window = { spalestudio: { terminalAcquireExecution: fn } };
    };
    bridge(async () => { throw new Error('terminalAcquireExecution is not available in this build.'); });
    assert.deepEqual(await tryTerminalExecution('s1'), { ok: true }, 'an older shell admits the send instead of holding it forever');
    bridge(async () => ({ ok: false, queued: true, reason: 'Queued until a running worker finishes.' }));
    assert.equal((await tryTerminalExecution('s1')).ok, false, 'a real queue answer is still a queue answer');
    bridge(async () => { throw new Error('The resident session no longer exists.'); });
    await assert.rejects(tryTerminalExecution('s1'), /no longer exists/, 'any other failure is still a failure');
    delete (globalThis as { window?: unknown }).window;
  }

  {
    const { draftDisplay } = await import('../src/renderer/lib/agent-session-input');
    const png = 'C:/Users/alex/AppData/Local/Temp/spalestudio-paste-42.png';
    const two = `look ${png} and D:\\shots\\second.JPEG now`;
    const shown = draftDisplay(two, two.length);
    assert.equal(shown.text, 'look [Image #1] and [Image #2] now', 'each pasted image is drawn as its label');
    assert.equal(shown.cursor, shown.text.length, 'the caret stays at the end');
    assert.equal(draftDisplay(png, 0).cursor, 0, 'a caret before the path stays before its label');
    assert.equal(draftDisplay(png, 12).cursor, '[Image #1]'.length, 'a caret inside the path lands after the label');
    const quoted = draftDisplay('"C:\\My Shots\\a b.png" ok', 24);
    assert.equal(quoted.text, '[Image #1] ok', 'a quoted path with spaces is one image');
    const plain = 'nothing to see here';
    assert.deepEqual(draftDisplay(plain, 4), { text: plain, cursor: 4 }, 'ordinary text is untouched');
    assert.equal(draftDisplay('read notes.md now', 17).text, 'read notes.md now', 'a file that is not an image is left alone');
  }

  console.log('PASS Studio terminal input: identified Operator request, raw-protocol/GUI separation, Unicode editing, multiline paste, busy hold and race, archive binding and exactly-once retry');
  console.log('PASS agent GUI input: same-session/native identity, unknown provider, zero initial PID, wrapper exit, fresh permission frame, replay guard, no automatic resend, durable retry identity and ACK serialization');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
