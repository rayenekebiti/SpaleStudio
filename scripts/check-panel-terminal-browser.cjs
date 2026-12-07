const path = require('node:path');
const assert = require('node:assert/strict');

module.exports = async function runPanelTerminal({client,check,until,delay,results,screenshot}) {
  await client.evaluate(`(async()=>{const f=__fixture;f.mounted=false;f.render();await f.frames();f.removed??=[];f.toastsAtStart=f.toasts.length;
    const tab=await import('/components/right-panel/TerminalTab.tsx');f.panelTerminals=tab.usePanelTerminals;
    await import('/components/right-panel/right-panel-styles.css');
    // An embedded terminal drops its own frame through this sheet, which the app always loads.
    await import('/styles/files.css');
    f.owners=await import('/lib/right-panel-owners.ts');
    f.tabHost=document.createElement('div');f.tabHost.className='rp-view';
    Object.assign(f.tabHost.style,{position:'fixed',zIndex:'10000',inset:'auto',left:'20px',top:'20px',width:'720px',height:'420px',display:'flex',background:'var(--bg-primary)'});
    document.body.append(f.tabHost);
    f.tabRoot=f.createRoot(f.tabHost);
    f.tab=(scope,root,active=true)=>{f.flushSync(()=>f.tabRoot.render(f.React.createElement(tab.TerminalTab,{key:scope,scope,root,active})));return f.frames();};
    f.names=()=>[...document.querySelectorAll('.rp-term-name')].map(e=>e.textContent).join('|');
    f.shownSlots=()=>[...document.querySelectorAll('.rp-term-slot.is-on')].length;
    f.mine=scope=>(f.panelTerminals.getState().ids[scope]||[]).join();
    await f.tab('chat:one','D:/fixture/project');
  })()`);
  await until('__fixture.created?.length===1&&document.querySelectorAll(".rp-term .terminal-panel").length===1', 'the first terminal');
  await check('the view opens one terminal by itself, in the folder of the chat, and not as a tile of the grid',
    '(()=>{const c=__fixture.created[0];return (c.options.cwd==="D:/fixture/project"&&c.background===true&&__fixture.mine("chat:one")==="panel-term-1"&&__fixture.names()==="Terminal")||JSON.stringify(c)})()');
  await until('__fixture.instances.has("panel-term-1")', 'its xterm');
  await client.evaluate(String.raw`__fixture.outputFor('panel-term-1','D:\\fixture\\project> echo beside the chat\r\nbeside the chat\r\n');__fixture.frames()`);
  await until('(()=>{const b=__fixture.instances.get("panel-term-1").buffer.active;let t="";for(let i=0;i<b.length;i++)t+=b.getLine(i).translateToString(true)+"\\n";return t.includes("beside the chat")})()', 'output in the panel terminal');
  await check('it is a real terminal: what its process prints is on its screen', 'true');
  await screenshot('panel-terminal');

  await client.evaluate('document.querySelector(".rp-term-add").click();__fixture.frames()');
  await until('__fixture.created.length===2&&document.querySelectorAll(".rp-term .terminal-panel").length===2', 'a second terminal');
  await check('the plus opens another in the same folder, and the new one is the one on show',
    '__fixture.created[1].options.cwd==="D:/fixture/project"&&__fixture.names()==="Terminal 1|Terminal 2"&&__fixture.shownSlots()===1&&document.querySelector(".rp-term-tab.is-on .rp-term-name").textContent==="Terminal 2"');
  await client.evaluate('document.querySelectorAll(".rp-term-name")[0].click();__fixture.frames()');
  await check('a name in the strip brings its terminal forward; the other keeps its screen, hidden',
    'document.querySelector(".rp-term-tab.is-on .rp-term-name").textContent==="Terminal 1"&&__fixture.shownSlots()===1&&document.querySelectorAll(".rp-term .terminal-panel").length===2');

  await client.evaluate('__fixture.tab("chat:two","D:/fixture/other")');
  await until('__fixture.created.length===3&&__fixture.mine("chat:two")==="panel-term-3"', 'the other chat has its own terminal');
  await check('another chat sees none of these: it gets a terminal of its own, in its own folder',
    '__fixture.created[2].options.cwd==="D:/fixture/other"&&__fixture.names()==="Terminal"&&__fixture.mine("chat:one")==="panel-term-1,panel-term-2"');
  await client.evaluate('__fixture.tab("chat:one","D:/fixture/project")');
  await until('__fixture.names()==="Terminal 1|Terminal 2"', 'back at the first chat');
  await check('coming back to a chat finds its terminals as they were, and opens no new one', '__fixture.created.length===3&&__fixture.store.getState().sessions.filter(s=>s.id.startsWith("panel-term-")).length===3');

  await client.evaluate('document.querySelectorAll(".rp-term-close")[1].click();__fixture.frames()');
  await check('closing a tab ends that terminal and no other', '__fixture.removed.join()==="panel-term-2"&&__fixture.names()==="Terminal"&&__fixture.mine("chat:one")==="panel-term-1"');
  await client.evaluate('__fixture.store.setState(s=>({sessions:s.sessions.filter(x=>x.id!=="panel-term-1")}));__fixture.frames()');
  await until('__fixture.mine("chat:one")===""', 'a terminal that ended elsewhere leaves the strip');
  await check('a terminal that ended elsewhere leaves no dead tab, and none is opened in its place unasked',
    '__fixture.names()===""&&__fixture.created.length===3&&/No terminal is open/.test(document.querySelector(".rp-term-empty").textContent)');
  await client.evaluate('document.querySelector(".rp-term-empty button").click();__fixture.frames()');
  await until('__fixture.created.length===4&&__fixture.names()==="Terminal"', 'opened again on request');
  await check('Open a terminal opens one', '__fixture.created[3].options.cwd==="D:/fixture/project"');

  await client.evaluate('__fixture.refuseFolder=true;__fixture.tab("chat:three","D:/fixture/refused")');
  await until('__fixture.toasts.length===__fixture.toastsAtStart+1', 'a folder where no terminal may open');
  await check('a folder where no terminal may open gets none, and the view says so instead of failing',
    '__fixture.mine("chat:three")===""&&__fixture.toasts.at(-1)[1]==="Could not open a terminal here"&&/No terminal is open/.test(document.querySelector(".rp-term-empty")?.textContent||"")&&!document.querySelector(".rp-term .terminal-panel")');
  await client.evaluate('__fixture.refuseFolder=false;__fixture.toasts.pop();true');

  await client.evaluate('__fixture.tab("chat:two","D:/fixture/other")');
  await until('__fixture.names()==="Terminal"', 'the second chat again');
  await client.evaluate('(async()=>{const f=__fixture;f.removedBefore=f.removed.length;f.closeOk=await f.owners.confirmRightPanelClose("chat:two")&&await f.owners.runRightPanelCleanup("chat:two");await f.frames();})()');
  await check('closing the owner ends the terminals it owns, and only those',
    '__fixture.closeOk===true&&__fixture.removed.slice(__fixture.removedBefore).join()==="panel-term-3"&&__fixture.mine("chat:two")===""&&__fixture.mine("chat:one")==="panel-term-4"');

  await client.evaluate('__fixture.tabRoot.unmount();__fixture.tabHost.remove();__fixture.frames()');
  assert.deepEqual(results.errors,[],'No browser runtime exceptions');
  assert.deepEqual(results.failures,[],'All panel terminal checks passed');
  results.pass=true;
};

if(require.main===module){
  const {spawnSync}=require('node:child_process');
  const run=spawnSync(process.execPath,[path.join(__dirname,'check-terminal-panel-browser.cjs'),'--panel-terminal',...process.argv.slice(2)],{stdio:'inherit',windowsHide:true});
  process.exitCode=run.status??1;
}
