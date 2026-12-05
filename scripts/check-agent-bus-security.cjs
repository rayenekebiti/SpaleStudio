const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../src-tauri/src/agentbus.rs'), 'utf8');
const helper = source.match(/const HELPER_SCRIPT: &str = r#"([\s\S]*?)"#;/)[1];
const base = { SPALE_BUS_URL:'http://127.0.0.1:43210', SPALE_BUS_TOKEN:'fixture-local-token', SPALE_AGENT_ID:'fixture-generation' };
let checks = 0;
async function run(args, env = {}, failure = false) {
  const calls = [], output = [];
  return new Promise((resolve, reject) => {
    const stopped = {};
    try {
      vm.runInNewContext(helper, {
        URL, AbortSignal,
        process: { env: { ...base, ...env }, argv:['node','helper',...args], exit(code) {
          resolve({code,calls,output:output.join('\n')});
          if (!calls.length) throw stopped;
        } },
        console: { log: x=>output.push(String(x)), error:x=>output.push(String(x)) },
        fetch: async (url, options) => {
          calls.push({url,options});
          if (failure) throw Error('fixture-private-detail-must-not-leak');
          return {status:200,text:async()=>JSON.stringify({ok:true,status:'pending'})};
        },
      });
    } catch(e) { if(e !== stopped) reject(e); }
  });
}
function check(name, fn) { fn(); checks++; console.log('PASS '+name); }
(async()=>{
  for (const endpoint of ['https://remote.example','http://127.0.0.1.evil.example:43210',
    'http://localhost:43210','http://[::1]:43210','http://user:pass@127.0.0.1:43210',
    'http://127.0.0.1:43210/path','http://127.0.0.1:43210/?key=secret',
    'http://127.0.0.1:43210/#secret','file:///secret','not-a-url']) {
    const r = await run(['permissions','list'],{SPALE_BUS_URL:endpoint});
    check('refuse noncanonical bus endpoint '+endpoint.split('?')[0],()=>{assert.equal(r.code,1);assert.equal(r.calls.length,0)});
  }
  for (const key of Object.keys(base)) {
    const r=await run(['permissions','list'],{[key]:''});
    check('missing '+key+' fails closed',()=>{assert.equal(r.code,1);assert.equal(r.calls.length,0)});
  }
  const request=await run(['permissions','request','workspace.browser','allow'],{
    ANTHROPIC_API_KEY:'fixture-provider-secret',SPALE_SERVER_KEY:'fixture-server-secret',
  });
  check('permission request carries only local credentials and a typed proposal',()=>{
    assert.equal(request.code,0);assert.equal(request.calls.length,1);
    const {url,options}=request.calls[0];
    assert.equal(url,'http://127.0.0.1:43210/workspace');
    assert.deepEqual(JSON.parse(options.body),{action:'permissions',operation:'request',key:'workspace.browser',value:'allow',id:'workspace.browser'});
    assert.equal(options.headers['x-spale-token'],base.SPALE_BUS_TOKEN);
    assert.equal(options.headers['x-spale-agent'],base.SPALE_AGENT_ID);
    assert(!JSON.stringify(request.calls).includes('fixture-provider-secret'));
    assert(!JSON.stringify(request.calls).includes('fixture-server-secret'));
    assert.equal(options.redirect,'error');assert(options.signal instanceof AbortSignal);
  });
  for (const operation of ['approve','decide','set','update']) {
    const r=await run(['permissions',operation,'cli.mode','skip']);
    check('helper cannot '+operation+' its own permission',()=>{assert.equal(r.code,1);assert.equal(r.calls.length,0)});
  }
  const failed=await run(['permissions','status','request-id'],{},true);
  check('connection or redirect failure returns no approval and no private error detail',()=>{
    assert.equal(failed.code,1);assert(failed.output.includes('No permission was granted'));
    assert(!failed.output.includes('fixture-private-detail'));assert(!failed.output.includes(base.SPALE_BUS_TOKEN));
  });
  console.log(checks+' bus helper security checks passed.');
})().catch(e=>{console.error(e);process.exitCode=1});
