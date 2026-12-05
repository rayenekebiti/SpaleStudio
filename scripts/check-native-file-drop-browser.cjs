const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

module.exports = async function runNativeFileDrop({ client, check, until, delay, results, artifact, summaryFreshSession, summaryDragTarget, screenshot }) {
  const files = ['capture.png', 'two words.txt'].map(name => {
    const file = path.join(artifact, name);
    fs.writeFileSync(file, 'Local file-drop fixture; no user data.');
    return file;
  });
  const nativePaths = ['D:\\shots\\capture.png', 'D:\\My Files\\two words.txt'];
  const expectedText = 'D:\\shots\\capture.png "D:\\My Files\\two words.txt"';
  await client.evaluate(`(()=>{
    const f=__fixture;
    f.pathCalls=[];f.pathReplies=[];f.pathCache=new WeakMap();f.dropEvents=[];
    window.spalestudio.getPathForFile=file=>f.pathCache.get(file)||'';
    window.spalestudio.getPathsForFiles=files=>{
      f.pathCalls.push({files:[...files],names:files.map(file=>file.name)});
      return new Promise((resolve,reject)=>f.pathReplies.push({resolve,reject}));
    };
    document.addEventListener('drop',event=>f.dropEvents.push({trusted:event.isTrusted,names:[...event.dataTransfer.files].map(file=>file.name)}),true);
  })()`);
  const fresh = async (floating=false, overrides={}) => {
    await summaryFreshSession({ type:'shell', cliId:undefined, ...overrides });
    await client.evaluate(`(()=>{const f=__fixture;f.chrome=${floating};f.render();f.writes=[];f.guiWrites=[];f.guiDeliveries=[];})()`);
    await client.evaluate('__fixture.frames()');
  };
  const drop = async (fileList=files) => {
    const before=await client.evaluate('__fixture.pathCalls.length');
    await summaryDragTarget({items:[],files:fileList,dragOperationsMask:1});
    await until('__fixture.pathCalls.length==='+String(before+1),'native file path request');
    return before;
  };
  const reply = async paths => {
    await client.evaluate(`__fixture.pathReplies.shift().resolve(${JSON.stringify(paths)});__fixture.frames()`);
    await delay(80);
  };
  const writes = '(__fixture.writes.map(entry=>entry.data).join(""))';
  const noWrites = '__fixture.writes.length===0&&__fixture.guiWrites.length===0&&__fixture.guiDeliveries.length===0';

  await fresh();
  await drop();
  await check('trusted OS drop exposes File objects without inventing disk paths',
    '__fixture.dropEvents.at(-1).trusted&&JSON.stringify(__fixture.pathCalls.at(-1).names)===JSON.stringify(["capture.png","two words.txt"])&&'+noWrites);
  await check('waiting for native paths never pastes names or shows no-file error',
    noWrites+'&&!document.body.innerText.includes("That drop carried no file on disk")');
  await reply(nativePaths);
  await until('__fixture.writes.length>0','resolved native paths pasted');
  await check('native paths arrive together with spaces quoted', writes+'.includes('+JSON.stringify(expectedText)+')');
  await check('file drop never submits Enter to the CLI', '!/[\\r\\n]/.test('+writes+')&&'+writes+'.startsWith(String.fromCharCode(27)+"[200~")&&'+writes+'.endsWith(String.fromCharCode(27)+"[201~")');
  await screenshot('native-file-drop-paths');

  await fresh(true);
  await drop([files[1]]);await reply([nativePaths[1]]);
  await until('__fixture.writes.length>0','floating target native path');
  await check('floating terminal accepts resolved native file paths without Enter',
    writes+'.includes('+JSON.stringify('"'+nativePaths[1]+'"')+')&&!/[\\r\\n]/.test('+writes+')');

  await fresh(false,{type:'agent',cliId:'codex'});
  await drop();await reply(nativePaths);
  await check('Swarm agent file drop edits only the Operator draft until explicit Enter',
    '(async()=>{const {studioTerminalDraft}=await import("/lib/agent-session-input.ts");return studioTerminalDraft(__fixture.session.id).text==='+JSON.stringify(expectedText)+'&&document.querySelector(".terminal-operator-draft")?.textContent.includes("[Image #1]")&&'+noWrites+';})()');

  await fresh(false,{type:'agent',cliId:'codex'});
  await client.evaluate('__fixture.operatorAgent=undefined');
  await drop([files[0]]);await reply([nativePaths[0]]);
  await until('__fixture.writes.length>0','Space Codex native path paste');
  await check('Space Codex file drop stays an unsubmitted bracketed paste',
    writes+'.includes('+JSON.stringify(nativePaths[0])+')&&!/[\\r\\n]/.test('+writes+')&&__fixture.guiWrites.length===0');

  await fresh();await drop([files[0]]);
  await client.evaluate('__fixture.parserGateText=String.fromCharCode(27)+"[?2004h"');
  await reply([nativePaths[0]]);
  await until('__fixture.parserAckWaiting===true','asynchronous xterm paste callback');
  await client.evaluate(`(async()=>{const f=__fixture;f.session={...f.session,isActive:false};f.store.setState({sessions:[f.session]});f.render();await f.frames();f.parserGateText=null;f.releaseParser();await f.frames();})()`);
  await check('session closing after native resolution but before xterm paste still prevents input',noWrites);

  await fresh();
  const snapshotBefore=await client.evaluate('__fixture.pathCalls.length');
  await client.evaluate(`(()=>{
    const f=__fixture,dt=new DataTransfer();f.snapshotFile=new File(['fixture'],'snapshot.png');
    dt.items.add(f.snapshotFile);f.snapshotTransfer=dt;
    document.querySelector('.terminal-panel').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:dt}));
    dt.items.clear();
  })()`);
  await until('__fixture.pathCalls.length==='+String(snapshotBefore+1),'snapshot path request');
  await check('drop snapshots the original File before the DataTransfer becomes unreadable',
    '__fixture.snapshotTransfer.files.length===0&&__fixture.pathCalls.at(-1).files[0]===__fixture.snapshotFile');
  await reply(['D:\\shots\\snapshot.png']);
  await until('__fixture.writes.length>0','captured File path pasted');
  await check('cleared DataTransfer still resolves the captured file',writes+'.includes("D:\\\\shots\\\\snapshot.png")');

  await fresh();await drop([files[0]]);await reply(['']);
  await check('a filename without a backing disk path is never pasted',noWrites);
  await fresh();await drop([files[0]]);await reply(['capture.png']);
  await check('a basename returned by native resolution is never accepted as a disk path',noWrites);
  await fresh();await drop();await reply([nativePaths[0]]);
  await check('a mismatched native path count cannot paste a partial or misaligned result',noWrites);
  await fresh();await drop();await reply(['',nativePaths[1]]);
  await until('__fixture.writes.length>0','partial native path results');
  await check('empty native results preserve the remaining file path without filename fallback',
    writes+'.includes('+JSON.stringify(nativePaths[1])+')&&!'+writes+'.includes("capture.png")');

  await fresh();await drop([files[0]]);
  await client.evaluate('__fixture.pathReplies.shift().reject(new Error("fixture native path unavailable"));__fixture.frames()');
  await delay(80);
  await check('native resolver failure never writes a filename or submits input',noWrites);

  for(const [name,mutation]of [
    ['closed session','f.session={...f.session,isActive:false};f.store.setState({sessions:[f.session]});f.render();'],
    ['removed session','f.store.setState({sessions:[]});f.render();'],
    ['changed process','f.session={...f.session,pid:f.session.pid+1};f.store.setState({sessions:[f.session]});f.render();'],
    ['changed creation identity','f.session={...f.session,createdAt:f.session.createdAt+1};f.store.setState({sessions:[f.session]});f.render();'],
    ['hidden and shown target','f.visible=false;f.render();await f.frames();f.visible=true;f.render();'],
    ['unmounted target','f.mounted=false;f.render();'],
  ]){
    await fresh();await drop([files[0]]);
    await client.evaluate('(async()=>{const f=__fixture;'+mutation+'await f.frames();})()');
    await reply([nativePaths[0]]);
    await check(name+' rejects late native paths without any write',noWrites);
  }

  await fresh();
  const ownBefore=await client.evaluate('__fixture.pathCalls.length');
  await summaryDragTarget({items:[{mimeType:'application/x-spale-paths',data:nativePaths.join('\n')}],dragOperationsMask:1});
  await until('__fixture.writes.length>0','internal file-tree paths');
  await check('internal file-tree drag retains quoted paths without native resolution',
    '__fixture.pathCalls.length==='+ownBefore+'&&'+writes+'.includes('+JSON.stringify(expectedText)+')&&!/[\\r\\n]/.test('+writes+')');

  await fresh();
  await client.evaluate(`(async()=>{
    const f=__fixture,paths=await import('/lib/dropped-paths.ts');
    const plain=new DataTransfer();plain.setData('text/plain','ordinary selected text');
    const summary=new DataTransfer();summary.setData('application/x-spalestudio-conversation-summary','opaque-token');
    f.dragTypes={plain:paths.dragHasPaths(plain),summary:paths.dragHasPaths(summary)};
    document.querySelector('.terminal-panel').dispatchEvent(new DragEvent('drop',{bubbles:true,cancelable:true,dataTransfer:summary}));
  })()`);
  await check('ordinary text and conversation tokens are never mistaken for file paths',
    '!__fixture.dragTypes.plain&&!__fixture.dragTypes.summary&&'+noWrites+'&&__fixture.summaryCalls.length===0');
  await check('all native replies are consumed without a duplicate paste','__fixture.pathReplies.length===0');
  await client.evaluate('__fixture.root.unmount();__fixture.frames()');
  await check('file-drop fixture unmount releases terminal instances','__fixture.instances.size===0&&__fixture.exits.size===0');
  assert.deepEqual(results.errors,[],'No browser runtime exceptions');
  assert.deepEqual(results.failures,[],'All native file-drop assertions passed');
  results.pass=true;
};

if(require.main===module){
  const {spawn}=require('node:child_process');
  const child=spawn(process.execPath,[path.join(__dirname,'check-terminal-panel-browser.cjs'),'--native-file-drop'],{stdio:'inherit',windowsHide:true});
  child.on('error',error=>{console.error(error);process.exitCode=1;});
  child.on('exit',code=>{process.exitCode=code??1;});
}
