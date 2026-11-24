const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), http = require('node:http');
const repo = path.resolve(__dirname, '..');
const output = fs.mkdtempSync(path.join(os.tmpdir(), 'spale-setup-selection-'));
const entry = `import React from 'react'; import {createRoot} from 'react-dom/client';
import {SetupWizard} from '/src/renderer/components/modals/SetupWizard.tsx';
import {HOOK_ADDONS,HOOK_BUNDLE_REVISION} from '/src/shared/addons.ts';
import {setupCatalog} from '/src/shared/setup-plan.ts';
import '/src/renderer/styles/tokens.css'; import '/src/renderer/styles/themes.css';
import '/src/renderer/styles/global.css'; import '/src/renderer/styles/components.css'; import '/src/renderer/styles/primitives.css';
const catalog=setupCatalog('win32'), missing=new Set(['cli:opencode']);
const states=Object.fromEntries(HOOK_ADDONS.map(row=>[row.id,['claude','codex','opencode','antigravity'].includes(row.id)?'missing':'current']));
const calls=[];
const log=message=>{calls.push(message);document.getElementById('log').textContent=calls.join(' → ')};
const status=()=>({schema:1,bundleRevision:HOOK_BUNDLE_REVISION,available:true,nodeAvailable:true,listener:{listening:true},providers:HOOK_ADDONS.map(row=>({...row,capabilities:[...row.capabilities],cliAvailable:!missing.has('cli:'+row.id),configuration:states[row.id],state:missing.has('cli:'+row.id)?'provider-missing':states[row.id]}))});
window.spalestudio={setupDetect:async()=>({platform:'win32',online:true,detected:catalog.map(row=>({id:row.id,installed:!missing.has(row.id),status:missing.has(row.id)?'missing':'installed'})),locations:{androidSdk:'C:/fixture/sdk'},pathProblems:[]}),setupMarkShown:async()=>{},onSetupProgress:()=>()=>{},setupCancel:async()=>{},
setupRun:async ids=>{log('tools: '+ids.join(','));for(const id of ids)missing.delete(id);return{outcomes:ids.map(id=>({id,name:catalog.find(row=>row.id===id)?.name||id,ok:true}))}},
addonsHooksStatus:async()=>status(),addonsHooksInstall:async id=>{log('hook: '+id);if(!missing.has('cli:'+id))states[id]='current';return{ok:!missing.has('cli:'+id)}},addonsHooksUninstall:async id=>{log('remove: '+id);states[id]='missing';return{ok:true}},browserSetVisible:async()=>{},clipboardWriteText:async()=>{}};
createRoot(document.getElementById('root')).render(<SetupWizard firstRun onClose={()=>log('closed')}/>);`;
async function main(){
  await require('esbuild').build({stdin:{contents:entry.replaceAll('/src/',repo.replaceAll('\\','/')+'/src/'),resolveDir:repo,sourcefile:'setup-selection-fixture.tsx',loader:'tsx'},outdir:output,entryNames:'fixture',bundle:true,format:'esm',platform:'browser',target:'chrome120',jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},plugins:[{
    name:'mock-installer',setup(build){
      build.onResolve({filter:/\/run-setup-tools$/},()=>({path:'mock-installer',namespace:'fixture'}));
      build.onLoad({filter:/.*/,namespace:'fixture'},()=>({resolveDir:repo,contents:`import {runSetupToolSequence} from './src/shared/setup-runner';
        export const runSetupTools=(items,options)=>runSetupToolSequence(items,{...options,installCli:async cli=>{const result=await window.spalestudio.setupRun(['cli:'+cli.id]);if(!result.outcomes[0]?.ok)throw Error('Fixture CLI failed')},installNative:async id=>{const result=await window.spalestudio.setupRun([id]);return{success:result.outcomes[0]?.ok===true}}});`}));
    }
  }]});
  const server=http.createServer((req,res)=>{
    const url=new URL(req.url,'http://localhost');
    if(url.pathname==='/'){res.setHeader('Content-Type','text/html; charset=utf-8');res.end('<!doctype html><html data-theme="dark"><head><meta charset="utf-8"><title>Setup selection fixture</title><link rel="stylesheet" href="/fixture.css"></head><body><div id="root"></div><output id="log" style="position:fixed;bottom:4px;left:8px;z-index:99999;font:12px monospace;color:white;background:black">Local fixture · no native installation</output><script type="module" src="/fixture.js"></script></body></html>');return;}
    const file=path.resolve(output,'.'+url.pathname);
    if(!file.startsWith(output+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile()){res.writeHead(404);res.end();return;}
    res.setHeader('Content-Type',file.endsWith('.css')?'text/css':'application/javascript');fs.createReadStream(file).pipe(res);
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(5282,'127.0.0.1',resolve)});
  console.log('Setup selection fixture: http://127.0.0.1:5282/');
  await new Promise(resolve=>{process.once('SIGINT',resolve);process.once('SIGTERM',resolve)});
  await new Promise(resolve=>server.close(resolve));
}
main().catch(error=>{console.error(error);process.exitCode=1});
