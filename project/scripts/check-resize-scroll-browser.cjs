const assert = require('node:assert/strict');
const path = require('node:path');

module.exports = async function runResizeScroll({client,check,until,delay,results,mountLoadingSession,screenshot}) {
  await mountLoadingSession('resize-scroll',{},'f.followOnShow=false;');
  await client.evaluate(String.raw`__fixture.output(Array.from({length:140},(_,i)=>'ROW '+i+' '+('long output '.repeat(8))+'\r\n').join(''));__fixture.frames()`);
  await until('__fixture.term().buffer.active.baseY>100','terminal scrollback');
  await client.evaluate(`__fixture.term().scrollToBottom();__fixture.atBottom=()=>{const t=__fixture.term(),b=t.buffer.active;let r=t.rows-1;while(r>b.cursorY&&!(b.getLine(b.baseY+r)?.translateToString(true)))r--;return b.viewportY<=b.baseY&&b.baseY+r-b.viewportY<=t.rows-1};__fixture.topRow=()=>{const b=__fixture.term().buffer.active;return b.getLine(b.viewportY).translateToString(true)};__fixture.frames()`);
  for(const [width,height] of [[440,240],[800,580],[320,190],[1100,800],[800,560]]) {
    await client.evaluate(`Object.assign(document.querySelector('.fixture-pane').style,{width:'${width}px',height:'${height}px'});__fixture.frames()`);
    await check('terminal keeps tail after resize '+width+' x '+height,'__fixture.atBottom()');
  }
  await delay(500);await client.evaluate('__fixture.term().scrollToLine(50);__fixture.frames()');
  await client.evaluate('__fixture.anchor=__fixture.topRow().match(/ROW [0-9]+/)[0]');
  for(const [width,height] of [[440,240],[800,580],[320,190],[1100,800],[800,560]]) {
    await client.evaluate(`Object.assign(document.querySelector('.fixture-pane').style,{width:'${width}px',height:'${height}px'});__fixture.frames()`);
    await check('terminal keeps reading row after resize '+width+' x '+height,'__fixture.topRow().startsWith(__fixture.anchor)');
  }
  await client.evaluate(`document.querySelector('.fixture-pane').style.display='none';__fixture.frames()`);
  await client.evaluate(String.raw`__fixture.output('Output while hidden\r\n');document.querySelector('.fixture-pane').style.display='flex';window.dispatchEvent(new Event('focus'));__fixture.frames()`);
  await check('terminal restores reading row after hidden output','__fixture.topRow().startsWith(__fixture.anchor)');
  await client.evaluate('__fixture.term().scrollToBottom();__fixture.frames()');
  await client.evaluate(`Object.assign(document.querySelector('.fixture-pane').style,{width:'0px',height:'0px'});__fixture.frames()`);
  await client.evaluate(`Object.assign(document.querySelector('.fixture-pane').style,{width:'800px',height:'560px'});window.dispatchEvent(new PageTransitionEvent('pageshow'));__fixture.frames()`);
  await check('terminal keeps tail through zero-size restore','__fixture.atBottom()');

  await client.evaluate('__fixture.frames()');
  const terminalPoint=await client.evaluate('(()=>{const r=__fixture.term().element.querySelector(".xterm-viewport").getBoundingClientRect();return{x:r.left+50,y:r.top+80}})()');
  await client.call('Input.dispatchMouseEvent',{type:'mouseWheel',...terminalPoint,deltaX:0,deltaY:-160});
  await client.evaluate('__fixture.frames()');
  await check('first real terminal wheel after resize moves the buffer','!__fixture.atBottom()');
  await client.evaluate('__fixture.term().scrollToBottom();__fixture.frames()');
  const scrollbar=await client.evaluate('(()=>{const r=__fixture.term().element.querySelector(".xterm-viewport").getBoundingClientRect();return{x:r.right-4,y:r.top+r.height/2}})()');
  await client.call('Input.dispatchMouseEvent',{type:'mousePressed',...scrollbar,button:'left',clickCount:1});
  await client.evaluate(`__fixture.term().element.querySelector('.xterm-viewport').scrollTop-=120;__fixture.frames()`);
  await check('first native scrollbar movement after resize reaches xterm','!__fixture.atBottom()');
  await client.call('Input.dispatchMouseEvent',{type:'mouseReleased',...scrollbar,button:'left',clickCount:1});
  await client.evaluate('__fixture.frames()');
  await check('the scrollbar position stays after the button is released','!__fixture.atBottom()');
  await client.evaluate('__fixture.term().scrollToBottom();__fixture.frames()');
  await client.evaluate(`__fixture.term().element.querySelector('.xterm-viewport').scrollTop-=300;__fixture.frames()`);
  await check('a scroll the person did not make keeps the tail','__fixture.atBottom()');
  await client.evaluate(String.raw`__fixture.output(Array.from({length:30},(_,i)=>'AFTER '+i+'\r\n').join(''));__fixture.frames()`);
  await check('output after that scroll is still followed','__fixture.atBottom()');
  await client.evaluate(`__fixture.term().options.fontSize=(__fixture.term().options.fontSize||14)-2;__fixture.frames()`);
  await client.evaluate(String.raw`__fixture.output('After the font step\r\n');__fixture.frames()`);
  await check('a font step while following keeps the tail','__fixture.atBottom()');
  await client.evaluate(`__fixture.term().options.fontSize=(__fixture.term().options.fontSize||12)+2;__fixture.frames()`);
  await client.evaluate('__fixture.term().scrollToLine(40);__fixture.frames()');
  await client.evaluate('__fixture.anchor=__fixture.topRow().match(/ROW [0-9]+/)[0]');
  await client.evaluate(`__fixture.term().element.querySelector('.xterm-viewport').scrollTop=0;__fixture.frames()`);
  await check('a scroll the person did not make keeps the reading row','__fixture.topRow().startsWith(__fixture.anchor)');
  await client.evaluate(`(async()=>{
    const f=__fixture;f.mounted=false;f.render();await f.frames();
    await import('/components/chat/chat-pane.css');
    const {ChatTranscript}=await import('/components/chat/ChatTranscript.tsx');
    f.chatHost=document.createElement('div');f.chatHost.className='chat-surface';
    Object.assign(f.chatHost.style,{position:'fixed',zIndex:'10000',left:'20px',top:'20px',width:'800px',height:'560px'});document.body.append(f.chatHost);
    f.chatRoot=f.createRoot(f.chatHost);
    f.chatItems=Array.from({length:80},(_,i)=>({id:'answer-'+i,threadId:'resize-fixture',turnId:'turn',kind:'assistant',status:'completed',text:'Answer '+i+' '+('The sidebar should not move the current reading position. '.repeat(4)),createdAt:i}));
    f.chatRender=()=>f.chatRoot.render(f.React.createElement(ChatTranscript,{threadId:'resize-fixture',items:[...f.chatItems],status:'idle',onApprove:()=>{}}));
    f.chat=()=>f.chatHost.querySelector('.chat-transcript');
    f.chatBottom=()=>{const n=f.chat();return n.scrollHeight-n.scrollTop-n.clientHeight<2};
    f.chatAnchor=()=>{const n=f.chat(),edge=n.getBoundingClientRect().top;const row=[...n.firstElementChild.children].find(e=>e.getBoundingClientRect().bottom>edge);return {text:row.textContent.slice(0,30),offset:row.getBoundingClientRect().top-edge}};
    f.chatHost.style.display='none';f.chatRender();await f.frames();
  })()`);
  await client.evaluate(`__fixture.chatHost.style.display='flex';__fixture.frames()`);
  await until('__fixture.chatBottom()','initial hidden chat reveals at bottom without React or focus event');
  await check('initially hidden chat follows on CSS-only reveal','__fixture.chatBottom()');
  await client.evaluate(`__fixture.chatHost.style.height='260px';__fixture.frames()`);
  await check('chat remains at end when only viewport height shrinks','__fixture.chatBottom()');
  for(const [width,height] of [[400,500],[800,700],[320,240],[900,550]]) {
    await client.evaluate(`Object.assign(__fixture.chatHost.style,{width:'${width}px',height:'${height}px'});__fixture.frames()`);
    await check('chat keeps tail through sidebar/window resize '+width+' x '+height,'__fixture.chatBottom()');
  }
  const point=await client.evaluate('(()=>{const r=__fixture.chat().getBoundingClientRect();return{x:r.left+100,y:r.top+120}})()');
  await client.call('Input.dispatchMouseEvent',{type:'mouseWheel',...point,deltaX:0,deltaY:-700});
  await client.evaluate('__fixture.frames()');await delay(100);
  await check('upward wheel stops following','!__fixture.chatBottom()');
  await client.evaluate('__fixture.reading=__fixture.chatAnchor()');
  for(const [width,height] of [[420,280],[800,650],[360,450]]) {
    await client.evaluate(`Object.assign(__fixture.chatHost.style,{width:'${width}px',height:'${height}px'});__fixture.frames()`);
    await check('chat reading row and offset survive resize '+width+' x '+height,'__fixture.chatAnchor().text===__fixture.reading.text&&Math.abs(__fixture.chatAnchor().offset-__fixture.reading.offset)<2');
  }
  await client.evaluate(`__fixture.chatItems.push({...__fixture.chatItems.at(-1),id:'new-output',text:'New output while reading'});__fixture.chatRender();__fixture.frames()`);
  await check('new chat output does not steal reading position','__fixture.chatAnchor().text===__fixture.reading.text&&Math.abs(__fixture.chatAnchor().offset-__fixture.reading.offset)<2');
  await client.evaluate(`__fixture.chatHost.style.display='none';__fixture.frames()`);
  await client.evaluate(`__fixture.chatItems.push({...__fixture.chatItems.at(-1),id:'hidden-output',text:'New output while hidden'});__fixture.chatRender();__fixture.frames()`);
  await client.evaluate(`__fixture.chatHost.style.display='flex';window.dispatchEvent(new PageTransitionEvent('pageshow'));window.dispatchEvent(new Event('focus'));__fixture.frames()`);
  await check('chat reading anchor survives hide and output','__fixture.chatAnchor().text===__fixture.reading.text&&Math.abs(__fixture.chatAnchor().offset-__fixture.reading.offset)<2');
  await client.evaluate('__fixture.chat().scrollTop=__fixture.chat().scrollHeight;__fixture.frames()');
  await client.evaluate(`__fixture.chatHost.style.display='none';__fixture.frames()`);
  await client.evaluate(`__fixture.chatItems.push({...__fixture.chatItems.at(-1),id:'hidden-follow',text:'Latest output while minimized'});__fixture.chatRender();__fixture.frames()`);
  await client.evaluate(`__fixture.chatHost.style.display='flex';window.dispatchEvent(new Event('focus'));__fixture.frames()`);
  await check('chat resumes tail after hidden output when following','__fixture.chatBottom()');
  await client.evaluate(`__fixture.chat().addEventListener('wheel',()=>{__fixture.chatItems.push({...__fixture.chatItems.at(-1),id:'wheel-growth',text:'Streaming content '.repeat(100)});__fixture.flushSync(()=>__fixture.chatRender());},{once:true});`);
  await client.call('Input.dispatchMouseEvent',{type:'mouseWheel',x:120,y:140,deltaX:0,deltaY:-500});
  await client.evaluate('__fixture.frames()');await delay(100);
  await check('upward wheel wins over simultaneous streaming layout','!__fixture.chatBottom()');
  await client.evaluate(`__fixture.chatItems=[{...__fixture.chatItems[0],text:'Short replacement conversation'}];__fixture.chatRender();__fixture.frames()`);
  await check('short content does not cause a scroll loop','__fixture.chatBottom()');
  await screenshot('resize-scroll');
  await client.evaluate('__fixture.chatRoot.unmount();__fixture.chatHost.remove();window.dispatchEvent(new Event("focus"));__fixture.frames()');
  assert.deepEqual(results.errors,[],'No browser exceptions');
  assert.deepEqual(results.failures,[],'Resize scroll assertions pass');
  results.pass=true;
};

if(require.main===module) {
  const {spawnSync}=require('node:child_process');
  const run=spawnSync(process.execPath,[path.join(__dirname,'check-terminal-panel-browser.cjs'),'--resize-scroll',...process.argv.slice(2)],{stdio:'inherit',windowsHide:true});
  process.exitCode=run.status??1;
}
