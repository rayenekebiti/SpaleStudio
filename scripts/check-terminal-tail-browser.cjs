const path = require('node:path');
const assert = require('node:assert/strict');

module.exports = async function runTerminalTail({client,check,until,delay,results,mountLoadingSession,screenshot}) {
  const SETTLE = 2900;
  const helpers = `(()=>{const f=__fixture;
    f.shift=()=>{const b=f.term().buffer.active;return b.baseY-b.viewportY;};
    f.row=n=>{const b=f.term().buffer.active;return b.getLine(b.viewportY+n)?.translateToString(true)??'';};
    f.bottomRow=()=>f.row(f.term().rows-1);
    f.blank=()=>{const t=f.term(),b=t.buffer.active;let r=t.rows-1;while(r>b.cursorY&&!(b.getLine(b.baseY+r)?.translateToString(true)))r--;return t.rows-1-r;};
    f.jump=()=>!!document.querySelector('.terminal-jump[data-visible]');
    // The scrollbar's thumb rests on the end of its track (a row's fraction of slack).
    f.thumbAtEnd=()=>{const v=f.term().element.querySelector('.xterm-viewport');return v.scrollHeight-v.clientHeight-v.scrollTop<2;};
    f.fill=(tag,n)=>f.output(Array.from({length:n},(_,i)=>tag+' '+i+'\\r\\n').join(''));
    // What a CLI does when it draws a shorter screen: from the top, then erase below.
    f.redraw=(tag,n)=>f.output('\\x1b[H'+Array.from({length:n},(_,i)=>tag+' '+i+'\\x1b[K\\r\\n').join('')+'> prompt\\x1b[K\\x1b[J');
  })()`;
  const wheel = async (deltaY) => {
    const point=await client.evaluate('(()=>{const r=__fixture.term().element.querySelector(".xterm-screen").getBoundingClientRect();return{x:r.left+50,y:r.top+80};})()');
    await client.call('Input.dispatchMouseEvent',{type:'mouseWheel',...point,deltaX:0,deltaY,modifiers:0});
    await client.evaluate('__fixture.frames()');
    await delay(40);
  };
  const size = async (width,height) => client.evaluate(`Object.assign(document.querySelector('.fixture-pane').style,{width:'${width}px',height:'${height}px'});__fixture.frames()`);

  await mountLoadingSession('tail',{},'f.followOnShow=false;');
  await client.evaluate(helpers);
  await size(800,560);
  await client.evaluate(`__fixture.fill('ROW',140);__fixture.frames()`);
  await until('__fixture.term().buffer.active.baseY>100','scrollback');
  await client.evaluate('__fixture.term().focus();__fixture.frames()');
  await check('a full screen stands on the end of the buffer','__fixture.shift()===0&&__fixture.blank()===0');
  await check('with its scrollbar at the end','__fixture.thumbAtEnd()');

  await client.evaluate(`__fixture.redraw('LIVE',10);__fixture.frames()`);
  await check('the fixture leaves a tall blank tail under its prompt','__fixture.blank()>=8&&__fixture.term().buffer.active.cursorY===10');
  await check('a blank tail does not move the view at once','__fixture.shift()===0');
  await delay(SETTLE);await client.evaluate('__fixture.frames()');
  await check('a blank tail that stays is put under the edge: the prompt is on the bottom row','__fixture.shift()===__fixture.blank()&&__fixture.bottomRow()==="> prompt"');
  await check('and the rows above it are the history, back out of the scrollback','__fixture.row(0).startsWith("ROW ")&&__fixture.row(__fixture.term().rows-2)==="LIVE 9"');
  await check('the scrollbar ends on the tail: its thumb is at the end, not short of it','__fixture.thumbAtEnd()');
  await screenshot('tail-hidden');
  await check('standing on the tail is not a scrolled-up view: no jump bubble','!__fixture.jump()');

  await client.evaluate(String.raw`__fixture.output('\r\nGROW 1\r\nGROW 2\r\nGROW 3');__fixture.frames()`);
  await check('rows drawn into the hidden part are shown at once','__fixture.bottomRow()==="GROW 3"&&__fixture.shift()===__fixture.blank()');
  await check('and the scrollbar reaches them','__fixture.thumbAtEnd()');
  await delay(1900);await client.evaluate('__fixture.frames()');
  await check('output at the tail raises no jump bubble','!__fixture.jump()');
  await wheel(400);
  await check('the wheel cannot scroll past the tail into the blank rows','__fixture.bottomRow()==="GROW 3"&&__fixture.shift()===__fixture.blank()');

  await wheel(-300);
  await client.evaluate('__fixture.readTop=__fixture.row(0);__fixture.readY=__fixture.term().buffer.active.viewportY');
  await check('an upward wheel leaves the tail','__fixture.shift()>__fixture.blank()');
  await check('and the scrollbar with it','!__fixture.thumbAtEnd()');
  await client.evaluate(String.raw`__fixture.output('\r\nMORE 1');__fixture.frames()`);
  await check('output does not move a reader above the tail','__fixture.row(0)===__fixture.readTop&&__fixture.term().buffer.active.viewportY===__fixture.readY');
  await delay(SETTLE);await client.evaluate('__fixture.frames()');
  await check('nor does the wait that hides a blank tail','__fixture.row(0)===__fixture.readTop');
  await check('a reader above new output is offered the way back','__fixture.jump()');
  await client.evaluate('document.querySelector(".terminal-jump").click();__fixture.frames()');
  await check('Jump to latest lands on the tail, not in the blank rows under it','__fixture.bottomRow()==="MORE 1"&&__fixture.shift()===__fixture.blank()&&__fixture.blank()>0');
  await wheel(-300);await wheel(50000);
  await check('scrolling back down stops on the tail','__fixture.bottomRow()==="MORE 1"&&__fixture.shift()===__fixture.blank()&&__fixture.thumbAtEnd()');
  await client.evaluate(`__fixture.term().element.querySelector('.xterm-viewport').scrollTop+=5000;__fixture.frames()`);
  await check('the scrollbar cannot be dragged into the blank rows','__fixture.bottomRow()==="MORE 1"&&__fixture.shift()===__fixture.blank()');
  await client.evaluate(String.raw`__fixture.output('\r\nMORE 2');__fixture.frames()`);
  await check('and following resumes there','__fixture.bottomRow()==="MORE 2"');

  await size(800,760);
  await check('a taller tile keeps the tail on its edge','__fixture.bottomRow()==="MORE 2"&&__fixture.shift()===__fixture.blank()&&__fixture.thumbAtEnd()');
  await size(800,300);
  await check('a shorter tile keeps the tail on its edge','__fixture.bottomRow()==="MORE 2"');
  await size(800,560);
  await check('and so does the size it started at','__fixture.bottomRow()==="MORE 2"&&__fixture.shift()===__fixture.blank()&&__fixture.thumbAtEnd()');

  await client.evaluate(`__fixture.fill('SIZED',__fixture.term().rows+6);__fixture.frames()`);
  await client.evaluate(`__fixture.redraw('SIZED',8);__fixture.frames()`);
  await delay(SETTLE);await client.evaluate('__fixture.frames()');
  await check('the fixture is back on a hidden blank tail','__fixture.blank()>=8&&__fixture.shift()===__fixture.blank()&&__fixture.bottomRow()==="> prompt"');

  await client.evaluate(String.raw`__fixture.output('\x1b[?1000h');__fixture.frames()`);
  await until('__fixture.term().modes.mouseTrackingMode==="vt200"','mouse reporting on');
  await client.evaluate('__fixture.frames()');
  await check('under the old byte form of mouse report the screen is shown where the program counts rows from','__fixture.shift()===0');
  await client.evaluate(String.raw`__fixture.output('\x1b[?1006h');__fixture.frames()`);
  await delay(SETTLE);await client.evaluate('__fixture.frames()');
  await check('a program that reports the mouse in SGR cells keeps its tail','__fixture.bottomRow()==="> prompt"&&__fixture.shift()===__fixture.blank()&&__fixture.blank()>=8');
  const cell = async (row,col) => client.evaluate(`(()=>{const t=__fixture.term(),r=t.element.querySelector(".xterm-screen").getBoundingClientRect();return{x:r.left+(${col}+0.5)*r.width/t.cols,y:r.top+(${row}+0.5)*r.height/t.rows};})()`);
  const click = async (row,col) => {
    const point=await cell(row,col);
    await client.evaluate('__fixture.writes=[]');
    await client.call('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'left',clickCount:1});
    await client.call('Input.dispatchMouseEvent',{type:'mouseReleased',...point,button:'left',clickCount:1});
    await client.evaluate('__fixture.frames()');await delay(60);
  };
  const rows = await client.evaluate('__fixture.term().rows');
  await click(rows-1,3);
  await check('a click on the prompt reaches the program on the row the program has it on','(()=>{const E=String.fromCharCode(27),row=__fixture.term().buffer.active.cursorY+1,sent=__fixture.writes.map(w=>w.data);return sent.includes(E+"[<0;4;"+row+"M")&&sent.includes(E+"[<0;4;"+row+"m")&&row<__fixture.term().rows;})()');
  await click(0,3);
  await check('a click on a row of history, which is not on the program screen, is not sent to it','!__fixture.writes.some(w=>w.data.startsWith(String.fromCharCode(27)+"[<"))');
  await client.evaluate(String.raw`__fixture.output('\x1b[?1000l\x1b[?1006l');__fixture.frames()`);
  await until('__fixture.term().modes.mouseTrackingMode==="none"','mouse reporting off');
  await check('and the tail is where it was when the program stops reporting','__fixture.bottomRow()==="> prompt"&&__fixture.shift()===__fixture.blank()&&__fixture.blank()>=8');

  await client.evaluate(String.raw`__fixture.output('\x1b[?1049h\x1b[2J\x1b[HFull-screen fixture');__fixture.frames()`);
  await until('__fixture.term().buffer.active.type==="alternate"','alternate screen');
  await check('the alternate screen is shown whole','__fixture.shift()===0&&__fixture.row(0)==="Full-screen fixture"');
  await client.evaluate(String.raw`__fixture.output('\x1b[?1049l');__fixture.frames()`);
  await until('__fixture.term().buffer.active.type==="normal"','normal screen again');
  await client.evaluate('__fixture.frames()');
  await check('leaving it returns to the tail: a clear in there is not a clear out here','__fixture.bottomRow()==="> prompt"&&__fixture.shift()===__fixture.blank()&&__fixture.blank()>=8');
  await delay(SETTLE);await client.evaluate('__fixture.frames()');
  await check('and the tail is still there after the wait','__fixture.bottomRow()==="> prompt"&&__fixture.shift()===__fixture.blank()&&__fixture.blank()>=8');

  await client.evaluate(String.raw`__fixture.output('\x1b[H\x1b[2J$ ');__fixture.frames()`);
  await check('a display the program cleared is shown as it left it','__fixture.shift()===0&&__fixture.row(0).trim()==="$"');
  await delay(SETTLE);await client.evaluate('__fixture.frames()');
  await check('and stays empty: clear means clear','__fixture.shift()===0&&__fixture.row(0).trim()==="$"&&__fixture.blank()>=8');
  await client.evaluate(`__fixture.fill('AFTER',__fixture.term().rows+6);__fixture.frames()`);
  await check('output after a clear is followed as before','__fixture.shift()===0&&__fixture.blank()===0');
  await client.evaluate(`__fixture.redraw('AGAIN',6);__fixture.frames()`);
  await delay(SETTLE);await client.evaluate('__fixture.frames()');
  await check('once the screen has filled again a blank tail is hidden again','__fixture.shift()===__fixture.blank()&&__fixture.bottomRow()==="> prompt"&&__fixture.blank()>=8');

  await client.evaluate(`__fixture.fill('BAR',__fixture.term().rows+6);__fixture.frames()`);
  await client.evaluate(String.raw`(()=>{const f=__fixture,rows=f.term().rows;f.output('\x1b[H'+Array.from({length:5},(_,i)=>'TOP '+i+'\x1b[K\r\n').join('')+'> prompt\x1b[K\x1b[J'+'\x1b['+(rows-2)+';1H'+' '.repeat(30)+'\x1b['+rows+';1H\x1b[44m\x1b[K\x1b[m\x1b[6;9H');return f.frames();})()`);
  await delay(SETTLE);await client.evaluate('__fixture.frames()');
  await check('a bar of colour on the last row is something drawn: the view stays','__fixture.shift()===0');
  await client.evaluate(String.raw`__fixture.output('\x1b7\x1b['+__fixture.term().rows+';1H\x1b[K\x1b8');__fixture.frames()`);
  await delay(SETTLE);await client.evaluate('__fixture.frames()');
  await check('with the bar gone, a row of plain spaces above it is as blank as the rest','__fixture.shift()===__fixture.term().rows-6&&__fixture.bottomRow()==="> prompt"');

  await client.evaluate(`__fixture.fill('FULL',__fixture.term().rows+6);__fixture.frames()`);
  await client.evaluate('__fixture.term().select(0,__fixture.term().buffer.active.viewportY+2,4);__fixture.frames()');
  await client.evaluate(`__fixture.redraw('HELD',6);__fixture.frames()`);
  await delay(SETTLE);await client.evaluate('__fixture.frames()');
  await check('the view does not move under a selection','__fixture.shift()===0&&__fixture.term().hasSelection()');
  await client.evaluate('__fixture.term().clearSelection();__fixture.frames()');
  await delay(900);await client.evaluate('__fixture.frames()');
  await check('and moves once the selection is gone','__fixture.shift()===__fixture.blank()&&__fixture.bottomRow()==="> prompt"');

  await client.evaluate('__fixture.mounted=false;__fixture.render();__fixture.frames()');
  await client.evaluate('__fixture.mountKey++;__fixture.mounted=true;__fixture.render();__fixture.frames()');
  await until('__fixture.term()&&!document.querySelector(".terminal-history-bar")','tail fixture remount history');
  await client.evaluate('__fixture.frames()');
  await check('a remounted tile comes back on its tail without the wait','__fixture.blank()>=8&&__fixture.shift()===__fixture.blank()&&__fixture.bottomRow()==="> prompt"');

  await mountLoadingSession('tail-grow',{},'f.followOnShow=false;');
  await client.evaluate(helpers);
  await size(800,560);
  await client.evaluate(`__fixture.fill('HIST',140);__fixture.frames()`);
  await until('__fixture.term().buffer.active.baseY>100','grow tile scrollback');
  await client.evaluate(`(()=>{const f=__fixture,t=f.term(),b=t.buffer.active;f.rows0=t.rows;f.cursor0=b.cursorY;f.screen0=Array.from({length:t.rows},(_,r)=>b.getLine(b.baseY+r)?.translateToString(true)??"");f.count=tag=>{let n=0;for(let y=0;y<b.length;y++)if((b.getLine(y)?.translateToString(true)??"").startsWith(tag+" "))n++;return n;};f.missing=()=>{const seen=new Set();for(let y=0;y<b.length;y++)seen.add(b.getLine(y)?.translateToString(true)??"");return Array.from({length:140},(_,i)=>"HIST "+i).filter(row=>!seen.has(row));};})()`);
  await check('before it grows the tile holds every row once, its cursor on the last one','__fixture.missing().length===0&&__fixture.count("HIST")===140&&__fixture.cursor0===__fixture.rows0-1');
  await size(800,760);
  await check('the taller tile has more rows','__fixture.term().rows>=__fixture.rows0+8');
  await client.evaluate(String.raw`(()=>{const f=__fixture,rows=f.term().rows;f.output('\x1b[?25l\x1b[H'+Array.from({length:rows},(_,r)=>(f.screen0[r]??'')+'\x1b[K').join('\r\n')+'\x1b['+(f.cursor0+1)+';1H\x1b[?25h');return f.frames();})()`);
  await check('a live tile that grows keeps every row of its history','__fixture.missing().length===0&&__fixture.count("HIST")===140');
  await check('and stands on its tail: the new rows are under the edge, history above','__fixture.blank()===__fixture.term().rows-__fixture.rows0&&__fixture.shift()===__fixture.blank()&&__fixture.row(__fixture.term().rows-2)==="HIST 139"');

  await mountLoadingSession('tail-follow',{},'f.followOnShow=true;');
  await size(800,560);
  await client.evaluate(`__fixture.fill('SWARM',140);__fixture.frames()`);
  await until('__fixture.term().buffer.active.baseY>100','follow tile scrollback');
  await client.evaluate(`__fixture.redraw('TASK',9);__fixture.frames()`);
  await delay(SETTLE);await client.evaluate('__fixture.frames()');
  await check('a following tile hides its blank tail too','__fixture.shift()===__fixture.blank()&&__fixture.bottomRow()==="> prompt"&&__fixture.blank()>=8');
  await client.evaluate(String.raw`(()=>{for(let n=0;n<12;n++)__fixture.output('\x1b7\x1b[3;1HSPIN '+n+'\x1b[K\x1b8');return __fixture.frames();})()`);
  await check('and output that changes no height leaves the view where it is','__fixture.shift()===__fixture.blank()&&__fixture.bottomRow()==="> prompt"');
  await client.evaluate(String.raw`__fixture.output('\r\nLATE 1\r\nLATE 2');__fixture.frames()`);
  await check('its new rows are shown at once','__fixture.bottomRow()==="LATE 2"&&__fixture.shift()===__fixture.blank()');
  await client.evaluate(`__fixture.fill('FLOOD',80);__fixture.frames()`);
  await check('a flood of output ends on the end of the buffer, followed','__fixture.shift()===0&&__fixture.blank()===0&&__fixture.thumbAtEnd()');

  await client.evaluate('__fixture.root.unmount();__fixture.frames()');
  await check('the tail releases with the terminal','__fixture.instances.size===0');
  assert.deepEqual(results.errors,[],'No browser runtime exceptions');
  assert.deepEqual(results.failures,[],'All tail checks passed');
  results.pass=true;
};

if(require.main===module){
  const {spawnSync}=require('node:child_process');
  const run=spawnSync(process.execPath,[path.join(__dirname,'check-terminal-panel-browser.cjs'),'--terminal-tail',...process.argv.slice(2)],{stdio:'inherit',windowsHide:true});
  process.exitCode=run.status??1;
}
