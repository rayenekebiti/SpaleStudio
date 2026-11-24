const fs=require('node:fs'),assert=require('node:assert/strict'),path=require('node:path');
const root=path.join(__dirname,'..');
const read=p=>fs.readFileSync(path.join(root,p),'utf8');
const hooks=read('src-tauri/src/hooks.rs'),agents=read('src-tauri/src/agenthooks.rs'),addons=read('src-tauri/src/addons_hooks.rs'),main=read('src-tauri/src/main.rs');
const between=(s,a,b)=>s.slice(s.indexOf(a),s.indexOf(b,s.indexOf(a)+a.length));
let n=0;function check(name,condition){assert(condition,name);n++;console.log('PASS '+name);}
const wrapper=between(hooks,'pub(crate) fn remove_addon_entries()','pub fn state()');
check('Claude removal acquires its non-reentrant lock only inside remove_entries',!wrapper.includes('settings_lock().lock()')&&wrapper.includes('remove_entries()'));
check('mixed hook group removal persists inner handler changes',between(agents,'fn uninstall_json(','fn installed_json(').includes('kept.as_slice() != list.as_slice()'));
const deps=between(agents,'pub(crate) fn addon_dependencies(','/// Inspect only owned configuration');
const shimProbe=between(agents,'fn observation_script_configuration()','pub(crate) fn addon_dependencies(');
const shimCall=deps.indexOf('let shim=observation_script_configuration();');
check('every provider preflights the shim every installer writes',shimProbe.includes('join(MARKER_HOOK)')&&shimCall>deps.indexOf('let relay=crate::hooks::addon_relay_configuration();')&&deps.indexOf('let relay=')>deps.lastIndexOf('if id==')&&!deps.includes('matches!(id,'));
const status=between(addons,'pub fn status()','pub fn install(');
check('status path does not repair, install, enable or write',!/\b(?:install|write_receipt|ensure_for_swarm|ensure_swarm_listener|write_script)\s*\(/.test(status));
const install=between(addons,'pub fn install(','pub fn uninstall(');
const installWrapper=between(addons,'pub fn install(','fn install_locked(');
const installBody=between(addons,'fn install_locked(','pub fn uninstall(');
const automationSetup=read('src-tauri/src/automation_hooks_setup.rs');
const firstWriter=Math.min(...['crate::agenthooks::install(id)','crate::agenthooks::ensure_addon(id)'].map(w=>{const i=installBody.indexOf(w);return i<0?Infinity:i;}));
check('cross-app lock precedes receipt check and config writes',
  installWrapper.includes('mutation_lock()?')&&installWrapper.indexOf('mutation_lock()?')<installWrapper.indexOf('install_locked(id,emit)')&&
  automationSetup.indexOf('mutation_lock()?')>=0&&automationSetup.indexOf('mutation_lock()?')<automationSetup.indexOf('install_locked(id,emit)')&&
  installBody.indexOf('receipt()?')>=0&&!installBody.includes('mutation_lock()')&&
  installBody.indexOf('write_receipt(&doc)?')>=0&&firstWriter!==Infinity&&installBody.indexOf('write_receipt(&doc)?')<firstWriter);
check('successful install checks actual resulting configuration',install.includes('if current.state!="current"'));
check('managed removal cannot fall through to legacy reinstall on startup',main.includes('else if !addons_hooks::is_managed_bundle() && hooks::is_installed()'));
const readiness=between(addons,'pub fn ensure_ready_for_swarm(','pub fn install(');
check('missing/removed/outdated runtime hooks never reinstall themselves',readiness.includes('state.state!="current"')&&readiness.includes('ensure_existing_listener(emit)')&&!/\b(?:install|ensure_for_swarm|write_receipt|ensure_swarm_listener)\s*\(/.test(readiness));
check('native Swarm dispatch uses check-only readiness',between(main,'"swarmHooksEnsure" =>','"addonsHooksStatus"').includes('addons_hooks::ensure_ready_for_swarm('));
const existing=between(hooks,'pub fn ensure_existing_listener(','fn ensure_listening(');
check('runtime listener selects non-preparing path',existing.includes('ensure_listening_with(emit, false)'));
const existingBranch=between(hooks,'    let expected = if prepare {','    let listener = TcpListener::bind');
const readBranch=existingBranch.slice(existingBranch.indexOf('    } else {'));
check('non-preparing listener branch cannot write script or token',readBranch.includes('read_notify_file()')&&!/\b(?:ensure_relay|token|write_script|set_enabled_flag)\s*\(/.test(readBranch));
const relayState=between(hooks,'pub(crate) fn addon_relay_configuration()','pub(crate) fn addon_configuration()');
check('invalid shared preferences are preserved rather than repaired as empty',relayState.includes('read_text(&token_file())')&&relayState.includes('Configuration::conflict(')&&relayState.includes('Configuration::error(error)')&&!relayState.includes('if script.state != "current"'));
console.log(`\n${n} native source contracts passed; native compiler/runtime not exercised.`);
