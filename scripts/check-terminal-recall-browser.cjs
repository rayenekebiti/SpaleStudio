const assert = require('node:assert/strict');
const path = require('node:path');

// The arrows in a Claude agent's terminal walk what was sent in that terminal, as Bash or PowerShell walk their
// history: Up the newest, Up again the one before, Down back, past the newest the person's own draft untouched.
// A message goes into the agent's input only when it is edited or sent, and is sent only by the person's Enter.
module.exports = async function runRecall({client,check,until,delay,results,mountLoadingSession,screenshot}) {
  const rule = '─'.repeat(60);
  const SENT = [
    {id:'u1',role:'user',text:'first message'},
    {id:'a1',role:'assistant',text:'Done.'},
    {id:'u2',role:'user',text:'second message'},
    {id:'u3',role:'user',text:'second message'},
    {id:'a2',role:'assistant',text:'Again done.'},
    {id:'u4',role:'user',text:'newest message\nwith a second line'},
  ];
  await mountLoadingSession('recall-claude',{name:'Ada',cliId:'claude',archiveId:'recall-archive',historyKey:'recall-terminal'},
    `localStorage.removeItem('spale.terminal-recall.v1:recall-terminal');f.reads=[];
     window.spalestudio.agentSessionHistory=async(op,input)=>({entry:{id:input.id,provider:'claude',nativeSessionId:'native-recall-1'}});
     window.spalestudio.providerHistoryRead=async request=>{f.reads.push(request);return request.cursor?{messages:f.later||[],more:false,nextCursor:'c2'}:{messages:${JSON.stringify(SENT)},more:false,nextCursor:'c1'};}`);
  const screen = async (draft) => {
    await client.evaluate(`__fixture.output(${JSON.stringify('\x1b[2J\x1b[H Claude Code\r\n\r\n' + rule + '\r\n❯ ' + draft + '\r\n' + rule + '\r\n  ? for shortcuts')}+'\\x1b[4;'+(3+${draft.length})+'H');__fixture.frames()`);
  };
  const press = async (key, code, vk, extra = {}) => {
    await client.evaluate('__fixture.term().focus()');
    for (const type of ['keyDown','keyUp']) await client.call('Input.dispatchKeyEvent',{type,key,code,windowsVirtualKeyCode:vk,nativeVirtualKeyCode:vk,...extra,...(type==='keyUp'?{text:undefined}:{})});
    await client.evaluate('__fixture.frames()');
  };
  const up = () => press('ArrowUp','ArrowUp',38);
  const down = () => press('ArrowDown','ArrowDown',40);
  const shown = '(document.querySelector("[data-terminal-recall] .terminal-recall-text")?.textContent ?? null)';
  const sent = 'JSON.stringify(__fixture.writes.map(w=>w.data))';

  await screen('');
  await client.evaluate('__fixture.writes=[]');
  await up();
  await until(`${shown}==="newest message\\nwith a second line"`,'Up shows the newest message');
  await check('Up once brings back the newest message of this terminal, over its input line',`${shown}==="newest message\\nwith a second line"&&__fixture.writes.length===0`);
  await up();
  await until(`${shown}==="second message"`,'Up twice');
  await check('Up twice brings back the one before, and a message sent twice in a row is one step',`${shown}==="second message"`);
  await up(); await up();
  await until(`${shown}==="first message"`,'Up to the oldest');
  await check('Up stops at the oldest message',`${shown}==="first message"`);
  await down();
  await until(`${shown}==="second message"`,'Down');
  await check('Down walks back toward the newer messages',`${shown}==="second message"`);
  await down(); await down();
  await until(`${shown}===null`,'Down past the newest');
  await check('Down past the newest leaves the input as it was, and nothing reached the agent',`${shown}===null&&__fixture.writes.length===0`);
  await screenshot('recall-closed');

  await screen('my own draft');
  await client.evaluate('__fixture.writes=[]');
  await up();
  await until(`${shown}==="newest message\\nwith a second line"`,'Up over a draft');
  await screenshot('recall-open');
  await down();
  await until(`${shown}===null`,'Down back to the draft');
  await check('a draft is never touched while the arrows walk the history',`__fixture.writes.length===0`);

  await up(); await up();
  await until(`${shown}==="second message"`,'Up twice over a draft');
  await press('!','Digit1',49,{text:'!'});
  await until(`__fixture.writes.length>=3`,'typing takes the message');
  await check('typing puts the message in the input in place of the draft, then the key follows, and nothing is sent',
    `${sent}===JSON.stringify(['\\x0c','\\x1b[200~second message\\x1b[201~','!'])&&${shown}===null`);

  await screen('');
  await client.evaluate('__fixture.writes=[]');
  await up();
  await until(`${shown}!==null`,'Up for Enter');
  await press('Enter','Enter',13,{text:'\r'});
  await until(`__fixture.writes.some(w=>w.data==='\\r')`,'Enter sends');
  await check('Enter sends the message brought back, once, after it is in the input',
    `${sent}===JSON.stringify(['\\x0c','\\x1b[200~newest message\\nwith a second line\\x1b[201~','\\r'])`);

  await screen('');
  await client.evaluate('__fixture.writes=[]');
  await up();
  await until(`${shown}!==null`,'Up for Escape');
  await press('Escape','Escape',27);
  await until(`${shown}===null`,'Escape leaves');
  await check('Escape leaves the history without writing anything',`__fixture.writes.length===0`);
  await up();
  await until(`${shown}!==null`,'Up for Ctrl+C');
  await press('c','KeyC',67,{modifiers:2});
  await until(`${shown}===null`,'Ctrl+C leaves');
  await check('Ctrl+C leaves the history and never reaches the agent',`__fixture.writes.length===0`);

  await client.evaluate(`__fixture.later=[{id:'u5',role:'user',text:'sent after the first read'}]`);
  await up();
  await until(`${shown}==="sent after the first read"`,'a later message');
  await check('a message sent since the last read is read on from where reading stopped',`${shown}==="sent after the first read"&&!!__fixture.reads.at(-1).cursor&&__fixture.reads.filter(r=>!r.cursor).length===1`);
  await press('Escape','Escape',27);
  await check('the list is kept for this terminal, to outlive a resumed conversation',
    `JSON.parse(localStorage.getItem('spale.terminal-recall.v1:recall-terminal')).map(e=>e.id).join()==='u1,u2,u3,u4,u5'`);

  await client.evaluate(`__fixture.output('\\x1b[2J\\x1b[H Claude Code\\r\\n\\r\\n  ❯ 1. Yes\\r\\n    2. No\\r\\n\\r\\n  Esc to cancel'+'\\x1b[3;3H');__fixture.frames();__fixture.writes=[]`);
  await up();
  await delay(200);
  await check('in a list or a question, Up belongs to the CLI and goes to it',`${shown}===null&&__fixture.writes.some(w=>w.data==='\\x1b[A')`);

  await screen('/mod');
  await client.evaluate('__fixture.writes=[]');
  await up();
  await delay(200);
  await check('while a command is being completed, Up belongs to the completion list',`${shown}===null&&__fixture.writes.some(w=>w.data==='\\x1b[A')`);

  assert.deepEqual(results.errors,[],'No browser exceptions');
  assert.deepEqual(results.failures,[],'Recall assertions pass');
  results.pass=true;
};

if(require.main===module) {
  const {spawnSync}=require('node:child_process');
  const run=spawnSync(process.execPath,[path.join(__dirname,'check-terminal-panel-browser.cjs'),'--recall',...process.argv.slice(2)],{stdio:'inherit',windowsHide:true});
  process.exitCode=run.status??1;
}
