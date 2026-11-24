const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { spawnSync } = require('node:child_process');
const esbuild = require('esbuild');
const repo = path.resolve(__dirname, '..');
const artifact = fs.mkdtempSync(path.join(os.tmpdir(), 'spale-wizard-reorder-'));
let server;

async function main() {
  assert(process.env.SPALE_BUS_HELPER, 'Run inside SpaleStudio with the workspace Browser helper.');
  const bundle = await esbuild.build({
    stdin: { resolveDir: repo, loader: 'tsx', contents: `
      import React from 'react'; import { createRoot } from 'react-dom/client'; import { flushSync } from 'react-dom';
      import { SwarmWizard } from './src/renderer/components/swarm/SwarmWizard';
      import { saveSwarmDraft, loadSwarmDraft, clearSwarmDraft } from './src/renderer/lib/swarm-wizard-drafts';
      const f = window.f = { calls: [], key: 'reorder-fixture', project: 'reorder-project' };
      window.spalestudio = {
        pickerListFolders: async () => ({ok:true,folders:[]}), getHomePath: async () => 'C:/Users/fixture',
        resourceSnapshot: async () => ({settings:{maxLogicalAgents:100}}), fsSearch: async () => [], fsReadDirectory: async () => [],
      };
      f.slots = ['coordinator','builder','builder','reviewer','verifier','scout'].map((role,i) => ({
        id:'slot-'+(i+1),role,agentType:i%2?'claude':'codex',autoApprove:false,model:'model-'+i,effort:'high',
      }));
      f.seed = () => ({step:'agents',name:'',goal:'Fixture mission',root:'F:/fixture/SpaleStudio',folderSelected:true,
        slots:f.slots,files:[],skills:[],customSkills:[],skillOverrides:{},preset:null,expanded:null});
      let root;
      f.mount = seed => {
        if(root) flushSync(() => root.unmount());
        if(seed === null) clearSwarmDraft(f.key,f.project);
        else if(seed) saveSwarmDraft(f.key,1,f.project,seed);
        root=createRoot(document.getElementById('root'));
        root.render(<SwarmWizard draftKey={f.key} onCreateSwarm={request=>f.calls.push(request)} />);
      };
      f.draft = () => loadSwarmDraft(f.key,1,f.project);
      f.order = () => [...document.querySelectorAll('.ssw-agent')].map(el=>el.dataset.slotId);
      f.input = (selector,value) => { const el=document.querySelector(selector); const proto=el.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto,'value').set.call(el,value); el.dispatchEvent(new Event('input',{bubbles:true})); };
      f.drag = (id,y,drop=true) => {
        const head=document.querySelector('[data-slot-id="'+id+'"] .ssw-agent-head'),list=document.querySelector('.ssw-agents');
        const r=head.getBoundingClientRect(),dataTransfer=new DataTransfer();
        const fire=(el,type,x,cy)=>el.dispatchEvent(new DragEvent(type,{bubbles:true,cancelable:true,dataTransfer,clientX:x,clientY:cy}));
        head.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));fire(head,'dragstart',r.x+80,r.y+20);
        fire(list,'dragover',r.x+80,y);
        if(drop){fire(list,'drop',r.x+80,y);fire(head,'dragend',r.x+80,y);}
        else f.end=()=>fire(head,'dragend',r.x+80,y);
      };
      f.mount(f.seed());
    ` },
    bundle: true, write: false, outdir: path.join(repo, '.check-out'), platform: 'browser', format: 'iife', define: { 'process.env.NODE_ENV': '"development"' },
    loader: { '.woff2': 'dataurl', '.woff': 'dataurl', '.ttf': 'dataurl', '.png': 'dataurl', '.svg': 'dataurl', '.jpg': 'dataurl', '.webp': 'dataurl' },
    plugins: [{ name: 'fixture-services', setup(build) {
      build.onLoad({ filter: /[\\/]stores[\\/](project|file-explorer|resource|stage)-store\.ts$/ }, args => {
        const name = path.basename(args.path);
        const store = state => `((s)=>Object.assign(fn=>fn?fn(s):s,{getState:()=>s,setState:()=>{},subscribe:()=>()=>{}}))(${state})`;
        const own = name === 'project-store.ts' ? { useProjectStore: store(`{currentProject:{metadata:{id:'reorder-project'}}}`) }
          : name === 'file-explorer-store.ts' ? { useFileExplorerStore: store(`{rootPath:'F:/fixture/SpaleStudio'}`) }
          : name === 'resource-store.ts' ? { useResourceStore: store(`{snapshot:{settings:{maxLogicalAgents:100}}}`) }
          : { useStageStore: store(`{setStage:()=>{}}`), stepStage: `label=>label` };
        const names = new Set(Object.keys(own));
        for (const m of fs.readFileSync(args.path, 'utf8').matchAll(/^export\s+(?:const|let|var|function|async function|class)\s+([A-Za-z0-9_$]+)/gm)) names.add(m[1]);
        return { contents: [...names].map(n => `export const ${n}=${own[n] ?? '()=>undefined'};`).join(''), loader: 'ts' };
      });
      build.onLoad({ filter: /[\\/]lib[\\/]cli-names\.ts$/ }, () => ({ contents: `export const useCliNames=()=>({});export const cliDisplayName=id=>id;`, loader: 'ts' }));
      build.onLoad({ filter: /[\\/]FolderPicker\.tsx$/ }, () => ({ contents: `export const pickFolder=async()=> 'F:/fixture/SpaleStudio';`, loader: 'ts' }));
      build.onLoad({ filter: /[\\/]CliChoiceField\.tsx$/ }, () => ({ contents: `import React from 'react';export const CliChoiceField=({kind,value,onChange})=><label className="ssw-picker" style={{minWidth:0}}>{kind}<input style={{width:'100%',minWidth:0}} aria-label={kind} value={value||''} onChange={e=>onChange(e.target.value)}/></label>;`, loader: 'tsx' }));
      build.onLoad({ filter: /[\\/]swarm[\\/]mailbox\.ts$/ }, () => ({ contents: `export const rebindKnowledgeSources=async(root,files)=>files;`, loader: 'ts' }));
    } }],
  });
  const css = ['tokens','themes','motion','global','components','primitives'].map(name => fs.readFileSync(path.join(repo,'src/renderer/styles',name+'.css'),'utf8')).join('\n')
    + '\n' + bundle.outputFiles.filter(file => file.path.endsWith('.css')).map(file => file.text).join('\n');
  const route = '/wizard-'+Date.now();
  let complete;
  const result = new Promise(resolve => { complete = resolve; });
  const script = bundle.outputFiles.find(file => file.path.endsWith('.js')).text + '\n(' + verifyPage.toString() + ')(' + JSON.stringify(route+'/result') + ');';
  const html = `<!doctype html><html data-theme="graphite"><head><meta charset="utf-8"><style>${css}\nhtml,body,#root{height:100%;margin:0}.ssw-root{height:100%}</style></head><body><div id="root"></div><script src="${route}/app.js"></script></body></html>`;
  server = http.createServer((req,res) => {
    if(req.url===route){console.log('Workspace Browser loaded fixture');res.setHeader('Content-Type','text/html');res.end(html);}
    else if(req.url===route+'/app.js'){res.setHeader('Content-Type','application/javascript');res.end(script);}
    else if(req.url===route+'/progress' && req.method==='POST'){
      let body='';req.on('data',chunk=>{body+=chunk;if(body.length>4096)req.destroy();});
      req.on('end',()=>{console.log(body);res.end('ok');});
    }
    else if(req.url===route+'/result' && req.method==='POST'){
      let body='';req.on('data',chunk=>{body+=chunk;if(body.length>32768)req.destroy();});
      req.on('end',()=>{try{complete(JSON.parse(body));res.end('ok');}catch{res.statusCode=400;res.end();}});
    }
    else {res.statusCode=404;res.end();}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const url='http://127.0.0.1:'+server.address().port+route;
  const opened=spawnSync(process.execPath,[process.env.SPALE_BUS_HELPER,'browser',url],{windowsHide:true,encoding:'utf8',timeout:20000});
  assert.equal(opened.status,0,'Workspace Browser helper must accept the preview');
  let timeout;
  const outcome=await Promise.race([result,new Promise((_,reject)=>{timeout=setTimeout(()=>reject(Error('The workspace Browser did not return test results.')),45000);})]).finally(()=>clearTimeout(timeout));
  fs.writeFileSync(path.join(artifact,'result.json'),JSON.stringify(outcome,null,2));
  console.log('Evidence: '+artifact);
  assert.deepEqual(outcome.errors,[],'Browser test failures');
  console.log(outcome.checks.length+' checks passed. Evidence: '+artifact);
}

async function verifyPage(resultUrl) {
  const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const checks=[],errors=[];
  window.addEventListener('error',event=>errors.push(event.message));
  window.addEventListener('unhandledrejection',event=>errors.push(String(event.reason)));
  const evaluate=async expression=>(0,eval)(expression);
  const until=async expression=>{for(let i=0;i<80;i++){if(await evaluate(expression))return;await pause(100);}throw Error('Timed out: '+expression+' '+errors.join('\n'));};
  const progress=message=>fetch(resultUrl.replace(/result$/,'progress'),{method:'POST',body:message});
  const check=async(name,expression)=>{if(await evaluate(expression)!==true)throw Error(name);checks.push(name);await progress('PASS '+name);};
  const click=async selector=>{await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);await pause(150);};
  try {
  await progress('Fixture running');
  await until(`window.f && f.order().length===6 && !document.querySelector('.ssw-foot .ssw-launch').disabled`);
  await pause(350);
  await check('Cards expose drag handles and preserve a normal click',`document.querySelectorAll('.ssw-agent-head[draggable="true"]').length===6`);
  await click('[data-slot-id="slot-2"] .ssw-agent-head');
  await check('A normal click opens the chosen card',`document.querySelector('[data-slot-id="slot-2"]').classList.contains('is-open')`);
  await evaluate(`f.drag('slot-1',document.querySelector('[data-slot-id="slot-3"]').getBoundingClientRect().bottom-2)`);await pause(350);
  await check('Dragging downward moves the full card without opening it',`f.order().join(',')==='slot-2,slot-3,slot-1,slot-4,slot-5,slot-6' && !document.querySelector('[data-slot-id="slot-1"]').classList.contains('is-open')`);
  await check('An expanded card and all model settings follow the same agent',`document.querySelector('[data-slot-id="slot-2"]').classList.contains('is-open') && f.draft().expanded===0 && f.draft().slots.every(s=>s.model==='model-'+(Number(s.id.slice(5))-1))`);
  await evaluate(`f.drag('slot-6',document.querySelector('.ssw-agents').getBoundingClientRect().top+2)`);await pause(350);
  await check('Dragging upward reaches the first position',`f.order()[0]==='slot-6' && f.draft().slots[0].id==='slot-6'`);
  await check('Internal card drags never enter the context-file drop flow',`!document.querySelector('.ssw-drop-veil') && f.draft().files.length===0 && f.calls.length===0`);
  await evaluate(`window.beforeCancel=f.order().join(',');f.drag('slot-3',document.querySelector('.ssw-agents').getBoundingClientRect().bottom-3,false);window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));f.end()`);await pause(100);
  await check('Escape cancels without changing order or leaving drag markers',`f.order().join(',')===beforeCancel && !document.querySelector('.is-dragging,[data-drop-edge],.is-reordering')`);
  await evaluate(`document.querySelector('[data-slot-id="slot-6"] .ssw-agent-head').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',altKey:true,bubbles:true,cancelable:true}))`);await pause(350);
  await check('Alt+ArrowDown reorders and keeps keyboard focus on the moved card',`f.order()[1]==='slot-6' && document.activeElement.closest('.ssw-agent')?.dataset.slotId==='slot-6'`);
  await check('Cards fit the roster width',`[...document.querySelectorAll('.ssw-agent')].every(card=>card.scrollWidth<=card.clientWidth+2)`);
  await evaluate(`window.savedOrder=f.order().join(',');f.mount()`);await pause(400);
  await check('Draft restore keeps card order and the open card',`f.order().join(',')===savedOrder && document.querySelector('[data-slot-id="slot-2"]').classList.contains('is-open')`);
  await evaluate(`document.documentElement.dataset.theme='graphite';f.mount(null)`);await pause(250);
  await click('.ssw-dir-browse');
  await until('!document.querySelector(".ssw-brief textarea").disabled');
  await evaluate(`f.input('.ssw-brief textarea','Test a new swarm')`);await pause(200);
  await click('.ssw-foot .ssw-launch');await click('.ssw-foot .ssw-launch');await click('.ssw-foot .ssw-launch');
  await until('!!document.querySelector(".ssw-name")');
  await check('Choosing SpaleStudio as the folder leaves the new name empty',`document.querySelector('.ssw-name').value==='' && document.querySelector('.ssw-name').placeholder==='e.g. auth-refactor'`);
  await evaluate(`f.input('.ssw-name','Custom team')`);await pause(350);await evaluate(`f.mount()`);await pause(300);
  await check('A name the user typed survives draft restore',`document.querySelector('.ssw-name').value==='Custom team'`);
  await evaluate(`f.input('.ssw-name','')`);await pause(150);await click('.ssw-foot .ssw-launch');
  await check('Leaving the name blank still auto-names only at launch',`f.calls.length===1 && f.calls[0].name==='SpaleStudio'`);
  } catch(error) {errors.push(error.stack||String(error));}
  await fetch(resultUrl,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({checks,errors})});
}
main().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>server?.close());
