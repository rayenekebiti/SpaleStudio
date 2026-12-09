const assert = require('node:assert/strict');
const path = require('node:path');

module.exports = async function runRightClick({client,check,until,delay,results,mountLoadingSession,screenshot}) {
  await mountLoadingSession('right-click-claude',{name:'Levi',cliId:'claude'});
  await client.evaluate(String.raw`__fixture.output('\x1b[?1049h\x1b[?1003h\x1b[?1006h\x1b[2J\x1b[HClaude fullscreen\r\n\r\n\r\n\r\n\r\n\r\n> ');__fixture.frames()`);
  await until('__fixture.term().modes.mouseTrackingMode==="any"','mouse tracking on');
  await client.evaluate(String.raw`(()=>{const f=__fixture;
    f.reports=()=>f.writes.map(w=>w.data).filter(d=>/^\x1b\[<\d+;\d+;\d+[Mm]$/.test(d)).map(d=>({button:Number(d.slice(3).split(';')[0]),release:d.endsWith('m')}));
    f.rightReports=()=>f.reports().filter(r=>(r.button&3)===2&&!(r.button&64));
    f.pasted=text=>f.writes.some(w=>w.data===String.fromCharCode(27)+'[200~'+text+String.fromCharCode(27)+'[201~');
    f.menuOpen=()=>!!document.querySelector('.zenith-ctx-menu.visible');
  })()`);
  const point=await client.evaluate('(()=>{const r=__fixture.term().element.querySelector(".xterm-screen").getBoundingClientRect();return{x:Math.round(r.left+120),y:Math.round(r.top+r.height/2)}})()');
  const press=async(button,buttons)=>{
    await client.call('Input.dispatchMouseEvent',{type:'mousePressed',...point,button,buttons,clickCount:1});
    await client.call('Input.dispatchMouseEvent',{type:'mouseReleased',...point,button,buttons:0,clickCount:1});
    await client.evaluate('__fixture.frames()');
  };
  const closeMenu=async()=>{
    await client.evaluate('document.querySelector(".zenith-ctx-overlay")?.dispatchEvent(new MouseEvent("mousedown",{bubbles:true}));__fixture.frames()');
    await until('!__fixture.menuOpen()','menu closed');
  };
  const pasteFromMenu=async()=>{
    await press('right',2);
    await until('__fixture.menuOpen()','terminal menu');
    const item=await client.evaluate('(()=>{const e=[...document.querySelectorAll(".zenith-ctx-item")].find(e=>e.querySelector(".zenith-ctx-item-label")?.textContent==="Paste");const r=e.getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2}})()');
    await client.call('Input.dispatchMouseEvent',{type:'mousePressed',...item,button:'left',buttons:1,clickCount:1});
    await client.call('Input.dispatchMouseEvent',{type:'mouseReleased',...item,button:'left',buttons:0,clickCount:1});
  };

  await client.evaluate('__fixture.writes=[]');
  await press('left',1);
  await until('__fixture.reports().some(r=>r.button===0&&r.release)','left button report');
  await check('the left button still reaches a program that asked for the mouse','__fixture.reports().filter(r=>r.button===0).map(r=>r.release).join()==="false,true"');

  await client.evaluate('__fixture.writes=[]');
  await press('right',2);
  await until('__fixture.menuOpen()','menu on right-click');
  await delay(200);
  await check('a right-click opens the menu and tells the program nothing','__fixture.menuOpen()&&__fixture.rightReports().length===0&&__fixture.writes.length===0');
  await closeMenu();

  await client.evaluate(`(()=>{const f=__fixture;f.writes=[];f.clipboard='stale copy';f.clipboardImage='';f.clipboardFiles=[];
    window.spalestudio.clipboardSnapshot=async()=>({text:'fresh copy',hasImage:false,imagePath:'',files:[]});})()`);
  await pasteFromMenu();
  await until('__fixture.pasted("fresh copy")','menu paste');
  await check('Paste pastes the clipboard as it was when the menu opened','__fixture.pasted("fresh copy")&&!__fixture.writes.some(w=>w.data.includes("stale copy"))&&!__fixture.writes.some(w=>w.data.includes(String.fromCharCode(13)))');
  await check('picking Paste with the left button sends the program no right-button report','__fixture.rightReports().length===0');

  await client.evaluate(`(()=>{const f=__fixture;f.writes=[];window.spalestudio.clipboardSnapshot=async()=>({text:'',hasImage:true,imagePath:'C:/shots/fresh.png',files:['C:/shots/one.png','C:/my shots/two.png']});})()`);
  await pasteFromMenu();
  await until('__fixture.writes.some(w=>w.data.includes("one.png"))','menu paste of files');
  await check('copied files are pasted as paths, before the bitmap','__fixture.writes.some(w=>w.data.includes("C:/shots/one.png")&&w.data.includes("C:/my shots/two.png"))&&!__fixture.writes.some(w=>w.data.includes("fresh.png"))');

  await client.evaluate(`(()=>{const f=__fixture;f.writes=[];window.spalestudio.clipboardSnapshot=async()=>{throw Error('fixture clipboard unavailable');};})()`);
  await pasteFromMenu();
  await until('__fixture.pasted("stale copy")','menu paste fallback');
  await check('without a fresh read the menu pastes what the readers hold','__fixture.pasted("stale copy")');

  // A dictation app puts its words on the clipboard and sends Ctrl and V together, before the copy the readers hold
  // is refreshed: that copy still names an old picture, and its path was pasted instead of the words.
  const ctrlV=async()=>{
    await client.evaluate('__fixture.term().focus()');
    for(const type of ['keyDown','keyUp'])await client.call('Input.dispatchKeyEvent',{type,key:'v',code:'KeyV',modifiers:2,windowsVirtualKeyCode:86,nativeVirtualKeyCode:86});
    await client.evaluate('__fixture.frames()');
  };
  await client.evaluate(`(()=>{const f=__fixture;f.writes=[];f.clipboard='';f.clipboardImage='C:/shots/old-picture.png';f.clipboardFiles=[];
    window.spalestudio.clipboardSnapshot=async()=>({text:'words just dictated',hasImage:false,imagePath:'',files:[]});})()`);
  await ctrlV();
  await until('__fixture.pasted("words just dictated")','Ctrl+V paste');
  await check('Ctrl+V pastes the clipboard as it is now, not the old picture the readers hold','__fixture.pasted("words just dictated")&&!__fixture.writes.some(w=>w.data.includes("old-picture.png"))');

  await client.evaluate(`(()=>{const f=__fixture;f.writes=[];f.clipboardImage='';f.clipboard='stale copy';window.spalestudio.clipboardSnapshot=async()=>{throw Error('fixture clipboard unavailable');};})()`);
  await ctrlV();
  await until('__fixture.pasted("stale copy")','Ctrl+V paste fallback');
  await check('without a fresh read Ctrl+V pastes what the readers hold','__fixture.pasted("stale copy")');
  await client.evaluate('delete window.spalestudio.clipboardSnapshot');

  await screenshot('right-click');
  assert.deepEqual(results.errors,[],'No browser exceptions');
  assert.deepEqual(results.failures,[],'Right-click assertions pass');
  results.pass=true;
};

if(require.main===module) {
  const {spawnSync}=require('node:child_process');
  const run=spawnSync(process.execPath,[path.join(__dirname,'check-terminal-panel-browser.cjs'),'--right-click',...process.argv.slice(2)],{stdio:'inherit',windowsHide:true});
  process.exitCode=run.status??1;
}
