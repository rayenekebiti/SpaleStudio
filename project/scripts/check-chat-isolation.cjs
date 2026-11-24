const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),ts=require('typescript');
const root=path.resolve(__dirname,'..');let checks=0;const calls=[];
function check(name,value){assert.ok(value,name);checks++;console.log('PASS '+name)}
function evaluate(file,imports={}){const source=fs.readFileSync(path.join(root,file),'utf8').replaceAll('import.meta.hot','undefined');const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;const module={exports:{}};new Function('require','module','exports',code)(name=>name in imports?imports[name]:require(name),module,module.exports);return module.exports}
const helper=evaluate('src/renderer/lib/chat-dock-layout.ts');
const tab=(id,component,config)=>({type:'tab',id,component,config});
const input={global:{splitterSize:8},layout:{type:'row',children:[{type:'tabset',id:'keep',selected:2,weight:70,children:[tab('a','editor',{filePath:'a.ts'}),tab('dock_spale_chat','old',{chatThreadId:'private-id'}),tab('b','spalecontest-memory',{toolWindowState:{note:'keep'}})]}]},borders:[{type:'border',selected:0,children:[tab('legacy-custom-chat','spale-chat',{chatThreadId:'other'}),tab('explorer','explorer')]}],popouts:{old:{layout:{type:'row',children:[{type:'tabset',children:[tab('old-chat','spale-chat')]}]}}}};
const before=JSON.stringify(input),result=helper.withoutChatDockTabs(input);
check('legacy Chat nodes never survive workspace layout, borders or popouts',!JSON.stringify(result).includes('chatThreadId')&&!JSON.stringify(result).includes('spale-chat')&&!JSON.stringify(result).includes('dock_spale_chat'));
check('filter preserves original input and unrelated selected window/config/weight',JSON.stringify(input)===before&&result.layout.children[0].selected===1&&result.layout.children[0].children[1].config.toolWindowState.note==='keep'&&result.layout.children[0].weight===70&&result.borders[0].children[0].id==='explorer');
const source=ts.createSourceFile('dock.ts',fs.readFileSync(path.join(root,'src/renderer/stores/dock-store.ts'),'utf8'),ts.ScriptTarget.Latest,true);let factory;function walk(n){if(ts.isPropertyAssignment(n)&&n.name.getText(source)==='toJson')factory=n.initializer.getText(source);ts.forEachChild(n,walk)}walk(source);assert.ok(factory);
const code=ts.transpileModule('module.exports='+factory,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;const moduleObject={exports:null};new Function('module','get','withoutChatDockTabs',code)(moduleObject,()=>({model:{toJson:()=>input}}),helper.withoutChatDockTabs);
check('actual dock serialization guards even a directly injected legacy model',!JSON.stringify(moduleObject.exports()).includes('chatThreadId'));
let ids=['old-float'];global.window={spalestudio:{floatCreate:async()=>{calls.push('create');return true},floatGetIds:async()=>ids,floatRequestDockBack:async id=>{calls.push('return:'+id);floating.useFloatingStore.getState()._handleDockBackReceived(id,'spale-chat',{chatThreadId:'old'});ids=[]}}};
const floating=evaluate('src/renderer/stores/floating-store.ts',{'../lib/chat-dock-layout':helper,'./toast-store':{useToastStore:{getState:()=>({addToast:()=>{}})}},'../lib/terminal-io':{terminalStartupPresented:()=>false,terminalStartupScope:()=>null},
 '../lib/browser/floating-terminal-owner':{captureFloatingTerminalOwner:()=>{throw Error('Chat undock reached terminal owner capture')}}});
(async()=>{
 const panel={panelId:'old-float',component:'spale-chat',config:{chatThreadId:'old'},alwaysOnTop:false},editor={panelId:'keep-editor',component:'editor',config:{filePath:'keep.ts',content:'omit from metadata'},alwaysOnTop:true};
 floating.useFloatingStore.setState({floatingPanels:{old:panel,editor}});
 const snapshot=floating.snapshotProjectFloatingPanels();check('project floating snapshot excludes Chat and keeps unrelated editor metadata',snapshot.length===1&&snapshot[0].panelId==='keep-editor'&&snapshot[0].config.filePath==='keep.ts'&&!('content'in snapshot[0].config));
 await floating.restoreProjectFloatingPanels([panel]);await floating.useFloatingStore.getState().undockPanel('dock_spale_chat','spale-chat',panel.config);
 check('legacy restore and explicit undock cannot create a second Chat renderer',calls.length===0);
 const returned=await floating.dockProjectFloatingPanels();check('obsolete floating return is acknowledged but not persisted or adopted',returned.length===0&&calls.join(',')==='return:old-float');
 console.log(checks+' Chat isolation checks passed; no real native processes or user data.');
})().catch(error=>{console.error(error);process.exitCode=1});
