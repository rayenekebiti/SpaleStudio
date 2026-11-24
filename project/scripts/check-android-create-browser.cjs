const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {spawn,execFileSync}=require('node:child_process');
const repo=path.resolve(__dirname,'..'),artifact=fs.mkdtempSync(path.join(os.tmpdir(),'spale-avd-create-'));
const baseline=process.argv.includes('--baseline');
const launchMode=process.argv.includes('--launch');
const stopMode=process.argv.includes('--stop');
const offlineStopMode=process.argv.includes('--stop-no-adb');
const reconcileMode=process.argv.includes('--stop-reconcile');
const eventsMode=process.argv.includes('--events');
const fallbackMode=process.argv.includes('--stop-fallback');
const ownersMode=process.argv.includes('--owners');
const emulatorOwnersMode=process.argv.includes('--emulator-owners');
const sidebarWheelMode=process.argv.includes('--sidebar-wheel');
const sidebarToolsMode=process.argv.includes('--sidebar-tools')||sidebarWheelMode;
const rightPanelMode=process.argv.includes('--right-panel')||ownersMode||emulatorOwnersMode||sidebarToolsMode;
const chrome=process.env.CHROME_PATH||['C:/Program Files/Google/Chrome/Application/chrome.exe','C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find(fs.existsSync);
if(!chrome)throw Error('Chromium not installed');
const delay=ms=>new Promise(r=>setTimeout(r,ms));
let server,browser,client;const results={checks:[],errors:[],artifact,baseline};
const ts=require('typescript');
let sidebarToolsSource='';
if(sidebarToolsMode){
 const items=ts.createSourceFile('items.ts',fs.readFileSync(path.join(repo,'src/renderer/components/layout/open-items.ts'),'utf8'),ts.ScriptTarget.Latest,true);
 const fn=items.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='openItemsFor');assert(fn);
 const sidebar=ts.createSourceFile('Sidebar.tsx',fs.readFileSync(path.join(repo,'src/renderer/components/layout/Sidebar.tsx'),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX);
 let mark;const subscriptions=[];
 (function visit(n){
  if(ts.isJsxElement(n)&&n.openingElement.getText(sidebar).includes('className={`sb-sub-mark'))mark=n.getText(sidebar);
  if(ts.isExpressionStatement(n)&&/^useRightPanelStore\(/.test(n.getText(sidebar)))subscriptions.push(n.getText(sidebar));
  ts.forEachChild(n,visit);
 })(sidebar);assert(mark);assert(subscriptions.length>=3);
 sidebarToolsSource=ts.transpileModule(`
 const{RightPanelViewIcon}=await import('/components/right-panel/RightPanelTabs.tsx');
 const{RIGHT_PANEL_VIEW_LABELS}=await import('/components/right-panel/right-panel-store.ts');
 const rowSwarmWorkspaceId=()=>null,rowHoldsCurrentGrid=()=>false,rowIsElsewhere=()=>false,workspaceTerminals=()=>[],hostLabel=url=>url;
 const OpenMark=()=>React.createElement('span',null,'Page'),KindMark=()=>null,RoleMark=()=>null,roleColor=()=>'';
 ${fn.getText(items).replace(/^export /,'')}
 function SidebarChildrenFixture(){${subscriptions.join('\n')}
  const entries=f.rows(s=>s.entries);
  f.items=entry=>openItemsFor({entry,currentWorkspaceId:null,focusTarget:{what:'none'},threads:null,dockedTools:[],browserWorkspaceId:'row:row-a',activeBrowserTabId:'kept-page',browserTabs:[{id:'kept-page',url:'https://fixture.example/',title:'Kept page'}]});
  return <div className="fixture-sidebar">{entries.map(entry=><section key={entry.key} data-row={entry.key}><b>{entry.name}</b>{f.items(entry).map(it=><div key={it.id} className="fixture-child" data-child={it.id} data-tool={'rightPanel' in it.mark?it.mark.rightPanel:it.browser&&it.active?'browser':undefined}>{${mark}}<span>{it.label}</span></div>)}</section>)}</div>;
 }
 `,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText;
}
const html=`<!doctype html><html data-theme="graphite"><head><meta charset="utf-8"><style>html,body,#root{height:100%;margin:0}#root{display:flex;width:100%;background:#111}</style></head><body><div id="root"></div><script type="module">
import React from 'react';import{createRoot}from'react-dom/client';
import '/styles/tokens.css';import '/styles/themes.css';import '/styles/global.css';import '/styles/components.css';
localStorage.setItem('adp_activeTab','devices');
const f=window.__fixture={launchMode:${launchMode||emulatorOwnersMode||reconcileMode||offlineStopMode},avds:${launchMode || stopMode || offlineStopMode ? '[{name:"Galaxy_Nexus_API_37"}]' : '[]'},devices:[{id:'phone',name:'Existing phone',type:'physical',status:'online'}],avdCalls:0,creates:[],launches:0,mirrorStarts:[],crashes:new Set(),framesIn:new Set(),statesIn:new Set(),timeOffset:0};
if(f.launchMode){const now=Date.now.bind(Date);Date.now=()=>now()+f.timeOffset;const timer=window.setTimeout;window.setTimeout=(fn,ms,...args)=>timer(fn,ms===2500?20:ms,...args);}
f.png=async(session)=>{const c=document.createElement('canvas');c.width=160;c.height=320;c.getContext('2d').fillRect(0,0,160,320);const blob=await new Promise(r=>c.toBlob(r));const bytes=new Uint8Array(await blob.arrayBuffer());for(const cb of f.framesIn)cb(bytes,{sessionId:session,provider:'emulator',pipeline:'png'});};
f.frames=async()=>{for(let i=0;i<4;i++)await new Promise(requestAnimationFrame);};
window.spalestudio={nativeNotify:()=>{},
 androidDetectToolchain:async()=>({ready:true}),androidListDevices:async()=>{if(f.deviceGate){const gate=f.deviceGate;f.deviceGate=null;return await gate;}if(f.deviceFailure)throw Error('ADB unavailable');return f.devices;},
 androidListAvds:async()=>{f.avdCalls++;if(f.avdGate){const gate=f.avdGate;f.avdGate=null;return await gate;}return f.avdFailure?{error:'Emulator discovery failed'}:[...f.avds];},
 androidCreateAvd:async(options)=>{f.creates.push(options);if(f.createGate)await f.createGate;if(f.createFailure)return{success:false,error:'AVD command exited 7'};if(!f.omitCreated)f.avds.push({name:options.name,device:'Pixel 8',path:'fixture',target:'Android 35',apiLevel:'35'});return{success:true};},
 androidLaunchEmulator:async()=>{f.launches++;if(!f.launchMode)throw Error('No fixture may launch an emulator');if(f.launchGate)await f.launchGate;return{success:true,...(f.nextLaunchId?{launchId:f.nextLaunchId}:{})};},
 androidKillEmulator:async target=>{if(!target||typeof target.deviceId!=="string"||typeof target.expectedAvdName!=="string")throw Error("Unscoped shutdown");f.stops=(f.stops||[]);f.stops.push(target);if(f.stopGate)await f.stopGate;if(f.stopThrow)throw Error('Native stop disconnected');const result=f.stopResult||{success:true};if(result.success)f.devices=f.devices.filter(d=>d.id!==target.deviceId);return result;},
 androidEmulatorLaunchStatus:async target=>{(f.launchStatusCalls||=[]).push(target);const state=f.statusGate&&(!f.statusAfterKill||f.stops?.length)?await f.statusGate:(f.launchState||'running');return{avdName:target.avdName,launchId:target.launchId,state};},
 androidGetEmulatorLaunchDiagnostics:async avdName=>({avdName,detail:'Fixture boot detail'}),
 androidGetDeviceScreenSize:async()=>({width:160,height:320}),
 androidStartStreamMirror:async(id,config)=>{f.mirrorStarts.push(id);await f.png(config.sessionId);return{success:true,provider:'emulator'};},
 androidStopStreamMirror:async(id,sessionId)=>{(f.mirrorStops||=[]).push({id,sessionId});return{success:true}},onAndroidStreamFrame:cb=>{f.framesIn.add(cb);return()=>f.framesIn.delete(cb);},onAndroidStreamState:cb=>{f.statesIn.add(cb);return()=>f.statesIn.delete(cb);},
 androidDeviceTouch:async()=>({success:true}),androidPreviewFault:async()=>({success:true}),androidPreviewReport:async()=>({success:true}),androidDebug:async()=>({}),
 androidListDeviceProfiles:async()=>[{id:'pixel_8',name:'Pixel 8',category:'phone'}],
 androidListSystemImages:async()=>[{id:'system-images;android-35;google_apis;x86_64',arch:'x86_64',variant:'google_apis',apiLevel:'35',installed:true}],
 androidGetHostArch:async()=>({compatibleArchs:['x86_64'],label:'Intel/AMD',emulatorArch:'x86_64'}),
 onAndroidEmulatorCrash:cb=>{f.crashes.add(cb);return()=>f.crashes.delete(cb);},onAndroidInstallProgress:()=>()=>{}
};
if(${ownersMode}){
 f.files={'D:/a/file.txt':'Original A','D:/b/file.txt':'Original B'};f.reads=[];f.writes=[];f.watchIds=new Map();f.watchSeq=0;f.fsEvents=new Set();
 Object.assign(window.spalestudio,{fsStat:async path=>({exists:true,isDirectory:!path.endsWith('.txt'),size:100,modifiedAt:1}),fsReadFile:async path=>{f.reads.push(path);return{content:f.files[path]||'',isBinary:false}},fsReadDirectory:async()=>[],fsWriteFile:async(path,text)=>{f.writes.push({path,text});if(f.writeFailure)return{success:false,error:'Write rejected'};f.files[path]=text;return{success:true}},
 fsWatchTree:async root=>{const watchId='watch-'+(++f.watchSeq);f.watchIds.set(watchId,root);return{watchId}},fsWatchTreeDirs:async()=>({success:true}),fsUnwatchTree:async id=>{f.watchIds.delete(id);return{success:true}},onFsTreeChange:cb=>{f.fsEvents.add(cb);return()=>f.fsEvents.delete(cb)},onFsTreeFile:()=>()=>{},onClaudeHookEvent:()=>()=>{},gitDiscoverRepositories:async root=>[{isRepository:true,repoRoot:root,branch:'main',head:'abc'}],gitGetStatus:async root=>({repoRoot:root,branch:'main',files:[],warnings:[],upstream:'origin/main'}),gitGetBranches:async()=>[],gitGetRecentLog:async()=>[],clipboardWriteText:()=>{},showConfirmDialog:async()=>false});
}
const{useAndroidStore}=await import('/stores/android-store.ts');f.store=useAndroidStore;
f.seedAndroid=patch=>{const s=f.store.getState(),key=s.activeOwnerScope??'legacy',fields={};for(const name of ['selectedDeviceId','previewManuallyStopped','emulatorBoot','emulatorStopError'])if(name in patch)fields[name]=patch[name];f.store.setState({...patch,...(s.emulatorOwnerStates?{emulatorOwnerStates:{...s.emulatorOwnerStates,[key]:{...s.emulatorOwnerStates[key],...fields}}}:{})});};
const{AndroidPreviewPanel}=await import('/components/android/AndroidPreviewPanel.tsx');
f.root=createRoot(document.getElementById('root'));
if(${rightPanelMode}){
 const{Model}=await import('flexlayout-react');f.model=Model.fromJson({global:{},borders:[],layout:{type:'row',children:[{type:'tabset',children:[{type:'tab',id:'legacy-emulator',component:'android-preview',name:'Android'},{type:'tab',id:'keep-board',component:'spale-board',name:'Board'}]}]}});
 const{useOpenWorkspacesStore,parseRows}=await import('/stores/open-workspaces-store.ts');f.rows=useOpenWorkspacesStore;f.parseRows=parseRows;f.rows.setState({activeKey:'row-a',entries:[{key:'row-a',kind:'board',name:'Board',contents:['board'],renamed:false},{key:'legacy',kind:'emulator',name:'SpaleEmulator',contents:['emulator'],renamed:false},{key:'mixed',kind:'memory',name:'My notes',contents:['memory','emulator'],renamed:true}]});
 const{useRightPanelStore}=await import('/components/right-panel/right-panel-store.ts');f.right=useRightPanelStore;f.right.getState().setCollapsed(false);f.right.getState().setWidth(480);
 const{RightPanel}=await import('/components/right-panel/RightPanel.tsx');f.RightPanel=RightPanel;
 ${sidebarToolsSource}
 if(${sidebarToolsMode}){
   f.sidebarHost=document.createElement('aside');f.sidebarHost.style.cssText='width:240px;flex-shrink:0;color:var(--text-primary);padding:16px;font:13px sans-serif';document.body.insertBefore(f.sidebarHost,document.getElementById('root'));document.body.style.display='flex';
   f.sidebarRoot=createRoot(f.sidebarHost);f.sidebarRoot.render(React.createElement(SidebarChildrenFixture));
 }
 f.root.render(React.createElement(RightPanel));
}else f.root.render(React.createElement(AndroidPreviewPanel));
if(${eventsMode}){const{NotificationContainer}=await import('/components/common/NotificationToast.tsx');const{useNotificationStore}=await import('/stores/notification-store.ts');f.notifications=useNotificationStore;const{wireEmulatorNotifications}=await import('/lib/notify/sources/emulator.ts');f.releaseNotifications=wireEmulatorNotifications();const host=document.createElement('div');document.body.append(host);f.notificationRoot=createRoot(host);f.notificationRoot.render(React.createElement(NotificationContainer));}

</script></body></html>`;
const stubs={
 '/stores/notification-store.ts':'export const nativeNotifyUnlessMuted=()=>{};',
 '/stores/file-explorer-store.ts':"import{create}from'zustand';export const useFileExplorerStore=create(()=>({rootPath:null}));",
 '/stores/settings-store.ts':"import{create}from'zustand';export const useSettingsStore=create(()=>({settings:{privacy:{analytics:false},shortcuts:[]}}));",
 '/stores/runner-store.ts':"import{create}from'zustand';export const useRunnerStore=create(()=>({}));",
 '/lib/i18n.ts':"export const useT=()=>key=>key;",
 '/components/common/FolderPicker.tsx':"export const pickFolder=async()=>null;"
};
for(const name of ['XmlLayoutRenderer','BuildConfigModal','BuildProgressPanel','DevicePickerModal','LiveDeviceMirror'])stubs['/components/android/'+name+'.tsx']='export const '+name+'=()=>null;';
if(launchMode||stopMode||fallbackMode||reconcileMode)delete stubs['/components/android/LiveDeviceMirror.tsx'];
stubs['/components/android/files/AndroidFilesPanel.tsx']='export const AndroidFilesPanel=()=>null;';
if(rightPanelMode){
 stubs['/components/browser/BrowserPanel.tsx']="export const BrowserPanel=()=>null;";
 stubs['/components/right-panel/EditorTab.tsx']="export const EditorTab=()=>null;";
 stubs['/components/right-panel/GitTab.tsx']="export const GitTab=()=>null;";
 stubs['/components/right-panel/SkillsTab.tsx']="export const SkillsTab=()=>null;";
 stubs['/components/review/ReviewPane.tsx']="export const ReviewPane=()=>null;";
 stubs['/stores/enhanced-workspace-store.ts']="import{create}from'zustand';export const useEnhancedWorkspaceStore=create(()=>({currentWorkspaceId:'same-project'}));export const captureWorkspaceProjectContext=()=>({projectId:null});export const workspaceProjectContextIsCurrent=()=>true;export const isWorkspaceOpenInFlight=()=>false;";
 stubs['/stores/terminal-store.ts']="import{create}from'zustand';export const useTerminalStore=create(()=>({sessions:[],activeId:null}));";
 stubs['/stores/swarm-store.ts']="import{create}from'zustand';export const useSwarmStore=create(()=>({swarms:{},openedWorkspaceId:null}));";
 stubs['/stores/pair-store.ts']="import{create}from'zustand';export const usePairStore=create(()=>({pairs:{},loadWorkspace:()=>{}}));";
 stubs['/stores/project-store.ts']="export const useProjectStore={getState:()=>({currentProject:null,markDirty:()=>{}})};";
 stubs['/stores/floating-store.ts']="export const useFloatingStore={getState:()=>({floatingPanels:{}})};";
 stubs['/stores/toast-store.ts']="export const useToastStore={getState:()=>({addToast:()=>{}})};";
 stubs['/stores/dock-store.ts']="import{retireEmulatorDockTabs}from'/lib/android/emulator-location.ts';export const useDockStore={getState:()=>({retireLegacyAndroidPreview:()=>retireEmulatorDockTabs(window.__fixture.model)})};";
}
if(ownersMode){
 stubs['/components/right-panel/FocusApprovals.tsx']="export const FocusApprovals=()=>null;";
 for(const name of ['EditorTab','GitTab','SkillsTab'])delete stubs['/components/right-panel/'+name+'.tsx'];
 stubs['/stores/terminal-store.ts']="import{create}from'zustand';export const useTerminalStore=create(()=>({sessions:[],activeId:null}));export const pendingScrollback=new Map(),terminalSerializeAddons=new Map(),terminalInstances=new Map();";
 stubs['/stores/toast-store.ts']="import{create}from'zustand';export const useToastStore=create(()=>({addToast:(...v)=>(window.__fixture.toasts||=[]).push(v)}));";
 stubs['/stores/resource-store.ts']="import{create}from'zustand';export const useResourceStore=create(()=>({snapshot:null}));export const reportResources=(scope,items)=>{(window.__fixture.resources||={})[scope]=items;};";
 stubs['/stores/presence-store.ts']="import{create}from'zustand';export const usePresenceStore=create(()=>({rev:0,byAgent:{},coarse:{},following:null,followWas:null,followMode:'pinned',followPaused:false}));export const acquirePresence=root=>{const f=window.__fixture;(f.presence||=new Set()).add(root);return()=>f.presence.delete(root)};export const allMarks=()=>[];export const markTier=()=>null;export const presenceLabel=()=>'';export const presenceAccent=()=>'';";
 stubs['/stores/snippets-store.ts']="import{create}from'zustand';export const useSnippetsStore=create(()=>({snippets:[],isLoading:false,load:async()=>{}}));";
 stubs['/lib/swarm/agent-focus.ts']="export const recentAgentTarget=()=>null,recentTerminalLines=()=>[],subscribeAgentLocations=()=>()=>{},resolveFocusAgent=()=>null,recordFocusResolution=()=>{},watchAgentLocation=()=>()=>{};";
 stubs['/lib/swarm/terminal-feed.ts']="export const onSessionData=()=>()=>{};";
 stubs['/components/files/CodeEditor.tsx']="import React from'react';export const CodeEditor=p=>React.createElement('textarea',{className:'fixture-code',value:p.content,readOnly:p.readOnly,onChange:e=>p.onChange(e.target.value)});";
 stubs['/components/files/ViewerRegistry.ts']="export const getLanguageFromExtension=()=> 'text';";
}
if(eventsMode){
 delete stubs['/stores/notification-store.ts'];
 stubs['/lib/notify/centre.ts']="import{useNotificationStore}from'/stores/notification-store.ts';export const goToTarget=()=>{};export const raise=s=>useNotificationStore.getState().notify({type:'notify-error',title:s.actor+' '+s.predicate,actor:s.actor,predicate:s.predicate,body:s.body,notifySource:s.source,source:'Emulator',ttlMs:60000});";
 stubs['/components/notifications/DiagnosticActions.tsx']='export const DiagnosticNotificationActions=()=>null;';
 stubs['/components/notifications/PermissionActions.tsx']='export const PermissionActions=()=>null;';
 stubs['/stores/terminal-store.ts']='export const useTerminalStore={getState:()=>({sessions:[]})};';
}

const originals={};const storeSource=process.argv.indexOf('--store-source');if(storeSource>=0)originals[path.join(repo,'src/renderer/stores/android-store.ts').replaceAll('\\','/')]=fs.readFileSync(process.argv[storeSource+1],'utf8');if(baseline)for(const name of ['src/renderer/lib/android/device-refresh.ts','src/renderer/stores/android-store.ts','src/renderer/components/android/AndroidPreviewPanel.tsx'])originals[path.join(repo,name).replaceAll('\\','/')]=execFileSync('git',['show','HEAD:'+name],{cwd:repo,encoding:'utf8'});
async function connect(target){const ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;});let seq=0;const pending=new Map();
ws.onmessage=e=>{const m=JSON.parse(e.data);if(m.id){const p=pending.get(m.id);pending.delete(m.id);m.error?p.reject(Error(JSON.stringify(m.error))):p.resolve(m.result);}else if(m.method==='Runtime.exceptionThrown')results.errors.push(m.params.exceptionDetails.text+':'+m.params.exceptionDetails.exception?.description);};
const call=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq;pending.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params}));});
return{call,close:()=>ws.close(),evaluate:async expression=>{const r=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result?.value;}};}
async function until(exp,label){for(let n=0;n<100;n++){if(await client.evaluate(exp))return;await delay(80);}throw Error('Timeout '+label+'; '+results.errors.join('\n'));}
async function check(name,exp){await client.evaluate('__fixture.frames()');assert.equal(await client.evaluate(exp),true,name);results.checks.push(name);console.log('PASS '+name);}
async function click(exp){await client.evaluate('('+exp+').click();__fixture.frames()');}
const footerButton=text=>'[...document.querySelectorAll(".adp-wizard-footer button")].find(b=>b.textContent.trim()==='+JSON.stringify(text)+')';
async function wizard(){
 await click('[...document.querySelectorAll(".adp-section button")].find(b=>b.textContent.trim()==="Create")');
 await until('!!document.querySelector(".adp-wizard-list .adp-device-item")','profile list');
 await click('document.querySelector(".adp-wizard-list .adp-device-item")');await click(footerButton('Next'));
 await until('!!document.querySelector(".adp-select-btn")','installed images');await click('document.querySelector(".adp-select-btn")');await click(footerButton('Next'));
 await until('!!document.querySelector(".adp-wizard input")','configure');
}
async function runLaunch(){
 await client.evaluate('(()=>{const f=__fixture;f.phone=f.devices[0];f.target={id:"emulator-5554",name:"Galaxy Nexus",type:"emulator",avdName:"Galaxy_Nexus_API_37",status:"offline",bootCompleted:false};f.devices=[f.phone,f.target];})()');
 await click('document.querySelector(".adp-launch-btn")');
 await until('!!document.querySelector(".adp-emulator-boot[role=status]")','boot preview');
 await check('Launch opens a real boot status instead of a disabled empty preview','document.querySelector(".adp-nav-tab.active").textContent.trim()==="Preview"&&document.querySelector(".adp-emulator-boot").textContent.includes("Starting Galaxy_Nexus_API_37")&&__fixture.mirrorStarts.length===0&&!document.querySelector(".ldm-btn-start")');
 await client.evaluate('__fixture.devices=[__fixture.phone,{id:"emulator-5556",name:"Other",type:"emulator",avdName:"Another_AVD",status:"online",bootCompleted:true},{...__fixture.target,status:"online",bootCompleted:false}];__fixture.store.getState().refreshDevices()');
 await check('another online emulator and unfinished target cannot steal selection or start mirror','__fixture.store.getState().emulatorBoot.status==="booting"&&__fixture.store.getState().selectedDeviceId==="phone"&&__fixture.mirrorStarts.length===0');
 await click('[...document.querySelectorAll(".adp-nav-tab")].find(b=>b.textContent==="Devices")');
 await check('Devices reflects booting for the exact AVD while Preview is hidden','document.querySelector(".adp-device-item.avd").textContent.includes("Booting")&&__fixture.store.getState().emulatorBoot.status==="booting"');
 await click('[...document.querySelectorAll(".adp-nav-tab")].find(b=>b.textContent==="Preview")');
 await client.evaluate('__fixture.devices=[__fixture.phone,{...__fixture.target,status:"online",bootCompleted:true}];__fixture.store.getState().refreshDevices()');
 await until('document.querySelector("canvas")?.width===160&&!document.querySelector(".ldm-connecting")','exact ready emulator first frame');
 await check('exact AVD plus completed Android boot auto-selects and starts the actual mirror once','__fixture.store.getState().selectedDeviceId==="emulator-5554"&&__fixture.store.getState().emulatorBoot.status==="ready"&&__fixture.mirrorStarts.length===1&&__fixture.mirrorStarts[0]==="emulator-5554"');
 let shot=await client.call('Page.captureScreenshot',{format:'png'});fs.writeFileSync(path.join(artifact,'emulator-ready-preview.png'),Buffer.from(shot.data,'base64'));
 await client.evaluate('__fixture.devices=[__fixture.phone,__fixture.target];__fixture.store.getState().launchEmulator("Galaxy_Nexus_API_37")');
 await until('__fixture.store.getState().emulatorBoot.status==="booting"','second boot');
 await client.evaluate('__fixture.timeOffset+=301000;__fixture.frames()');
 await until('!!document.querySelector(".adp-emulator-boot[role=alert]")','visible timeout');
 await check('timeout reports a bounded reason and does not relaunch or start another mirror','document.querySelector(".adp-emulator-boot").textContent.includes("Fixture boot detail")&&__fixture.launches===2&&__fixture.mirrorStarts.length===1');
 shot=await client.call('Page.captureScreenshot',{format:'png'});fs.writeFileSync(path.join(artifact,'emulator-boot-timeout.png'),Buffer.from(shot.data,'base64'));
 await click('[...document.querySelectorAll(".adp-emulator-boot button")].find(b=>b.textContent==="Check again")');
 await until('__fixture.store.getState().emulatorBoot.status==="booting"','recheck existing process');
 await check('Check again polls the same emulator without launching another process','__fixture.launches===2&&document.querySelector(".adp-emulator-boot").textContent.includes("Starting")');
 await client.evaluate('for(const cb of __fixture.crashes)cb("Galaxy_Nexus_API_37","Emulator exited (code 1)");__fixture.frames()');
 await check('crash remains visible after Devices unmounts','document.querySelector(".adp-emulator-boot[role=alert]").textContent.includes("Emulator exited (code 1)")&&__fixture.crashes.size===1');
 await client.evaluate('__fixture.devices=[__fixture.phone,{...__fixture.target,status:"online",bootCompleted:true}];__fixture.store.getState().refreshDevices()');
 await check('late refresh cannot overwrite a newer crash with readiness','__fixture.store.getState().emulatorBoot.status==="failed"&&__fixture.mirrorStarts.length===1');
 await client.evaluate('(()=>{const f=__fixture;f.launchGate=new Promise(r=>f.releaseLaunch=r);f.launchResult=f.store.getState().launchEmulator("Galaxy_Nexus_API_37");f.store.getState().selectDevice("phone");f.releaseLaunch();})()');
 await client.evaluate('__fixture.launchResult');
 await check('explicit device selection cancels stale launch ownership','__fixture.store.getState().emulatorBoot===null&&__fixture.store.getState().selectedDeviceId==="phone"');
 await client.evaluate('__fixture.root.unmount();__fixture.frames()');
 await check('parent crash subscription is released on panel close','__fixture.crashes.size===0');
 assert.deepEqual(results.errors,[]);results.pass=true;
}
async function runStopWithoutAdb(){
 await client.evaluate('(()=>{const f=__fixture;f.nextLaunchId="a".repeat(32);f.store.getState().setEmulatorOwner("row:no-adb");})()');
 await client.evaluate('__fixture.store.getState().launchEmulator("Galaxy_Nexus_API_37")');
 await until('!!document.querySelector(".adp-stop-btn")','Stop before ADB connects');
 await check('booting managed emulator keeps a usable Stop even without any ADB device','!__fixture.store.getState().devices.some(d=>d.type==="emulator")&&!document.querySelector(".adp-stop-btn").disabled&&!document.querySelector(".adp-launch-btn")');
 await client.evaluate('__fixture.stopGate=new Promise(r=>__fixture.releaseStop=r);void 0');
 await click('document.querySelector(".adp-stop-btn")');
 await until('__fixture.stops?.length===1','native Stop dispatch');
 await check('actual Stop button sends the launch ID without pretending the AVD name is a serial','__fixture.stops[0].deviceId===""&&__fixture.stops[0].expectedAvdName==="Galaxy_Nexus_API_37"&&__fixture.stops[0].expectedLaunchId===__fixture.nextLaunchId');
 await check('button remains pending and disabled until native process exit is confirmed','document.querySelector(".adp-stop-btn").disabled&&document.querySelector(".adp-stop-btn").textContent.includes("Stopping")&&__fixture.store.getState().stoppingEmulator==="Galaxy_Nexus_API_37"');
 await client.evaluate('__fixture.releaseStop();void 0');
 await until('!__fixture.store.getState().stoppingEmulator','verified Stop');
 await check('verified native exit returns the AVD to Stopped and keeps physical devices','!document.querySelector(".adp-stop-btn")&&document.querySelector(".adp-device-item.avd").textContent.includes("Stopped")&&__fixture.store.getState().devices.some(d=>d.id==="phone")&&!__fixture.store.getState().avdLaunchIds.Galaxy_Nexus_API_37&&__fixture.store.getState().emulatorBoot===null');
 await client.evaluate('__fixture.root.unmount();__fixture.frames()');
 assert.deepEqual(results.errors,[]);results.pass=true;
}
async function runStopReconcile(){
 await client.evaluate('(()=>{const f=__fixture;f.nextLaunchId="e".repeat(32);f.store.getState().setEmulatorOwner("row:stop-reconcile");f.stopResult={success:false,error:"The emulator is still stopping. Wait a moment and retry; it has not been force-stopped."};})()');
 await client.evaluate('__fixture.store.getState().launchEmulator("SlowExit")');
 await client.evaluate('(()=>{const f=__fixture;f.target={id:"emulator-5554",name:"Slow Exit",type:"emulator",status:"online",avdName:"SlowExit",bootCompleted:true};f.devices.push(f.target);return f.store.getState().refreshDevices({afterCurrent:true});})()');
 await click('[...document.querySelectorAll(".adp-nav-tab")].find(b=>b.textContent==="Preview")');await until('!!document.querySelector(".ldm-btn-stop")&&!document.querySelector(".ldm-connecting")','real mirror before Stop');
 await client.evaluate('__fixture.beforeStreams=__fixture.mirrorStarts.length;__fixture.statusAfterKill=true;__fixture.stopAlerts=[];__fixture.errorObserver=new MutationObserver(()=>{for(const e of document.querySelectorAll(".adp-content [role=alert]"))__fixture.stopAlerts.push(e.textContent)});__fixture.errorObserver.observe(document.body,{subtree:true,childList:true,characterData:true});__fixture.statusGate=new Promise(r=>__fixture.releaseStatus=r);void 0');
 await click('document.querySelector(".ldm-btn-stop")');
 await check('native shutdown timeout remains pending instead of becoming a Preview error','__fixture.store.getState().stoppingEmulator==="emulator-5554"&&!__fixture.store.getState().emulatorStopError&&!document.querySelector(".adp-content [role=alert]")');
 await check('pending mirror uses shutdown wording and prevents Start','document.querySelector(".ldm-idle-title").textContent==="Stopping emulator"&&document.querySelector(".ldm-idle-desc").textContent.includes("finish closing")&&document.querySelector(".ldm-btn-start").disabled');
 await check('reconciliation probes the exact launched process identity','__fixture.launchStatusCalls.length>0&&__fixture.launchStatusCalls.every(c=>c.avdName==="SlowExit"&&c.launchId===__fixture.nextLaunchId)&&__fixture.stops.length===1&&__fixture.stops[0].expectedLaunchId===__fixture.nextLaunchId');
 await client.evaluate('__fixture.duplicateDone=false;__fixture.duplicateStop=__fixture.store.getState().stopEmulator({deviceId:"emulator-5554",expectedAvdName:"SlowExit"}).then(r=>{__fixture.duplicateDone=true;return r});void 0');
 await check('same-target duplicate joins the existing shutdown without another native Kill','!__fixture.duplicateDone&&__fixture.stops.length===1');
 await check('a different target cannot replace the pending shutdown','(async()=>!(await __fixture.store.getState().stopEmulator({deviceId:"emulator-5556",expectedAvdName:"Different"})).success&&__fixture.stops.length===1&&!__fixture.duplicateDone)()');
 await client.evaluate('__fixture.devices=__fixture.devices.filter(d=>d.id!=="emulator-5554");__fixture.statusGate=null;__fixture.releaseStatus("exited");__fixture.frames()');await until('!__fixture.store.getState().stoppingEmulator&&__fixture.duplicateDone','verified shutdown completion');
 await check('verified exit resolves the original shutdown without a late timeout error','(async()=>(await __fixture.duplicateStop).success&&!__fixture.store.getState().emulatorStopError&&!document.querySelector(".adp-content [role=alert]")&&!__fixture.store.getState().avdOwners.SlowExit&&!__fixture.store.getState().devices.some(d=>d.id==="emulator-5554")&&__fixture.stops.length===1&&__fixture.stopAlerts.length===0)()');
 await check('successful explicit Stop leaves the fallback phone connected and its preview paused','__fixture.store.getState().devices.some(d=>d.id==="phone")&&__fixture.store.getState().previewManuallyStopped&&__fixture.mirrorStarts.length===__fixture.beforeStreams&&!document.querySelector(".ldm-status-label")');
 await client.evaluate('__fixture.errorObserver.disconnect();__fixture.root.unmount();__fixture.frames()');await check('reconciled Stop cleanup sends no extra emulator shutdown','__fixture.stops.length===1&&__fixture.crashes.size===0');assert.deepEqual(results.errors,[]);results.pass=true;
}
async function runStop(){
 await client.evaluate('(()=>{const f=__fixture;f.phone=f.devices[0];f.target={id:"emulator-5554",name:"Galaxy",type:"emulator",avdName:"Galaxy_Nexus_API_37",status:"online",bootCompleted:true};f.devices=[f.phone,f.target];f.seedAndroid({devices:f.devices,selectedDeviceId:f.target.id,emulatorBoot:{avdName:f.target.avdName,deviceId:f.target.id,status:"ready",startedAt:1}});f.stopGate=new Promise(r=>f.releaseStop=r);})()');
 await until('!!document.querySelector(".adp-stop-btn")','running emulator Stop');
 await click('document.querySelector(".adp-stop-btn")');
 await check('Stop waits for native acknowledgment without clearing the running emulator','__fixture.stops.length===1&&__fixture.stops[0].deviceId==="emulator-5554"&&__fixture.stops[0].expectedAvdName==="Galaxy_Nexus_API_37"&&__fixture.store.getState().stoppingEmulator==="emulator-5554"&&__fixture.store.getState().emulatorBoot.status==="ready"&&document.querySelector(".adp-content [role=status]").textContent.includes("Waiting for Android")');
 await click('[...document.querySelectorAll(".adp-nav-tab")].find(b=>b.textContent==="Preview")');
 await check('Preview shows pending workspace shutdown without hiding its state in Devices','document.querySelector(".adp-preview-stop-status[role=status]")?.textContent.includes("Stopping emulator")&&__fixture.store.getState().stoppingEmulator==="emulator-5554"');
 await click('[...document.querySelectorAll(".adp-nav-tab")].find(b=>b.textContent==="Devices")');
 await check('Stopping survives leaving and reopening Devices and disables duplicate Stop','document.querySelector(".adp-stop-btn").disabled&&document.querySelector(".adp-stop-btn").textContent.includes("Stopping")&&__fixture.store.getState().stoppingEmulator==="emulator-5554"');
 await client.evaluate('__fixture.duplicateStop=__fixture.store.getState().stopEmulator({deviceId:"emulator-5554",expectedAvdName:"Galaxy_Nexus_API_37"});void 0');await check('duplicate stop cannot send another native request','__fixture.stops.length===1');
 await client.evaluate('__fixture.stopResult={success:false,error:"Android is still saving its snapshot"};__fixture.releaseStop();__fixture.frames()');await until('!__fixture.store.getState().stoppingEmulator','failed Stop completion');
 await check('native Stop failure is visible and preserves running device and ready state','document.querySelector(".adp-content [role=alert]").textContent.includes("still saving")&&__fixture.store.getState().devices.some(d=>d.id==="emulator-5554")&&__fixture.store.getState().emulatorBoot.status==="ready"&&!document.querySelector(".adp-stop-btn").disabled');
 await click('[...document.querySelectorAll(".adp-nav-tab")].find(b=>b.textContent==="Preview")');
 await check('a shutdown failure originating outside the mirror is visible in Preview','document.querySelector(".adp-preview-stop-status[role=alert]")?.textContent.includes("still saving")&&__fixture.store.getState().devices.some(d=>d.id==="emulator-5554")');
 await click('[...document.querySelectorAll(".adp-nav-tab")].find(b=>b.textContent==="Devices")');
 await check('Devices shows the same shutdown error once without a duplicate Preview banner','!document.querySelector(".adp-preview-stop-status")&&[...document.querySelectorAll(".adp-content [role=alert]")].filter(e=>e.textContent.includes("still saving")).length===1');
 await client.evaluate('__fixture.stopGate=null;__fixture.stopThrow=true');await click('document.querySelector(".adp-stop-btn")');await until('!__fixture.store.getState().stoppingEmulator','rejected Stop completion');
 await check('rejected Stop request clears busy state and keeps an honest retry','document.querySelector(".adp-content [role=alert]").textContent.includes("Native stop disconnected")&&__fixture.store.getState().selectedDeviceId==="emulator-5554"');
 await client.evaluate('(()=>{const f=__fixture;f.stopThrow=false;f.stopResult={success:true};f.deviceGate=new Promise(r=>f.releaseOldDevices=r);f.store.getState().refreshDevices();})()');await until('__fixture.store.getState().isRefreshingDevices','old device query');
 await click('document.querySelector(".adp-stop-btn")');await check('successful native stop stays pending until a fresh post-stop discovery','__fixture.store.getState().stoppingEmulator==="emulator-5554"');
 await client.evaluate('__fixture.releaseOldDevices([__fixture.phone,__fixture.target]);__fixture.frames()');await until('!__fixture.store.getState().stoppingEmulator','fresh Stop discovery');
 await check('fresh disappearance clears Ready, keeps saved AVD and preserves the phone','__fixture.store.getState().emulatorBoot===null&&__fixture.store.getState().selectedDeviceId==="phone"&&__fixture.store.getState().avds.length===1&&!__fixture.store.getState().devices.some(d=>d.type==="emulator")&&document.querySelector(".adp-device-item.avd").textContent.includes("Stopped")&&!document.querySelector(".adp-content [role=alert]")&&__fixture.launches===0');
 await client.evaluate('__fixture.devices=[__fixture.phone,__fixture.target];__fixture.seedAndroid({devices:__fixture.devices,selectedDeviceId:__fixture.target.id,emulatorBoot:{avdName:__fixture.target.avdName,deviceId:__fixture.target.id,status:"ready",startedAt:2}});__fixture.deviceFailure=true;__fixture.store.getState().refreshDevices()');
 await check('failed device discovery cannot declare a ready emulator stopped','__fixture.store.getState().emulatorBoot.status==="ready"&&__fixture.store.getState().selectedDeviceId==="emulator-5554"');
 await client.evaluate('__fixture.deviceFailure=false;__fixture.devices=[__fixture.phone,{...__fixture.target,avdName:"Another_AVD"}];__fixture.store.getState().refreshDevices()');
 await check('a serial reused by another AVD cannot keep the previous boot Ready','__fixture.store.getState().emulatorBoot===null&&__fixture.store.getState().devices.some(d=>d.avdName==="Another_AVD")');
 await client.evaluate('__fixture.devices=[__fixture.phone,__fixture.target];__fixture.seedAndroid({devices:__fixture.devices,selectedDeviceId:__fixture.target.id,emulatorBoot:null});__fixture.store.getState().selectDevice(__fixture.target.id);__fixture.stopResult={success:true}');
 await click('[...document.querySelectorAll(".adp-nav-tab")].find(b=>b.textContent==="Preview")');
 await until('!!document.querySelector(".ldm-btn-stop")&&!document.querySelector(".ldm-connecting")','real emulator preview');
 await client.evaluate('__fixture.preLifecycleStops=__fixture.stops.length;__fixture.preStreamStops=__fixture.mirrorStops.length');
 await click('[...document.querySelectorAll("button")].find(b=>b.getAttribute("aria-label")==="Quality settings")');await click('[...document.querySelectorAll(".ldm-quality-btn")].find(b=>b.textContent.includes("Low"))');
 await until('__fixture.mirrorStops.length>__fixture.preStreamStops','quality stream cleanup');
 await check('quality changes stop only the old stream and never the emulator','__fixture.stops.length===__fixture.preLifecycleStops');
 await click('[...document.querySelectorAll(".adp-nav-tab")].find(b=>b.textContent==="Devices")');
 await check('leaving Preview never shuts down the emulator','__fixture.stops.length===__fixture.preLifecycleStops');
 await click('[...document.querySelectorAll(".adp-nav-tab")].find(b=>b.textContent==="Preview")');await until('!!document.querySelector(".ldm-btn-stop")&&!document.querySelector(".ldm-connecting")','reopened mirror');
 await client.evaluate('__fixture.stopResult={success:false,error:"This serial now belongs to another emulator"}');
 await click('document.querySelector(".ldm-btn-stop")');await until('!__fixture.store.getState().stoppingEmulator','failed Preview shutdown');
 await check('Preview Stop reports exact-identity failure while preserving the running device','document.querySelector(".ldm-root").textContent.includes("serial now belongs")&&__fixture.store.getState().devices.some(d=>d.id===__fixture.target.id)&&__fixture.stops.at(-1).expectedAvdName===__fixture.target.avdName');
 await client.evaluate('__fixture.stopResult={success:true};__fixture.stopGate=new Promise(r=>__fixture.releaseStop=r);void 0');
 await click('[...document.querySelectorAll("button")].find(b=>b.getAttribute("aria-label")==="Shut down Android emulator")');
 await check('explicit Preview shutdown stays busy until native completes','document.querySelector(".ldm-btn-start").disabled&&document.querySelector(".ldm-btn-start").textContent.includes("Stopping emulator")');
 await client.evaluate('__fixture.releaseStop();__fixture.frames()');await until('!__fixture.store.getState().stoppingEmulator','Preview shutdown complete');
 await check('Preview Stop shuts down only the captured emulator and leaves the phone connected','!__fixture.store.getState().devices.some(d=>d.type==="emulator")&&__fixture.store.getState().devices.some(d=>d.id==="phone")&&__fixture.stops.at(-1).deviceId===__fixture.target.id');
 await client.evaluate('__fixture.store.getState().selectDevice("phone")');
 await until('document.querySelector(".ldm-btn-stop")?.getAttribute("aria-label")==="Stop preview"','explicit phone preview');await client.evaluate('__fixture.beforePhoneStop=__fixture.stops.length;__fixture.beforePhoneStreamStop=__fixture.mirrorStops.length');
 await click('document.querySelector(".ldm-btn-stop")');
 await check('physical phone Stop ends only its stream without disconnecting or emulator shutdown','__fixture.stops.length===__fixture.beforePhoneStop&&__fixture.mirrorStops.length>__fixture.beforePhoneStreamStop&&__fixture.store.getState().devices.some(d=>d.id==="phone")');
 await client.evaluate('__fixture.devices=[];__fixture.seedAndroid({devices:[],selectedDeviceId:null});__fixture.frames()');
 await check('an empty device selection never says Stopping emulator','document.querySelector(".ldm-btn-start").textContent.trim()==="Start Preview"&&document.querySelector(".ldm-btn-start").disabled');
 await client.evaluate('__fixture.root.unmount();__fixture.frames()');assert.deepEqual(results.errors,[]);results.pass=true;
}
async function runOwners(){
 await until('!!document.querySelector(".right-panel")&&__fixture.right.getState().workspaceId==="row:row-a"','owners panel');
 await client.evaluate('(()=>{const f=__fixture;f.rows.setState({entries:[{key:"row-a",kind:"swarm",name:"A",contents:["swarm"],swarmWorkspaceId:"a",renamed:false},{key:"row-b",kind:"swarm",name:"B",contents:["swarm"],swarmWorkspaceId:"b",renamed:false}],activeKey:"row-a"});})()');
 await client.evaluate('import("/stores/swarm-store.ts").then(({useSwarmStore})=>useSwarmStore.setState({swarms:{a:{workspaceId:"a",rootPath:"D:/a",agents:[]},b:{workspaceId:"b",rootPath:"D:/b",agents:[]}}}));');
 await client.evaluate('__fixture.right.getState().openEditorFile("D:/a/file.txt","D:/a","row:row-a");__fixture.right.getState().setView("editor");');
 await until('!!document.querySelector(".rp-view:not([hidden]) .fixture-code")','Editor A loaded');await click('document.querySelector(".rp-view:not([hidden]) .rpe-mode")');
 await client.evaluate('document.querySelector(".rp-view:not([hidden]) .fixture-code").focus();document.querySelector(".rp-view:not([hidden]) .fixture-code").select()');await client.call('Input.insertText',{text:'Unsaved A'});
 await check('visited Editor retains its own dirty buffer and resource owner','document.querySelector(".fixture-code").value==="Unsaved A"&&__fixture.resources["right-editor:row:row-a"].some(r=>r.dirty)');
 await client.evaluate('__fixture.rows.setState({activeKey:"row-b"});__fixture.frames()');await until('__fixture.right.getState().workspaceId==="row:row-b"','row B');
 await client.evaluate('__fixture.right.getState().openEditorFile("D:/b/file.txt","D:/b","row:row-b");__fixture.right.getState().setView("editor");');await until('document.querySelector(".rp-view:not([hidden]) .fixture-code")?.value==="Original B"','Editor B');
 await check('different rows use separate Editors and only active presence acquisition','document.querySelectorAll(".fixture-code").length===2&&__fixture.presence.size===1&&__fixture.presence.has("D:/b")&&__fixture.resources["right-editor:row:row-a"].some(r=>r.dirty)');
 await client.evaluate('__fixture.rows.setState({activeKey:"row-a"});__fixture.frames()');await until('__fixture.right.getState().workspaceId==="row:row-a"','return A');await check('returning to A preserves the unsaved draft without adopting B text','document.querySelector(".rp-view:not([hidden]) .fixture-code").value==="Unsaved A"');
 await client.evaluate('import("/lib/right-panel-owners.ts").then(m=>{__fixture.ownership=m;__fixture.closeResult=m.confirmRightPanelClose("row:row-a");});');await until('!!document.querySelector(".rp-dialog")','unsaved guard');await click('[...document.querySelectorAll(".rp-dialog button")].find(b=>b.textContent==="Cancel")');
 await check('Cancel refuses close and keeps both owner instances and dirty A','(async()=> (await __fixture.closeResult)===false&&document.querySelectorAll(".fixture-code").length===2&&__fixture.ownership.hasRightPanelUnsaved("row:row-a"))()');
 await client.evaluate('__fixture.closeSettled=false;__fixture.closeResult=__fixture.ownership.confirmRightPanelClose("row:row-a").then(value=>{__fixture.closeSettled=true;return value});void 0');await until('!!document.querySelector(".rp-dialog")','pending close draft test');
 await client.evaluate('document.querySelector(".rp-view:not([hidden]) .fixture-code").focus();document.querySelector(".rp-view:not([hidden]) .fixture-code").select()');await client.call('Input.insertText',{text:'Changed while confirming'});
 await click('[...document.querySelectorAll(".rp-dialog button")].find(b=>b.textContent==="Discard")');
 await check('draft changed during a pending dialog requires fresh confirmation','!!document.querySelector(".rp-dialog")&&!__fixture.closeSettled&&document.querySelector(".rp-view:not([hidden]) .fixture-code").value==="Changed while confirming"');
 await click('[...document.querySelectorAll(".rp-dialog button")].find(b=>b.textContent==="Cancel")');await client.evaluate('__fixture.closeResult');
 await client.evaluate('document.querySelector(".rp-view:not([hidden]) .fixture-code").focus();document.querySelector(".rp-view:not([hidden]) .fixture-code").select()');await client.call('Input.insertText',{text:'Unsaved A'});
 await client.evaluate('__fixture.writeFailure=true;__fixture.closeResult=__fixture.ownership.confirmRightPanelClose("row:row-a");void 0');await until('!!document.querySelector(".rp-dialog")','failed save prompt');await click('[...document.querySelectorAll(".rp-dialog button")].find(b=>b.textContent==="Save")');await until('__fixture.writes.length===1','failed save');
 await check('failed Save keeps the owner protected and never touches another row file','(async()=> (await __fixture.closeResult)===false&&__fixture.ownership.hasRightPanelUnsaved("row:row-a")&&__fixture.writes[0].path==="D:/a/file.txt"&&__fixture.files["D:/b/file.txt"]==="Original B")()');
 await client.evaluate('__fixture.writeFailure=false;__fixture.closeResult=__fixture.ownership.confirmRightPanelClose("row:row-a");void 0');await until('!!document.querySelector(".rp-dialog")','successful save prompt');await click('[...document.querySelectorAll(".rp-dialog button")].find(b=>b.textContent==="Save")');await until('__fixture.files["D:/a/file.txt"]==="Unsaved A"','saved A');
 await check('successful Save authorizes only the requested owner','(async()=> (await __fixture.closeResult)===true&&!__fixture.ownership.hasRightPanelUnsaved("row:row-a"))()');
 await client.evaluate('document.querySelector(".rp-view:not([hidden]) .fixture-code").focus();document.querySelector(".rp-view:not([hidden]) .fixture-code").select()');await client.call('Input.insertText',{text:'Changed after approval'});
 await check('a later edit invalidates a previous close approval','!__fixture.ownership.consumeRightPanelCloseApproval("row:row-a")&&__fixture.ownership.hasRightPanelUnsaved("row:row-a")');
 await client.evaluate('(()=>{const f=__fixture;f.cleanupCalls=0;f.releaseCleanup=f.ownership.registerRightPanelCleanup("row:row-a",async()=>{f.cleanupCalls++;return true});f.releaseBlock=f.ownership.registerRightPanelCloseGuard("row:row-b",async()=>false);f.closeResult=f.ownership.confirmAllRightPanelClose()})()');await until('!!document.querySelector(".rp-dialog")','project discard prompt');await click('[...document.querySelectorAll(".rp-dialog button")].find(b=>b.textContent==="Discard")');
 await check('later workspace Cancel clears earlier approval and stops no resources','(async()=> !(await __fixture.closeResult)&&__fixture.cleanupCalls===0&&!__fixture.ownership.consumeRightPanelCloseApproval("row:row-a")&&!(await __fixture.ownership.runAllRightPanelCleanup()))()');
 await client.evaluate('__fixture.releaseBlock();__fixture.closeResult=__fixture.ownership.confirmAllRightPanelClose();void 0');await until('!!document.querySelector(".rp-dialog")','project save prompt');await click('[...document.querySelectorAll(".rp-dialog button")].find(b=>b.textContent==="Save")');
 await check('resource cleanup runs only after every confirmation succeeds','(async()=> await __fixture.closeResult&&__fixture.cleanupCalls===0&&await __fixture.ownership.runAllRightPanelCleanup()&&__fixture.cleanupCalls===1)()');await client.evaluate('__fixture.releaseCleanup()');
 await click('document.querySelector(".rp-tab[data-variant=skills]")');await until('!!document.querySelector(".rp-view:not([hidden]) .rps-search input")','Skills A');await client.evaluate('document.querySelector(".rp-view:not([hidden]) .rps-search input").focus()');await client.call('Input.insertText',{text:'unique A search'});
 await client.evaluate('__fixture.rows.setState({activeKey:"row-b"});__fixture.frames()');await until('__fixture.right.getState().workspaceId==="row:row-b"','Skills owner B');await click('document.querySelector(".rp-tab[data-variant=skills]")');await until('!!document.querySelector(".rp-view:not([hidden]) .rps-search input")','Skills B');
 await check('Skills searches remain independent while the shared library stays available','document.querySelector(".rp-view:not([hidden]) .rps-search input").value===""&&[...document.querySelectorAll(".rp-view")].find(e=>e.dataset.owner==="row:row-a"&&e.dataset.view==="skills").querySelector(".rps-search input").value==="unique A search"');
 await click('document.querySelector(".rp-tab[data-variant=git]")');await until('__fixture.watchIds.size===1','Git B watcher');await check('Git watches only its own resolved workspace root','[...__fixture.watchIds.values()].join()==="D:/b"');
 await client.evaluate('__fixture.rows.setState({activeKey:"row-a"});__fixture.frames()');await until('__fixture.watchIds.size===0','hidden Git watcher release');await click('document.querySelector(".rp-tab[data-variant=git]")');await until('__fixture.watchIds.size===1','Git A watcher');
 await check('switching to another Git view retires old watchers and owns the new root','[...__fixture.watchIds.values()].join()==="D:/a"');
 await client.evaluate('__fixture.rows.setState({entries:__fixture.rows.getState().entries.filter(r=>r.key!=="row-b")});__fixture.frames()');
 await check('closing an inactive clean row disposes only its pane instances and resources','![...document.querySelectorAll(".rp-view")].find(e=>e.dataset.owner==="row:row-b")&&document.querySelectorAll(".fixture-code").length===1&&__fixture.resources["right-editor:row:row-b"].length===0&&[...__fixture.watchIds.values()].join()==="D:/a"');
 await client.evaluate('__fixture.root.unmount();__fixture.frames()');await check('final close unregisters watchers, owned resource reports and guards','__fixture.watchIds.size===0&&__fixture.presence.size===0&&__fixture.resources["right-editor:row:row-a"].length===0&&!__fixture.ownership.hasRightPanelUnsaved("row:row-a")');assert.deepEqual(results.errors,[]);results.pass=true;
}
async function runEmulatorOwners(){
 await until('!!document.querySelector(".right-panel")&&__fixture.right.getState().workspaceId==="row:row-a"','owner panel ready');
 await client.evaluate('(()=>{const f=__fixture;f.avds=[{name:"Owned_A"},{name:"Owned_B"},{name:"External"}];f.devices.push({id:"emulator-5558",name:"External",type:"emulator",status:"online",avdName:"External",bootCompleted:true});f.launchGate=new Promise(r=>f.releaseLaunch=r);})()');
 await click('document.querySelector(".rp-tab[data-variant=emulator]")');await until('__fixture.store.getState().activeOwnerScope==="row:row-a"&&!!document.querySelector(".adp-device-list")','Emulator A');
 await check('first visit creates only a child in A with one panel and no automatic launch','__fixture.right.getState().states["row:row-a"].openViews.includes("emulator")&&__fixture.rows.getState().entries.length===2&&document.querySelectorAll(".android-preview-panel").length===1&&__fixture.launches===0&&__fixture.crashes.size===1');
 await client.evaluate('__fixture.launchA=__fixture.store.getState().launchEmulator("Owned_A");void 0');await until('__fixture.launches===1','pending launch A');
 await client.evaluate('__fixture.rows.setState({activeKey:"mixed"});__fixture.frames()');await until('__fixture.right.getState().workspaceId==="row:mixed"','B selected');await click('document.querySelector(".rp-tab[data-variant=emulator]")');await until('__fixture.store.getState().activeOwnerScope==="row:mixed"&&!!document.querySelector(".android-preview-panel")','Emulator B');
 await check('opening B preserves A child while only B owns the mounted panel','__fixture.right.getState().states["row:row-a"].openViews.includes("emulator")&&__fixture.right.getState().states["row:mixed"].openViews.includes("emulator")&&document.querySelectorAll(".android-preview-panel").length===1&&document.querySelector(".android-preview-panel").dataset.owner==="row:mixed"&&__fixture.crashes.size===1&&(__fixture.stops||[]).length===0');
 await check('another row cannot replace a pending launch','(async()=>!(await __fixture.store.getState().launchEmulator("Owned_B")).success&&__fixture.launches===1)()');
 await client.evaluate('(()=>{const f=__fixture;f.devices.push({id:"emulator-5554",name:"Owned A",type:"emulator",status:"online",avdName:"Owned_A",bootCompleted:true});f.releaseLaunch();f.launchGate=null;})()');await client.evaluate('__fixture.launchA');await client.evaluate('__fixture.store.getState().refreshDevices({afterCurrent:true})');
 await check('late launch completion keeps A ownership and never selects A in B','__fixture.store.getState().avdOwners.Owned_A==="row:row-a"&&__fixture.store.getState().emulatorOwnerStates["row:row-a"].emulatorBoot.status==="ready"&&__fixture.store.getState().selectedDeviceId!=="emulator-5554"');
 await click('[...document.querySelectorAll(".adp-nav-tab")].find(b=>b.textContent.includes("Toolchain"))');
 await client.evaluate('__fixture.rows.setState({activeKey:"row-a"});__fixture.frames()');await until('__fixture.store.getState().activeOwnerScope==="row:row-a"','return A');
 await check('returning restores A selected device while B keeps its internal tab','__fixture.store.getState().selectedDeviceId==="emulator-5554"&&localStorage.getItem("adp_activeTab:row:mixed")==="toolchain"');
 await check('an externally started AVD cannot be claimed by Launch','(async()=>!(await __fixture.store.getState().launchEmulator("External")).success&&!__fixture.store.getState().avdOwners.External&&__fixture.launches===1)()');
 await client.evaluate('__fixture.rows.setState({activeKey:"mixed"});__fixture.frames()');await until('__fixture.store.getState().activeOwnerScope==="row:mixed"','return B');await check('B restores its own internal Devices navigation context','document.querySelector(".adp-nav-tab.active").textContent.includes("Toolchain")');
 await client.evaluate('__fixture.store.getState().launchEmulator("Owned_B")');await client.evaluate('__fixture.devices.push({id:"emulator-5556",name:"Owned B",type:"emulator",status:"online",avdName:"Owned_B",bootCompleted:true});__fixture.store.getState().refreshDevices({afterCurrent:true})');
 await client.evaluate('import("/lib/right-panel-owners.ts").then(m=>{__fixture.ownership=m});__fixture.stopResult={success:false,error:"Still saving snapshot"}');
 await check('failed owner shutdown keeps both windows and the exact owned process reference','(async()=>await __fixture.ownership.confirmRightPanelClose("row:row-a")&&!(await __fixture.ownership.runRightPanelCleanup("row:row-a"))&&__fixture.store.getState().avdOwners.Owned_A==="row:row-a"&&__fixture.store.getState().avdOwners.Owned_B==="row:mixed"&&__fixture.stops.length===1&&__fixture.stops[0].expectedAvdName==="Owned_A")()');
 await client.evaluate('__fixture.stopResult={success:true}');
 await check('closing inactive A shuts down only A while B and external AVD stay available','(async()=>await __fixture.ownership.confirmRightPanelClose("row:row-a")&&await __fixture.ownership.runRightPanelCleanup("row:row-a")&&!__fixture.store.getState().avdOwners.Owned_A&&__fixture.store.getState().avdOwners.Owned_B==="row:mixed"&&__fixture.devices.some(d=>d.avdName==="Owned_B")&&__fixture.devices.some(d=>d.avdName==="External")&&__fixture.store.getState().activeOwnerScope==="row:mixed")()');
 await client.evaluate('__fixture.right.getState().closeView("emulator","row:row-a");__fixture.frames()');
 await check('closing A child preserves B logical child and its one current listener','!__fixture.right.getState().states["row:row-a"].openViews.includes("emulator")&&__fixture.right.getState().states["row:mixed"].openViews.includes("emulator")&&document.querySelectorAll(".android-preview-panel").length===1&&__fixture.crashes.size===1');
 await client.evaluate('__fixture.ownership.confirmRightPanelClose("row:mixed")');await client.evaluate('__fixture.ownership.runRightPanelCleanup("row:mixed")');await client.evaluate('__fixture.root.unmount();__fixture.frames()');
 await check('owner cleanup and final unmount leave the unclaimed emulator untouched','__fixture.crashes.size===0&&__fixture.devices.some(d=>d.avdName==="External")&&__fixture.stops.every(s=>s.expectedAvdName!=="External")&&Object.keys(__fixture.store.getState().avdOwners).length===0');assert.deepEqual(results.errors,[]);results.pass=true;
}
async function runSidebarWheel(){
 await until('window.__fixture?.right?.getState().displayedView?.workspaceId==="row:row-a"&&!!document.querySelector("[data-tool=browser]")','wheel fixture ready');
 await client.evaluate('__fixture.wheelNow=1000;__fixture.wheel=(selector,delta,ctrl=false)=>{const e=new WheelEvent("wheel",{deltaY:delta,ctrlKey:ctrl,bubbles:true,cancelable:true}),own=Object.getOwnPropertyDescriptor(performance,"now");Object.defineProperty(performance,"now",{configurable:true,value:()=>__fixture.wheelNow});try{document.querySelector(selector).dispatchEvent(e)}finally{if(own)Object.defineProperty(performance,"now",own);else delete performance.now}return e.defaultPrevented}');
 await client.evaluate('__fixture.wheelHandled=__fixture.wheel(".rp-tabs",120);__fixture.frames()');
 await check('wheel skips unavailable Editor/Git/Review and synchronizes Sidebar name/icon','__fixture.wheelHandled&&__fixture.right.getState().current().view==="skills"&&document.querySelector("[data-tool=skills]").textContent==="Skills"&&document.querySelector("[data-tool=skills] svg").outerHTML===document.querySelector(".rp-tab[aria-selected=true] svg").outerHTML');
 await client.evaluate('__fixture.burstHandled=[__fixture.wheel(".rp-tabs",120),__fixture.wheel(".rp-tabs",120),__fixture.wheel(".rp-tabs",120)];__fixture.frames()');
 await check('one continuous touchpad burst produces only one tab change and consumes parent scrolling','__fixture.right.getState().current().view==="skills"&&__fixture.burstHandled.every(Boolean)');
 await client.evaluate('__fixture.wheelNow+=220;__fixture.wheel(".rp-tabs",120);__fixture.frames()');
 await check('a separate wheel gesture advances to Emulator','__fixture.right.getState().current().view==="emulator"&&!!document.querySelector("[data-tool=emulator]")');
 await client.evaluate('__fixture.wheelNow+=220;__fixture.pinchHandled=__fixture.wheel(".rp-tabs",-120,true);__fixture.contentHandled=__fixture.wheel(".rp-body",-120);__fixture.frames()');
 await check('Ctrl/pinch and content scrolling cannot switch tools or be consumed','!__fixture.pinchHandled&&!__fixture.contentHandled&&__fixture.right.getState().current().view==="emulator"');
 await client.evaluate('__fixture.wheel(".rp-tabs",-8);__fixture.wheel(".rp-tabs",-8);__fixture.beforeThreshold=__fixture.right.getState().current().view;__fixture.wheel(".rp-tabs",-8);__fixture.frames()');
 await check('small touchpad deltas accumulate before a single reverse step','__fixture.beforeThreshold==="emulator"&&__fixture.right.getState().current().view==="skills"&&!!document.querySelector("[data-tool=skills]")');
 await client.evaluate('__fixture.right.getState().setCollapsed(true);__fixture.frames()');await client.evaluate('__fixture.wheelNow+=220;__fixture.hiddenHandled=__fixture.wheel(".rp-tabs",-120);__fixture.frames()');
 await check('hidden tab strip ignores wheel and keeps resources intact','!__fixture.hiddenHandled&&__fixture.right.getState().current().view==="skills"&&!document.querySelector("[data-tool]")&&__fixture.launches===0&&(__fixture.stops||[]).length===0');
 await client.evaluate('__fixture.root.unmount();__fixture.sidebarRoot.unmount();__fixture.frames()');assert.deepEqual(results.errors,[]);results.pass=true;
}
async function runSidebarTools(){
 await until('window.__fixture?.right?.getState().displayedView?.workspaceId==="row:row-a"&&!!document.querySelector("[data-tool=browser]")','Sidebar and RightPanel mounted');
 await client.evaluate('__fixture.right.getState().setEditorRootPath("D:/fixture");__fixture.frames()');
 for(const view of ['browser','editor','git','skills','emulator']){
  await click('document.querySelector(".rp-tab[data-variant='+view+']")');
  if(view==='browser'){await check('Browser has one row named after the selected page and one real tab',`(()=>{const items=document.querySelectorAll('[data-child="r:browser"]');return items.length===1&&items[0].dataset.tool==='browser'&&items[0].textContent.includes('Kept page')&&!document.querySelector('[data-child="r:right-panel"]')&&__fixture.items(__fixture.rows.getState().entries.find(row=>row.key==='row-a')).find(item=>item.browser).browser.tabs.length===1})()`);continue;}
  await check(view+' selected child uses the actual tab label and SVG',`(()=>{const items=document.querySelectorAll('[data-child="r:right-panel"]'),tab=document.querySelector('.rp-tab[aria-selected="true"]');return items.length===1&&items[0].dataset.tool==="${view}"&&items[0].textContent===tab.textContent&&items[0].querySelector('svg').outerHTML===tab.querySelector('svg').outerHTML})()`);
 }
 await client.evaluate('__fixture.keptAndroid=document.querySelector(".android-preview-panel");__fixture.beforeState=JSON.stringify(__fixture.right.getState().states);');
 await click('document.querySelector(".rp-strip > .rp-icon-btn")');
 await check('collapse removes the current-tool line, keeps Browser pages and does not stop Emulator','!document.querySelector("[data-tool]")&&!!document.querySelector("[data-child$=browser]")&&JSON.stringify(__fixture.right.getState().states)===__fixture.beforeState&&document.querySelector(".android-preview-panel")===__fixture.keptAndroid&&(__fixture.stops||[]).length===0');
 await client.evaluate('__fixture.right.getState().setCollapsed(false);__fixture.frames()');
 await check('reopening reveals one remembered Emulator child','document.querySelectorAll("[data-tool]").length===1&&document.querySelector("[data-tool=emulator]")?.closest("section").dataset.row==="row-a"');
 await client.evaluate('__fixture.rows.setState({activeKey:"mixed"});__fixture.frames()');
 await check('workspace switch moves the current child to its exact owner and independent selection','document.querySelectorAll("[data-tool]").length===1&&document.querySelector("[data-tool=browser]")?.closest("section").dataset.row==="mixed"&&!document.querySelector("section[data-row=row-a] [data-tool]")&&!!document.querySelector("[data-child$=browser]")');
 await client.evaluate('__fixture.right.getState().setView("git");__fixture.frames()');
 await check('unavailable remembered Git reports actual Browser fallback without rewriting saved choice','__fixture.right.getState().current().view==="git"&&document.querySelector(".right-panel").dataset.view==="browser"&&document.querySelector("section[data-row=mixed] [data-tool]").dataset.tool==="browser"');
 await client.evaluate('__fixture.rows.setState({activeKey:"row-a"});__fixture.frames()');
 await check('return restores row A selected name without accumulating visited tools','document.querySelectorAll("[data-tool]").length===1&&document.querySelector("section[data-row=row-a] [data-tool=emulator]")!==null&&__fixture.launches===0&&(__fixture.stops||[]).length===0');
 for(const theme of ['graphite','light']){await client.evaluate('document.documentElement.dataset.theme='+JSON.stringify(theme));await client.evaluate('__fixture.frames()');const shot=await client.call('Page.captureScreenshot',{format:'png'});fs.writeFileSync(path.join(artifact,'sidebar-tools-'+theme+'.png'),Buffer.from(shot.data,'base64'));}
 await client.evaluate('__fixture.root.unmount();__fixture.frames()');
 await check('unmounted right panel cannot leave a selected child or issue shutdown','__fixture.right.getState().displayedView===null&&!document.querySelector("[data-tool]")&&(__fixture.stops||[]).length===0');
 await client.evaluate('__fixture.sidebarRoot.unmount();__fixture.frames()');assert.deepEqual(results.errors,[]);results.pass=true;
}
async function runRightPanel(){
 await until('!!document.querySelector(".right-panel")&&__fixture.right.getState().workspaceId==="row:row-a"','right panel mounted');
 await check('Emulator icon is after the existing tools and stays lazy until selected','[...document.querySelectorAll(".rp-tab")].map(b=>b.getAttribute("aria-label")).join() === "Browser,Editor,Git,Skills,Emulator"&&!document.querySelector(".android-preview-panel")');
 await check('legacy migration removes only Emulator presentation without changing workspace ownership','!__fixture.model.getNodeById("legacy-emulator")&&!!__fixture.model.getNodeById("keep-board")&&__fixture.rows.getState().activeKey==="row-a"&&__fixture.rows.getState().entries.length===2&&__fixture.rows.getState().entries.find(r=>r.key==="mixed").name==="My notes"&&__fixture.rows.getState().entries.every(r=>!r.contents.includes("emulator"))&&__fixture.launches===0');
 await click('document.querySelector(".rp-tab[data-variant=emulator]")');await until('!!document.querySelector(".android-preview-panel")&&!__fixture.store.getState().isRefreshingDevices','single emulator panel');
 await check('Emulator opens in the actual right view without creating another workspace','document.querySelectorAll(".android-preview-panel").length===1&&document.querySelector(".rp-tab[data-active=true]").textContent.trim()==="Emulator"&&__fixture.rows.getState().entries.length===2&&__fixture.rows.getState().activeKey==="row-a"&&__fixture.crashes.size===1');
 await client.evaluate('__fixture.panel=document.querySelector(".android-preview-panel");__fixture.preAvdCalls=__fixture.avdCalls');
 await click('document.querySelector(".rp-tab[data-variant=browser]")');await click('document.querySelector(".rp-tab[data-variant=emulator]")');
 await check('switching tools reuses one mounted Android owner and its crash listener','document.querySelector(".android-preview-panel")===__fixture.panel&&__fixture.crashes.size===1&&__fixture.launches===0&&(__fixture.stops||[]).length===0');
 await client.evaluate('__fixture.rows.setState({activeKey:"mixed"});__fixture.frames()');await until('__fixture.right.getState().workspaceId==="row:mixed"','second row scope');
 await check('another workspace remembers an independent right-panel view','__fixture.right.getState().current().view==="browser"&&!document.querySelector(".android-preview-panel")');
 await click('document.querySelector(".rp-tab[data-variant=skills]")');await client.evaluate('__fixture.rows.setState({activeKey:"row-a"});__fixture.frames()');await until('__fixture.right.getState().workspaceId==="row:row-a"','return scope');
 await check('returning restores the first workspace selection without a second Emulator instance','__fixture.right.getState().current().view==="emulator"&&__fixture.right.getState().states["row:mixed"].view==="skills"&&document.querySelectorAll(".android-preview-panel").length===1');
 await client.evaluate('__fixture.rows.getState().morphActive("emulator");__fixture.rows.getState().goToTool("emulator");__fixture.frames()');
 await check('legacy workspace routes select the right panel without changing or adding a row','__fixture.rows.getState().entries.length===2&&__fixture.rows.getState().activeKey==="row-a"&&__fixture.right.getState().current().view==="emulator"');
 await check('persisted legacy-only rows are filtered while mixed content survives','(()=>{const r=__fixture.parseRows({entries:[{key:"old",kind:"emulator",contents:["emulator"],name:"SpaleEmulator"},{key:"keep",kind:"board",contents:["board","emulator"],name:"Custom",renamed:true}],activeKey:"old"});return r.entries.length===1&&r.entries[0].key==="keep"&&r.entries[0].name==="Custom"&&r.entries[0].contents.join()==="board"})()');
 for(const theme of ['graphite','light']){await client.evaluate('document.documentElement.dataset.theme='+JSON.stringify(theme));await client.evaluate('__fixture.frames()');const shot=await client.call('Page.captureScreenshot',{format:'png'});fs.writeFileSync(path.join(artifact,'right-emulator-'+theme+'.png'),Buffer.from(shot.data,'base64'));}
 await client.evaluate('__fixture.right.getState().setWidth(300);__fixture.frames()');
 await check('narrow panel keeps every internal Android tool reachable by horizontal scrolling','(()=>{const panel=document.querySelector(".right-panel").getBoundingClientRect(),nav=document.querySelector(".adp-nav-tabs"),last=nav.lastElementChild;last.scrollIntoView({block:"nearest",inline:"end"});return nav.clientWidth<=panel.width&&nav.scrollWidth>=nav.clientWidth&&getComputedStyle(nav).overflowX==="auto"})()');
 await client.evaluate('__fixture.root.unmount();__fixture.frames()');await check('panel removal releases its listener without shutting down an emulator','__fixture.crashes.size===0&&(__fixture.stops||[]).length===0');assert.deepEqual(results.errors,[]);results.pass=true;
}
async function runStopFallback(){
 await client.evaluate('(()=>{const f=__fixture;f.phone=f.devices[0];f.target={id:"emulator-5554",name:"Galaxy",type:"emulator",avdName:"Galaxy_Nexus_API_37",status:"online",bootCompleted:true};f.devices=[f.phone,f.target];f.seedAndroid({devices:f.devices,selectedDeviceId:f.target.id,emulatorBoot:null});})()');
 await click('[...document.querySelectorAll(".adp-nav-tab")].find(b=>b.textContent==="Preview")');await until('!!document.querySelector(".ldm-btn-stop")&&!document.querySelector(".ldm-connecting")','emulator preview');
 await client.evaluate('__fixture.beforeStopStarts=__fixture.mirrorStarts.length');await click('document.querySelector(".ldm-btn-stop")');await until('!__fixture.store.getState().stoppingEmulator&&__fixture.store.getState().selectedDeviceId==="phone"','automatic fallback selection');
 await check('explicit Stop survives deviceId boundary remount and does not start the fallback phone','__fixture.store.getState().previewManuallyStopped&&__fixture.mirrorStarts.length===__fixture.beforeStopStarts&&document.querySelector(".ldm-btn-start").textContent.trim()==="Start Preview"&&!document.querySelector(".ldm-btn-stop")');
 await click('[...document.querySelectorAll(".adp-nav-tab")].find(b=>b.textContent==="Devices")');await click('[...document.querySelectorAll(".adp-nav-tab")].find(b=>b.textContent==="Preview")');
 await check('reopening Preview retains explicit Stop without another native shutdown','__fixture.mirrorStarts.length===__fixture.beforeStopStarts&&__fixture.stops.length===1&&!document.querySelector(".ldm-btn-stop")');
 await click('document.querySelector(".ldm-btn-start")');await until('!!document.querySelector(".ldm-btn-stop")&&!document.querySelector(".ldm-connecting")','explicit phone Start');
 await check('explicit Start clears the latch and previews the selected connected phone','!__fixture.store.getState().previewManuallyStopped&&__fixture.mirrorStarts.at(-1)==="phone"&&__fixture.mirrorStarts.length===__fixture.beforeStopStarts+1');
 await click('document.querySelector(".ldm-btn-stop")');await check('physical Stop also remains paused and never shuts down Android','__fixture.store.getState().previewManuallyStopped&&__fixture.stops.length===1&&__fixture.store.getState().devices.some(d=>d.id==="phone")');
 await client.evaluate('__fixture.devices=[__fixture.phone,__fixture.target];__fixture.seedAndroid({devices:__fixture.devices});__fixture.store.getState().selectDevice(__fixture.target.id)');await until('!!document.querySelector(".ldm-btn-stop")&&!document.querySelector(".ldm-connecting")','explicit emulator selection');
 await check('a deliberate device selection may start its preview again','!__fixture.store.getState().previewManuallyStopped&&__fixture.mirrorStarts.at(-1)==="emulator-5554"&&__fixture.stops.length===1');
 await client.evaluate('__fixture.root.unmount();__fixture.frames()');await check('closing the restarted view stops only the stream','__fixture.stops.length===1');assert.deepEqual(results.errors,[]);results.pass=true;
}
async function runEvents(){
 await until('__fixture.crashes.size===2','Panel and notification crash subscriptions');
 await client.evaluate('__fixture.seedAndroid({emulatorBoot:{avdName:"Legacy_AVD",status:"booting",startedAt:1}});for(const cb of __fixture.crashes)cb({avdName:"Legacy_AVD",error:"Emulator exited (code 1)"});__fixture.frames()');
 await check('object-shaped native crash renders the actual notification actor safely','document.querySelector(".zenith-notification-actor")?.textContent==="Legacy_AVD"&&document.querySelector(".zenith-notification-body")?.textContent.includes("code 1")&&document.querySelector(".android-preview-panel")!==null');
 await client.evaluate('__fixture.notifications.getState().clearAll();__fixture.seedAndroid({emulatorBoot:{avdName:"Current_AVD",status:"booting",startedAt:2}});for(const cb of __fixture.crashes)cb("Current_AVD","Emulator exited (code 2)");__fixture.frames()');
 await check('positional native crash renders the same real toast actor and reason','document.querySelector(".zenith-notification-actor")?.textContent==="Current_AVD"&&document.querySelector(".zenith-notification-body")?.textContent.includes("code 2")');
 await client.evaluate('__fixture.notifications.getState().clearAll();for(const cb of __fixture.crashes)cb({avdName:{bad:true},error:{bad:true}});__fixture.frames()');
 await check('malformed crash payload cannot create an invalid React child','!document.querySelector(".zenith-notification")&&document.querySelector(".android-preview-panel")!==null');
 await client.evaluate('__fixture.launchMode=true;__fixture.nextLaunchId="run-current";__fixture.store.getState().setEmulatorOwner("row:events");__fixture.store.getState().launchEmulator("Tracked_AVD")');
 await client.evaluate('for(const cb of __fixture.crashes){cb("Tracked_AVD","stale-old-run","run-old");cb({avdName:"Tracked_AVD",error:"stale-tokenless"});}__fixture.frames()');
 await check('old or tokenless crash cannot change a newer owned run or show a toast','!document.querySelector(".zenith-notification")&&!(__fixture.store.getState().emulatorBoot.error||"").includes("stale")');
 await client.evaluate('for(const cb of __fixture.crashes)cb({avdName:"Tracked_AVD",error:"Current tracked exit",launchId:"run-current"});__fixture.frames()');
 await check('object crash launch identity reaches both real Panel state and notification','__fixture.store.getState().emulatorBoot.error==="Current tracked exit"&&document.querySelector(".zenith-notification-actor")?.textContent==="Tracked_AVD"&&document.querySelector(".zenith-notification-body")?.textContent.includes("Current tracked exit")');
 await client.evaluate('__fixture.notifications.getState().clearAll();for(const cb of __fixture.crashes)cb("Tracked_AVD","Current positional exit","run-current");__fixture.frames()');
 await check('third positional launch identity remains idempotent across two subscribers','__fixture.store.getState().emulatorBoot.error==="Current positional exit"&&document.querySelector(".zenith-notification-body")?.textContent.includes("Current positional exit")');
 await client.evaluate('__fixture.releaseNotifications();__fixture.root.unmount();__fixture.notificationRoot.unmount();__fixture.frames()');
 await check('crash listeners release on close','__fixture.crashes.size===0');assert.deepEqual(results.errors,[]);results.pass=true;
}
async function main(){
const{createServer}=await import('vite');server=await createServer({configFile:path.join(repo,'vite.renderer.config.ts'),cacheDir:path.join(artifact,'vite-cache'),server:{host:'127.0.0.1',port:0,hmr:false},logLevel:'warn',optimizeDeps:{noDiscovery:true,include:['react','react-dom/client','lucide-react','zustand']},plugins:[{name:'avd-create-fixture',enforce:'pre',transform(code,id){const p=id.split('?')[0].replaceAll('\\','/');if(originals[p])return originals[p];for(const[key,value]of Object.entries(stubs))if(p.endsWith(key))return value;},configureServer(s){s.middlewares.use(async(req,res,next)=>{if(req.url!='/__avd.html')return next();res.setHeader('Content-Type','text/html');res.end(await s.transformIndexHtml(req.url,html));});}}]});await server.listen();const port=server.httpServer.address().port;
const profile=path.join(artifact,'profile');browser=spawn(chrome,['--headless=new','--remote-debugging-port=0','--user-data-dir='+profile,'--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-extensions','--window-size=1050,850','about:blank'],{windowsHide:true,stdio:['ignore','ignore','pipe']});
const portFile=path.join(profile,'DevToolsActivePort');for(let n=0;n<100&&!fs.existsSync(portFile);n++)await delay(100);const cdp=fs.readFileSync(portFile,'utf8').split('\n')[0];const targets=await(await fetch('http://127.0.0.1:'+cdp+'/json/list')).json();client=await connect(targets.find(t=>t.type==='page'));await client.call('Runtime.enable');await client.call('Page.enable');await client.call('Page.navigate',{url:'http://127.0.0.1:'+port+'/__avd.html'});
if(emulatorOwnersMode){await runEmulatorOwners();return;}
if(ownersMode){await runOwners();return;}
if(sidebarWheelMode){await runSidebarWheel();return;}
if(sidebarToolsMode){await runSidebarTools();return;}
if(rightPanelMode){await runRightPanel();return;}
await until('!!document.querySelector(".android-preview-panel")&&!__fixture.store.getState().isRefreshingDevices','Devices initial discovery');
if(fallbackMode){await runStopFallback();return;}
if(eventsMode){await runEvents();return;}
if(offlineStopMode){await runStopWithoutAdb();return;}
if(reconcileMode){await runStopReconcile();return;}
if(stopMode){await runStop();return;}
if(launchMode){await runLaunch();return;}
await wizard();
await check('actual wizard derives the selected profile/API name','document.querySelector(".adp-wizard input").value==="pixel_8_API_35"');
await client.evaluate('(()=>{const f=__fixture;f.avdGate=new Promise(r=>f.releaseOld=r);f.store.getState().refreshDevices();})()');
await until('__fixture.store.getState().isRefreshingDevices','precreation discovery');
await click(footerButton('Create Emulator'));
await check('creation does not expose Done before the postcreation catalogue is ready','__fixture.creates.length===1&&!'+footerButton('Done')+'&&document.querySelector(".adp-wizard-footer").textContent.includes("Creating")');
await client.evaluate('__fixture.releaseOld([]);__fixture.frames()');
await until('!!'+footerButton('Done'),'fresh postcreation catalogue');
await check('fresh discovery replaces a stale pending empty result before success','__fixture.store.getState().avds.some(a=>a.name==="pixel_8_API_35")&&document.querySelector(".adp-result-banner.success").textContent.includes("created successfully")');
await click(footerButton('Done'));
await check('Done shows the created emulator immediately without launching it','!document.querySelector(".adp-wizard")&&[...document.querySelectorAll(".adp-device-list")].some(e=>e.textContent.includes("pixel_8_API_35"))&&!document.querySelector(".adp-content").textContent.includes("No emulators")&&__fixture.launches===0');
let shot=await client.call('Page.captureScreenshot',{format:'png'});fs.writeFileSync(path.join(artifact,'created-emulator-devices.png'),Buffer.from(shot.data,'base64'));
await client.evaluate('__fixture.deviceFailure=true;__fixture.avds.push({name:"Another_AVD"});__fixture.store.getState().refreshDevices()');
await check('ADB failure keeps the selected phone and accepts a successful AVD catalogue','__fixture.store.getState().selectedDeviceId==="phone"&&__fixture.store.getState().devices[0].id==="phone"&&__fixture.store.getState().avds.length===2');
await client.evaluate('__fixture.avdFailure=true;__fixture.store.getState().refreshDevices()');
await check('discovery error retains cached emulators and displays Retry','__fixture.store.getState().avds.length===2&&document.querySelector(".adp-content [role=alert]").textContent.includes("Emulator discovery failed")&&[...document.querySelectorAll(".adp-content button")].some(b=>b.textContent==="Retry")');
await client.evaluate('__fixture.deviceFailure=false;__fixture.avdFailure=false;__fixture.store.getState().refreshDevices()');
await check('successful retry clears the catalogue error without losing selection','!__fixture.store.getState().avdsError&&__fixture.store.getState().selectedDeviceId==="phone"');
await wizard();await client.evaluate('__fixture.createFailure=true');await click(footerButton('Create Emulator'));
await check('native creation failure never renders success or Done','!'+footerButton('Done')+'&&document.querySelector(".adp-wizard .adp-result-banner.error").textContent.includes("exited 7")');
await client.evaluate('__fixture.createFailure=false;__fixture.omitCreated=true;__fixture.avds=[]');await click(footerButton('Create Emulator'));
await until('!!'+footerButton('Done'),'unconfirmed creation status');
await check('unconfirmed native success shows an honest warning and prevents repeat creation','!document.querySelector(".adp-wizard .adp-result-banner.success")&&document.querySelector(".adp-wizard .adp-result-banner.error").textContent.includes("not visible")&&!'+footerButton('Create Emulator'));
await click(footerButton('Done'));await client.evaluate('__fixture.avdFailure=true;__fixture.store.getState().refreshDevices()');
await check('failed empty discovery does not claim there are no emulators','document.querySelector(".adp-content").textContent.includes("Emulator list unavailable")&&!document.querySelector(".adp-content").textContent.includes("No emulators")');
await client.evaluate('__fixture.root.unmount();__fixture.frames()');assert.deepEqual(results.errors,[]);results.pass=true;
}
main().catch(e=>{results.pass=false;results.error=e.stack;console.error(e);process.exitCode=1;}).finally(async()=>{if(client){try{await client.call('Browser.close');}catch{}client.close();}if(browser)browser.kill();if(server)await server.close();fs.writeFileSync(path.join(artifact,'results.json'),JSON.stringify(results,null,2));console.log(JSON.stringify(results));});
