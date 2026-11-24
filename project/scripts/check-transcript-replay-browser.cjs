const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),http=require('node:http');
const assert=require('node:assert/strict'),{spawn}=require('node:child_process'),esbuild=require('esbuild');
const repo=path.resolve(__dirname,'..'),artifact=fs.mkdtempSync(path.join(os.tmpdir(),'spale-transcript-replay-'));
const baseline=process.argv.includes('--baseline'),sourceArg=process.argv.find(a=>a.startsWith('--source='));
const sourceOverride=sourceArg?path.resolve(sourceArg.slice(9)):undefined;
const results={baseline,source:sourceOverride||'production',scope:'Real ArchiveReplay, withoutRepeats and xterm; synthetic native-format VT records; no app, provider, cache or PTY',checks:[],scenarios:{},errors:[]};
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));let server,browser,ws,call,evaluate;
const entry=String.raw`
import {ArchiveReplay,withoutRepeats} from './src/renderer/components/terminal/transcript-replay';
const E='\x1b';
const full=(cols,lines=[])=>E+'[H'+E+'[2J'+E+'[1;1HClaude Code - saved session'
 +E+'[2;1HD:/fixture/project'+E+'[4;1H'+'\u2500'.repeat(Math.max(8,cols-2))
 +lines.map((line,i)=>E+'['+(6+i)+';1H'+line).join('')
 +E+'[13;1H> '+E+'[15;1H? for shortcuts';
const records=()=>{const list=[];return{list,add:(kind,data)=>{list.push({seq:list.length+1,kind,...data});return list.length}}};
const plain=messages=>messages.map(m=>({key:m.key,kind:m.kind,text:m.text,screen:m.screen,cols:m.cols,lines:m.lines}));
async function play(build){const r=records(),cuts=[];build(r,(name)=>cuts.push({name,end:r.list.length}));const replay=new ArchiveReplay(),fresh=new ArchiveReplay(),snapshots=[];try{for(const cut of cuts){const messages=withoutRepeats(await replay.apply(r.list.slice(0,cut.end),()=>false));snapshots.push({name:cut.name,messages:plain(messages)})}const full=plain(withoutRepeats(await fresh.apply(r.list,()=>false)));return{records:r.list,snapshots,full}}finally{replay.dispose();fresh.dispose()}}
const auditFrame=lines=>E+'[H'+E+'[2J'+lines.map((line,i)=>E+'['+(i+1)+';1H'+line).join('');
const twoScreens=(before,after)=>play((r,cut)=>{r.add('start',{cols:100,rows:24});r.add('output',{data:E+'[?1049h'+auditFrame(before)});cut('before');r.add('input',{data:'Compare next result.'});r.add('output',{data:auditFrame(after)});cut('after')});
async function disposeDuringWrite(){const replay=new ArchiveReplay();let cancelled=false;const records=[{seq:1,kind:'start',cols:80,rows:24},{seq:2,kind:'output',data:'WARM_FRAME\r\n'}];try{await replay.apply(records,()=>false);const started=performance.now();const pending=replay.apply([...records,{seq:3,kind:'output',data:'x'.repeat(70000)}],()=>cancelled).then(value=>({settled:true,messages:plain(value)}),error=>({settled:true,error:String(error)}));await Promise.resolve();cancelled=true;replay.dispose();const outcome=await Promise.race([pending,new Promise(resolve=>setTimeout(()=>resolve({settled:false}),2000))]);if(!outcome.settled)return outcome;const fresh=await replay.apply([{seq:1,kind:'start',cols:40,rows:10},{seq:2,kind:'output',data:'REOPEN_AFTER_DISPOSE'}],()=>false);return{...outcome,elapsedMs:performance.now()-started,fresh:plain(fresh)}}finally{replay.dispose()}}
async function streamed(records,ends){const engine=new ArchiveReplay(),fresh=new ArchiveReplay();const snapshots=[];try{let cursor=0;for(const end of ends){const chunk=records.slice(cursor,end);const messages=withoutRepeats(await engine.append(chunk,()=>false));snapshots.push({end,messages:plain(messages)});cursor=end}return{snapshots,full:plain(withoutRepeats(await fresh.apply(records,()=>false)))}}finally{engine.dispose();fresh.dispose()}}
function prefix161(){const r=records();r.add('start',{cols:161,rows:48});r.add('output',{data:E+'[?1049h'+E+'[H'+E+'[2J'+E+'[1;1HOpenCode original conversation'});r.add('output',{data:E+'[5;2HLEFT_COLUMN_CONTEXT'});for(let n=4;n<=9;n++)r.add('output',{data:n===5?E+']0;PRIVATE_TITLE_ONLY\x07':E+'[0m'});r.add('output',{data:E+'[5;120H'+E+'[38;2;255;170;0mRIGHT_COLUMN_ORANGE'+E+'[0m'+E+'[42;1HBELOW_DEFAULT_VIEWPORT'});return r}
async function streamChecks(){
 const prefix=prefix161();const restored=await streamed(prefix.list,[2,9,10]);
 const tailEngine=new ArchiveReplay();let tailOnly;try{tailOnly=plain(withoutRepeats(await tailEngine.apply(prefix.list.slice(9),()=>false)))}finally{tailEngine.dispose()}
 const same=prefix161();same.add('output',{data:E+'[?1049l'+'SHELL_AFTER_EXIT\r\n'});
 const clear=prefix161();clear.add('output',{data:E+'[H'+E+'[2J'+E+'[?1049l'+'SHELL_AFTER_CLEAR_EXIT\r\n'});
 const split=prefix161();split.add('output',{data:E+'[?10'});split.add('output',{data:'49'});split.add('output',{data:'lSHELL_AFTER_SPLIT\r\n'});
 const redraw=records();redraw.add('start',{cols:100,rows:22});redraw.add('output',{data:E+'[?1049h'+full(100,['QUESTION_ALPHA','OLD_PROGRESS_ONE'])});redraw.add('output',{data:full(100,['QUESTION_ALPHA','OLD_PROGRESS_TWO'])});redraw.add('output',{data:full(100,['QUESTION_ALPHA','FINAL_REPLY_KEPT'])});redraw.add('output',{data:E+'[?1049l'+'SHELL_AFTER_REPAINTS\r\n'});
 const emptyAlt=records();emptyAlt.add('start',{cols:80,rows:24});emptyAlt.add('output',{data:E+'[?1049h'+E+'[2J'+E+'[H'+E+'[?1049l'+'ONLY_SHELL_TEXT\r\n'});
 const alternativeModes={};for(const mode of [47,1047]){const r=records();r.add('start',{cols:80,rows:24});r.add('output',{data:E+'[?'+mode+'h'+E+'[H'+'ALT_MODE_'+mode+E+'[?'+mode+'l'+'NORMAL_MODE_'+mode+'\r\n'});alternativeModes[mode]=await streamed(r.list,[1,2])}
 const budgetEngine=new ArchiveReplay(),budgetRecords=records();let budget;
 try{budgetRecords.add('start',{cols:80,rows:24});for(let n=0;n<250;n++){budgetRecords.add('input',{data:'Question '+n});budgetRecords.add('output',{data:'CLOSED_TURN_'+n+' '+('x'.repeat(1300))+'\r\n'})}budgetRecords.add('input',{data:'Keep the current response.'});const huge='CURRENT_OPEN_START'+('z'.repeat(70000))+'CURRENT_OPEN_END';budgetRecords.add('output',{data:huge});let messages=[];for(let index=0;index<budgetRecords.list.length;index+=50)messages=await budgetEngine.append(budgetRecords.list.slice(index,index+50),()=>false);const open=messages.find(m=>m.kind==='output'&&m.key===budgetRecords.list.at(-1).seq),closed=messages.filter(m=>m!==open);budget={total:messages.length,closed:closed.length,closedTextBytes:closed.reduce((n,m)=>n+m.text.length*2,0),closedSerializedBytes:JSON.stringify(closed).length*2,openComplete:open?.text===huge,openChars:open?.text.length,keptAncient:closed.some(m=>m.text.includes('CLOSED_TURN_0 ')),keptRecent:closed.some(m=>m.text.includes('CLOSED_TURN_249 '))}}finally{budgetEngine.dispose()}
 return{restored,tailOnly,sameRecordExit:await streamed(same.list,[9,10,11]),clearExit:await streamed(clear.list,[9,10,11]),splitExit:await streamed(split.list,[9,10,11,12,13]),redrawExit:await streamed(redraw.list,[2,3,4,5]),emptyAltExit:await streamed(emptyAlt.list,[1,2]),alternativeModes,budget};
}
window.__fixture={ready:true,disposeDuringWrite,streamChecks,run:async()=>({
 resize:await play((r,cut)=>{
  r.add('start',{cols:120,rows:20});r.add('output',{data:full(120)});cut('initial header and empty prompt');
  for(const [cols,rows]of [[46,18],[100,25],[64,20]]){r.add('resize',{cols,rows});r.add('output',{data:full(cols)});cut('redraw '+cols)}
  r.add('input',{data:'\r'});r.add('output',{data:E+'[13;3H'});cut('empty Enter');
  r.add('input',{data:E+'[A'});r.add('output',{data:full(64)});cut('cursor control');
  r.add('output',{data:E+'[H'+E+'[2J'});cut('temporarily cleared screen');
  r.add('output',{data:full(64)});cut('redraw after clear');
 }),
 turns:await play((r,cut)=>{
  r.add('start',{cols:100,rows:22});r.add('output',{data:E+'[?1049h'+full(100,['ANSWER_ALPHA: keep the earlier answer.'])});cut('first answer');
  r.add('input',{data:'Now tell me BETA.'});r.add('output',{data:full(100,['ANSWER_BETA: second distinct answer.'])});cut('second answer');
  r.add('resize',{cols:48,rows:20});r.add('output',{data:full(48,['ANSWER_BETA: second distinct answer.'])});cut('second answer resized');
  r.add('resize',{cols:90,rows:22});r.add('output',{data:full(90,['ANSWER_BETA: second distinct answer.'])});cut('second answer restored');
 }),
 alternate:await play((r,cut)=>{
  r.add('start',{cols:100,rows:22});r.add('output',{data:E+'[?1049h'+full(100,['WORK_STAGE_ONE'])});cut('stage one');
  r.add('output',{data:E+'[6;1H'+E+'[2K'+'WORK_STAGE_TWO'});cut('incremental stage two');
  r.add('resize',{cols:44,rows:20});r.add('output',{data:full(44,['WORK_FINISHED'])});cut('final redraw');
 }),
 flow:await play((r,cut)=>{
  r.add('start',{cols:72,rows:12});r.add('output',{data:'FIRST_FLOW_LINE\r\n'});r.add('input',{data:'Print the explanation.'});
  r.add('output',{data:'A long explanation keeps all of its words while terminal geometry changes from wide to narrow and back again.\r\n'});cut('long normal output');
  r.add('resize',{cols:28,rows:12});r.add('output',{data:'SECOND_FLOW_LINE\r\n'});cut('normal narrow output');
  r.add('resize',{cols:100,rows:15});r.add('output',{data:'Repeated legitimate sentence.\r\nRepeated legitimate sentence.\r\nFINAL_FLOW_LINE\r\n'});cut('normal restored output');
 }),
 numeric:await twoScreens([...Array.from({length:9},(_,i)=>'Unchanged line '+i),'Critical total: 10'],[...Array.from({length:9},(_,i)=>'Unchanged line '+i),'Critical total: 90']),
 style:await twoScreens([E+'[31mResult status'+E+'[0m'],[E+'[32mResult status'+E+'[0m']),
 multiplicity:await twoScreens(['same repeated line','same repeated line','tail'],['same repeated line','tail']),
 order:await twoScreens(['first line','second line'],['second line','first line']),
 empty:await play((r,cut)=>{r.add('start',{cols:80,rows:20});r.add('output',{data:E+'[2J'+E+'[H'});cut('blank first frame');r.add('resize',{cols:40,rows:20});r.add('input',{data:'\r'+E+'[A'});r.add('output',{data:E+'[13;3H'});cut('blank controls and resize')})
})};
`;
function check(name,ok,detail){results.checks.push({name,pass:!!ok,...(!ok?{detail}: {})});console.log((ok?'PASS ':baseline?'BASELINE FAIL ':'FAIL ')+name)}
const output=s=>s.messages.filter(m=>m.kind==='output'),input=s=>s.messages.filter(m=>m.kind==='input');
const joined=s=>s.messages.map(m=>m.text).join('\n');
const occurrences=(text,needle)=>text.split(needle).length-1;
async function main(){
 const bundle=await esbuild.build({stdin:{contents:entry,loader:'ts',resolveDir:repo,sourcefile:'transcript-replay-fixture.ts'},bundle:true,write:false,platform:'browser',format:'iife',define:{'process.env.NODE_ENV':'"development"'},logLevel:'silent',plugins:[{name:'isolated-parser-fixture',setup(build){
  build.onLoad({filter:/[\\/]transcript-replay\.ts$/},args=>sourceOverride?{contents:fs.readFileSync(sourceOverride,'utf8'),loader:'ts',resolveDir:path.dirname(args.path)}:undefined);
  build.onLoad({filter:/[\\/](settings-store|theme-store)\.ts$/},args=>({contents:'export const '+(args.path.endsWith('settings-store.ts')?'useSettingsStore':'useThemeStore')+'=()=>{throw Error("Unrelated app store was called by parser fixture")};',loader:'ts'}));
 }}]});
 const html='<!doctype html><meta charset="utf-8"><title>ArchiveReplay regression</title><script src="/fixture.js"></script>';
 fs.writeFileSync(path.join(artifact,'fixture.js'),bundle.outputFiles[0].contents);
 server=http.createServer((req,res)=>{res.setHeader('Content-Type',req.url==='/fixture.js'?'text/javascript':'text/html');res.end(req.url==='/fixture.js'?bundle.outputFiles[0].contents:html)});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const chrome=[process.env.CHROME_PATH,'C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Microsoft/Edge/Application/msedge.exe','/usr/bin/google-chrome','/usr/bin/chromium','/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(candidate=>candidate&&fs.existsSync(candidate));assert.ok(chrome,'Chrome/Edge available or set CHROME_PATH');
 const profile=path.join(artifact,'chrome');browser=spawn(chrome,['--headless=new','--remote-debugging-port=0','--user-data-dir='+profile,'--no-first-run','--disable-extensions','--disable-background-networking','--disable-sync','about:blank'],{windowsHide:true,stdio:'ignore'});
 let target,spawnError;browser.on('error',error=>{spawnError=error});for(let n=0;n<100;n++){if(spawnError)throw spawnError;try{const port=fs.readFileSync(path.join(profile,'DevToolsActivePort'),'utf8').split('\n')[0];target=(await(await fetch('http://127.0.0.1:'+port+'/json/list')).json()).find(t=>t.type==='page');if(target)break}catch{}await delay(80)}assert.ok(target);
 ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject});let sequence=0;const pending=new Map();ws.onmessage=event=>{const packet=JSON.parse(event.data);if(packet.id){const job=pending.get(packet.id);if(!job)return;pending.delete(packet.id);clearTimeout(job.timer);packet.error?job.reject(Error(packet.error.message)):job.resolve(packet.result)}else if(packet.method==='Runtime.exceptionThrown')results.errors.push(packet.params.exceptionDetails)};
 call=(method,params={})=>new Promise((resolve,reject)=>{const id=++sequence;const timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout '+method))},20000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}))});evaluate=async expression=>{const result=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(result.exceptionDetails)throw Error(result.exceptionDetails.exception?.description||result.exceptionDetails.text);return result.result?.value};
 await call('Runtime.enable');await call('Page.enable');await call('Page.navigate',{url:'http://127.0.0.1:'+server.address().port+'/'});let ready=false;for(let n=0;n<100;n++){if(await evaluate('!!window.__fixture?.ready')){ready=true;break}await delay(50)}assert.ok(ready,'Parser fixture ready');
 const scenarios=await evaluate('__fixture.run()');results.scenarios=scenarios;
 const resize=scenarios.resize.snapshots;
 for(const state of resize.filter(s=>s.name!=='temporarily cleared screen')){
  check('One continuously updated Claude screen: '+state.name,output(state).length===1&&output(state)[0].screen&&joined(state).includes('Claude Code - saved session'),state.messages);
 }
 check('Blank transient redraw never becomes an empty output card',resize.every(s=>output(s).every(m=>m.text.trim().length>0)),resize);
 check('Empty Enter and cursor controls create no conversation input',resize.every(s=>input(s).length===0));
 const turns=scenarios.turns.snapshots.at(-1),turnText=joined(turns);
 check('Distinct earlier conversation survives later screens and resizing',occurrences(turnText,'ANSWER_ALPHA: keep the earlier answer.')===1&&occurrences(turnText,'ANSWER_BETA: second distinct answer.')===1,turns.messages);
 check('Real submitted input is preserved once',input(turns).length===1&&input(turns)[0].text==='Now tell me BETA.',turns.messages);
 check('Each distinct conversation has one screen despite repeated resize',output(turns).length===2,turns.messages);
 const alternate=scenarios.alternate.snapshots;
 check('Full-screen incremental redraw updates one message',alternate.every(s=>output(s).length===1),alternate);
 check('Latest full-screen state replaces superseded progress',joined(alternate.at(-1)).includes('WORK_FINISHED')&&!/WORK_STAGE_(ONE|TWO)/.test(joined(alternate.at(-1))),alternate.at(-1));
 const flow=scenarios.flow.snapshots.at(-1),flowText=joined(flow);
 for(const line of ['FIRST_FLOW_LINE','SECOND_FLOW_LINE','FINAL_FLOW_LINE','A long explanation keeps all of its words while terminal geometry changes from wide to narrow and back again.'])check('Normal-flow resize preserves exactly one: '+line,occurrences(flowText,line)===1,flow.messages);
 check('Repeated legitimate normal output is not deduplicated',occurrences(flowText,'Repeated legitimate sentence.')===2,flow.messages);
 check('Normal-flow submitted input survives resize',input(flow).length===1&&input(flow)[0].text==='Print the explanation.',flow.messages);
 check('Normal-flow prose is not turned into terminal screen cards',output(flow).every(m=>!m.screen),flow.messages);
 check('Empty archive output/control frames produce no cards',scenarios.empty.snapshots.every(s=>s.messages.length===0),scenarios.empty.snapshots);
 for(const [name,scenario]of Object.entries(scenarios))check('Incremental tail equals full fresh replay: '+name,JSON.stringify(scenario.snapshots.at(-1).messages)===JSON.stringify(scenario.full),scenario);
 const numeric=scenarios.numeric.snapshots.at(-1);check('One changed critical number is never discarded by common-line similarity',output(numeric).length===2&&joined(numeric).includes('Critical total: 10')&&joined(numeric).includes('Critical total: 90'),numeric.messages);
 const style=scenarios.style.snapshots.at(-1);check('Style-only screen change keeps both meaningfully colored states',output(style).length===2,style.messages);
 const multiplicity=scenarios.multiplicity.snapshots.at(-1);check('Removing a repeated line preserves its previous multiplicity',output(multiplicity).length===2,multiplicity.messages);
 const order=scenarios.order.snapshots.at(-1);check('Reordered screen content is not mistaken for an identical screen',output(order).length===2,order.messages);
 if(!baseline){
  const stream=await evaluate('__fixture.streamChecks()');results.streaming=stream;
  const restored=stream.restored.snapshots.at(-1).messages,screen=restored.find(m=>m.kind==='output'&&m.screen),right=screen?.text.split('\n').find(line=>line.includes('RIGHT_COLUMN_ORANGE'));
  check('Prefix replay restores alternate mode, 161 columns and 48 rows for tail seq10',restored.length===1&&!!screen&&screen.text.includes('OpenCode original conversation')&&screen.text.includes('BELOW_DEFAULT_VIEWPORT')&&right?.indexOf('RIGHT_COLUMN_ORANGE')===119,restored);
  check('Right-hand tail column retains its actual VT RGB color',screen?.lines?.flat().some(run=>run.t.includes('RIGHT_COLUMN_ORANGE')&&run.f===0x1000000+0xffaa00),screen);
  check('Opaque OSC title is never copied into conversation text',!restored.some(m=>m.text.includes('PRIVATE_TITLE_ONLY')),restored);
  check('Tail without prefix demonstrates missing original screen context',!stream.tailOnly.some(m=>m.text.includes('OpenCode original conversation')),stream.tailOnly);
  for(const name of ['restored','sameRecordExit','clearExit','splitExit','redrawExit','emptyAltExit'])check('Sequential append chunks match full replay: '+name,JSON.stringify(stream[name].snapshots.at(-1).messages)===JSON.stringify(stream[name].full),stream[name]);
  for(const [name,shell]of [['sameRecordExit','SHELL_AFTER_EXIT'],['clearExit','SHELL_AFTER_CLEAR_EXIT'],['splitExit','SHELL_AFTER_SPLIT']]){const messages=stream[name].snapshots.at(-1).messages,finalScreens=messages.filter(m=>m.kind==='output'&&m.screen),flow=messages.filter(m=>m.kind==='output'&&!m.screen);check('Final OpenCode screen survives '+name,finalScreens.length===1&&finalScreens[0].text.includes('OpenCode original conversation')&&finalScreens[0].text.includes('RIGHT_COLUMN_ORANGE'),messages);check('Shell output stays separate after '+name,flow.length===1&&flow[0].text.includes(shell)&&!finalScreens.some(m=>m.text.includes(shell))&&!flow.some(m=>m.text.includes('PRIVATE_TITLE_ONLY')),messages)}
  const repaint=stream.redrawExit.snapshots.at(-1).messages,finalScreens=repaint.filter(m=>m.kind==='output'&&m.screen);
  check('Many alternate repaints retain one final conversation before exit',finalScreens.length===1&&finalScreens[0].text.includes('FINAL_REPLY_KEPT')&&finalScreens[0].text.includes('QUESTION_ALPHA')&&!repaint.some(m=>/OLD_PROGRESS_(ONE|TWO)/.test(m.text)),repaint);
  const blankExit=stream.emptyAltExit.snapshots.at(-1).messages;check('Exiting an empty alternate screen creates no empty card',blankExit.length===1&&!blankExit[0].screen&&blankExit[0].text==='ONLY_SHELL_TEXT',blankExit);
  for(const [mode,scenario]of Object.entries(stream.alternativeModes)){const messages=scenario.snapshots.at(-1).messages;check('Alternate mode '+mode+' preserves final screen and following shell',messages.filter(m=>m.screen).length===1&&messages.some(m=>m.screen&&m.text.includes('ALT_MODE_'+mode))&&messages.some(m=>!m.screen&&m.text.includes('NORMAL_MODE_'+mode)),messages)}
  check('Streaming a large prefix bounds closed messages and text',stream.budget.total<=200&&stream.budget.closed<=200&&stream.budget.closedTextBytes<=128*1024&&stream.budget.closedSerializedBytes<=128*1024&&!stream.budget.keptAncient,stream.budget);
  check('Bounded replay retains recent history and the complete current output',stream.budget.keptRecent&&stream.budget.openComplete&&stream.budget.openChars>70000,stream.budget);
 }
 if(!baseline){const disposed=await evaluate('__fixture.disposeDuringWrite()');results.disposal=disposed;check('Dispose/cancel during parser write settles without hanging',disposed.settled&&disposed.elapsedMs<2000,disposed);check('Disposed parser starts a fresh replay with no stale output',disposed.fresh?.length===1&&disposed.fresh[0].text==='REOPEN_AFTER_DISPOSE',disposed);}
 const failures=results.checks.filter(c=>!c.pass);if(baseline)assert.ok(failures.length>0,'Captured baseline must expose the bug');else assert.equal(failures.length,0,failures.map(c=>c.name).join('\n'));assert.deepEqual(results.errors,[],'No browser exceptions');
}
main().catch(error=>{results.errors.push(String(error.stack||error));console.error(error);process.exitCode=1}).finally(async()=>{if(call)try{await call('Browser.close')}catch{}if(ws)ws.close();if(browser){for(let n=0;n<40&&browser.exitCode===null;n++)await delay(100);if(browser.exitCode===null)browser.kill()}if(server)await new Promise(resolve=>server.close(resolve));fs.writeFileSync(path.join(artifact,'results.json'),JSON.stringify(results,null,2));console.log(JSON.stringify({checks:results.checks.length,failed:results.checks.filter(c=>!c.pass).length,errors:results.errors.length,baseline,artifact}))});
