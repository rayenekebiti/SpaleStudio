// A tile keeps the permission mode its agent shows (lib/agent-mode-memory.ts), driven in the real TerminalPanel:
// Claude Code's mode line under its input box, as Claude Code 2.1.345 drew it, changed the way Shift+Tab in its
// own terminal changes it. What the tile keeps is what the project saves (`buildTerminalConfigs`) and a restore
// starts the agent with (`App.tsx`; the flags are checked in check-agent-permission-menu.ts).
// Run it on its own (node scripts/check-tile-mode-browser.cjs) or as check-terminal-panel-browser.cjs --tile-mode.
const assert = require('node:assert/strict');

module.exports = async function runTileMode({client,check,until,delay,results}) {
  const SETTLED = 700;
  await client.evaluate(`(async()=>{const f=__fixture;
    f.session={...f.session,type:'agent',cliId:'claude',name:'Claude'};f.chrome=true;
    f.store.setState({sessions:[f.session]});f.render();await f.frames();
    f.swarmStore=(await import('/stores/swarm-store.ts')).useSwarmStore;
    f.tile=()=>{const s=f.store.getState().sessions.find(x=>x.id===f.session.id);return JSON.stringify({autoAccept:!!s.autoAccept,permission:s.permission??null});};
    f.shield=()=>document.querySelector('[aria-label="Toggle auto mode"]')?.classList.contains('auto-accept-active')??null;
    const rule=()=>'\\u2500'.repeat(f.term().cols);
    // Claude Code's screen: what is above its box, the box with its prompt, and the row under the box.
    f.claude=(under,{above=[],prompt='\\u276f '}={})=>f.output('\\x1b[2J\\x1b[H'+['','  Hello.','',...above,rule(),prompt,rule(),under].join('\\r\\n'));
  })()`);
  await until('!!__fixture.term()&&__fixture.shield()!==null','Claude tile with its header');
  const line = {
    manual: '  ⏸ manual mode on · ? for shortcuts · ← for agents',
    edits: '  ⏵⏵ accept edits on (shift+tab to cycle) · ← for agents',
    plan: '  ⏸ plan mode on (shift+tab to cycle)',
    auto: '  ⏵⏵ auto mode on (shift+tab to cycle) · ← for agents',
    skip: '  ⏵⏵ bypass permissions on (shift+tab to cycle) · ← for agents',
  };
  const show = async (under, options) => {
    await client.evaluate(`__fixture.claude(${JSON.stringify(under)},${JSON.stringify(options ?? {})});__fixture.frames()`);
    await delay(SETTLED);
  };
  const tile = (want) => JSON.stringify(want);

  await client.evaluate(`__fixture.output('\\x1b]0;Claude Code\\x07');__fixture.frames()`);
  await show(line.manual);
  await client.evaluate(`__fixture.output('\\x1b]0;\\u2733 Claude Code\\x07');__fixture.frames()`);
  await delay(SETTLED);
  await check('a Claude tile in manual mode keeps no automatic mode', `__fixture.tile()===${JSON.stringify(tile({autoAccept:false,permission:null}))}&&__fixture.shield()===false`);

  await show(line.skip);
  await check('Shift+Tab to bypass in its terminal: the tile keeps bypass', `__fixture.tile()===${JSON.stringify(tile({autoAccept:true,permission:null}))}`);
  await check('its shield shows an automatic mode', '__fixture.shield()===true');

  await show('  esc to interrupt');
  await check('another line under the box changes nothing', `__fixture.tile()===${JSON.stringify(tile({autoAccept:true,permission:null}))}`);

  await show(line.auto);
  await check('auto mode is kept as auto, not as bypass', `__fixture.tile()===${JSON.stringify(tile({autoAccept:false,permission:'auto'}))}`);
  await check('the shield shows auto mode as automatic', '__fixture.shield()===true');

  await show(line.plan);
  await check('plan mode keeps the mode the tile had', `__fixture.tile()===${JSON.stringify(tile({autoAccept:false,permission:'auto'}))}`);

  await show(line.edits);
  await check('accept edits is kept', `__fixture.tile()===${JSON.stringify(tile({autoAccept:false,permission:'edits'}))}`);

  await show(line.manual);
  await check('back to manual: nothing automatic is kept', `__fixture.tile()===${JSON.stringify(tile({autoAccept:false,permission:null}))}&&__fixture.shield()===false`);

  await show(line.manual, { above: [line.skip] });
  await check('a mode line in the conversation above the box is not taken', `__fixture.tile()===${JSON.stringify(tile({autoAccept:false,permission:null}))}`);

  await show(line.skip, { prompt: '  Do you want to proceed?' });
  await check('a row under a box that is not the prompt is not taken', `__fixture.tile()===${JSON.stringify(tile({autoAccept:false,permission:null}))}`);

  await client.evaluate(`__fixture.swarmStore.setState(s=>({swarms:{...s.swarms,fixture:{workspaceId:'fixture',agents:[{id:'a1',sessionId:__fixture.session.id}]}}}))`);
  await show(line.skip);
  await check('a Swarm agent\'s terminal is left to the Swarm', `__fixture.tile()===${JSON.stringify(tile({autoAccept:false,permission:null}))}`);
  await client.evaluate(`__fixture.swarmStore.setState(s=>{const swarms={...s.swarms};delete swarms.fixture;return{swarms};})`);

  assert.deepEqual(results.errors, [], 'No browser runtime exceptions');
  assert.deepEqual(results.failures, [], 'All tile mode assertions passed');
  results.pass = true;
};

if(require.main===module){
  const path=require('node:path');
  const {spawnSync}=require('node:child_process');
  const run=spawnSync(process.execPath,[path.join(__dirname,'check-terminal-panel-browser.cjs'),'--tile-mode',...process.argv.slice(2)],{stdio:'inherit',windowsHide:true});
  process.exitCode=run.status??1;
}
