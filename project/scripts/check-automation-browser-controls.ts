import assert from 'node:assert/strict';
import { registerAutomationBrowser, automationBrowserController, recoverAutomationBrowser } from '../src/renderer/lib/automation-browser-controller';
import { browserViewSnapshot, requireBrowserView, executeBrowser } from '../src/renderer/lib/automation-browser';
import { useBrowserStore } from '../src/renderer/components/browser/browser-store';

async function main() {
  const scope='row:automation-browser-fixture';
  const store=useBrowserStore.getState();store.hydrate(scope);store.setPanelMounted(true);store.setStatus('mounted');store.newTab('https://example.invalid/fixture');
  let recovered=0, owner=true;
  const old=registerAutomationBrowser(scope,{current:()=>owner,recover:()=>{recovered++;}});
  const first=browserViewSnapshot(scope);assert(first.controller);
  recoverAutomationBrowser(scope,first.controller);assert.equal(recovered,1);
  owner=false;assert.equal(automationBrowserController(scope),null);assert.throws(()=>recoverAutomationBrowser(scope,first.controller!));
  owner=true;
  const replacement=registerAutomationBrowser(scope,{current:()=>true,recover:()=>{recovered+=10;}});old();
  assert(automationBrowserController(scope));assert.throws(()=>requireBrowserView(scope,first.viewRevision));
  const current=browserViewSnapshot(scope);
  const context=(operation:string,input:any)=>({job:{operation,input,sessionId:'fixture',requestId:'read',rootPath:'D:/fixture',projectId:'fixture'},active:async()=>{},call:async()=>({pageRevision:'native-fixture',mounted:true}),signal:new AbortController().signal} as any);
  const snapshot:any=await executeBrowser(context('browser_page_snapshot',{scope}));assert.equal(snapshot.page.pageRevision,'native-fixture');
  await executeBrowser(context('browser_fullscreen',{scope,expectedViewRevision:current.viewRevision,fullscreen:true}));assert.equal(useBrowserStore.getState().fullscreen,true);assert.throws(()=>requireBrowserView(scope,current.viewRevision));
  const next=browserViewSnapshot(scope);await executeBrowser(context('browser_recover',{scope,expectedViewRevision:next.viewRevision}));assert.equal(recovered,11);
  useBrowserStore.getState().navigateActive('https://example.invalid/changed');assert.throws(()=>requireBrowserView(scope,next.viewRevision));
  await assert.rejects(executeBrowser(context('browser_fullscreen',{scope:'row:other',expectedViewRevision:next.viewRevision,fullscreen:false})));
  replacement();assert.equal(automationBrowserController(scope),null);
  console.log('PASS browser automation controls: controller ownership, stale tab/view revisions, fullscreen store, recovery callback, and workspace isolation.');
}
void main().catch(error=>{console.error(error);process.exitCode=1;});
