import assert from 'node:assert/strict';
import { createTerminalPreview, createTerminalTextDecoder, extractActivityText, stripTerminalCodes, WORKING_TEXT } from '../src/renderer/lib/swarm/activity-text';

let splits = 0;
const cases: [string, string][] = [
  ['Working\x1b[1G\x1b[2KRead src/alpha.ts', 'Read src/alpha.ts'],
  ['Work\x1b[1GWor\x1b[K\x1b[4Gking\x1b[5Ging', 'Working'],
  ['obsolete very long frame\rRead src/a.ts', 'Read src/a.ts'],
  ['Wrong file\x1b[1GRead src/file.ts\x1b[K', 'Read src/file.ts'],
  ['abcdef\x1b[3G\x1b[KXYZ', 'abXYZ'],
  ['abcdef\x1b[3G\x1b[1KXYZ', '  XYZf'],
  ['abcde\x1b[2DXY', 'abcXY'],
  ['abc\bD', 'abD'],
  ['\x1b[9999999999Ghidden\x1b[1GRead src/a.ts', 'Read src/a.ts'],
];
for (const [input, expected] of cases) {
  for (let i = 0; i <= input.length; i++) {
    const decoder = createTerminalTextDecoder();
    decoder.write(input.slice(0, i)); decoder.write(input.slice(i));
    assert.equal(decoder.readLine(), expected, `split ${i} ${JSON.stringify(input)}`);
    splits++;
  }
  assert.equal(stripTerminalCodes(input), expected);
}
const burst = ['W', 'Wo', 'Wor', 'Work', 'Worki', 'Workin', 'Working'].map(frame => `\x1b[1G\x1b[2K\x1b[33m${frame}\x1b[0m`).join('');
for (let i = 0; i <= burst.length; i++) {
  const preview = createTerminalPreview(3);
  preview.push('Read src/alpha.ts\n');
  preview.push(burst.slice(0, i)); preview.push(burst.slice(i));
  assert.deepEqual(preview.read(), ['Read src/alpha.ts', WORKING_TEXT]);
  splits++;
}
const preview = createTerminalPreview(2);
for (const char of burst) preview.push(char);
assert.deepEqual(preview.read(), [WORKING_TEXT], 'byte-sized chunks, no final newline');
for (const noise of ['rking', 'king ing•', 'kinging', 'ing ngg 8 W Wo•Wor •Work 9•W']) assert.equal(extractActivityText(noise), WORKING_TEXT);
assert.equal(extractActivityText('Read source files and investigate renderer state.', 30), 'Read source files and...');
assert.equal(extractActivityText('a'.repeat(100), 30), 'a'.repeat(27) + '...');
assert.equal(extractActivityText('Read src/WorkingDirectory.ts'), 'Read src/WorkingDirectory.ts');
assert.equal(stripTerminalCodes('Read first\r\nRead second\r\n'), 'Read first\nRead second\n');
const longHistory = Array.from({length: 100}, (_, i) => `Read src/file${i}.ts\n`).join('');
assert.equal(stripTerminalCodes(longHistory), longHistory, 'one-shot stripper preserves all supplied lines');
const bounded = createTerminalTextDecoder();
bounded.write(('x'.repeat(9000) + '\n').repeat(80) + 'y'.repeat(9000));
assert.ok(bounded.read().length <= 16384, 'painted state remains bounded');
assert.equal(createTerminalPreview(3).read().length, 0, 'a new session has no old frames');
console.log(`PASS spinner repaint: ${splits} split boundaries, byte chunks, CSI/CR editing, saved screenshot fragments, word truncation and bounded session state.`);

async function monitorPath() {
  const { build } = await import('esbuild');
  const vm = await import('node:vm');
  const bundle = await build({entryPoints:['src/renderer/lib/swarm/activity-monitor.ts'],bundle:true,write:false,platform:'node',format:'cjs',define:{'process.env.NODE_ENV':'"production"'},plugins:[{name:'monitor-io',setup(p){
    p.onResolve({filter:/^\.\/(terminal-feed|fs)$/}, a => a.importer.replaceAll('\\','/').endsWith('/activity-monitor.ts') ? {path:a.path,namespace:'fixture'} : undefined);
    p.onLoad({filter:/.*/,namespace:'fixture'}, a => ({contents:a.path==='./terminal-feed' ? 'export const onTerminalData=fn=>(fixture.data=fn,()=>{});export const onTerminalExit=fn=>(fixture.exit=fn,()=>{});export const onTerminalInput=fn=>(fixture.input=fn,()=>{});' : 'export const hasProcessProbe=()=>false;export const processHasChildren=async()=>null;'}));
  }}]});
  let now=1000,id=0;
  const timers=new Map<number,{at:number;run:()=>void}>();
  const patches: any[]=[];
  const fixture:any={};
  const module={exports:{} as any};
  vm.runInNewContext(bundle.outputFiles[0].text,{module,exports:module.exports,fixture,console,Date:class extends Date{static now(){return now;}},setTimeout:(run:()=>void,ms:number)=>{timers.set(++id,{at:now+ms,run});return id;},clearTimeout:(id:number)=>timers.delete(id)});
  const advance=async(ms:number)=>{const until=now+ms;for(;;){const next=[...timers].filter(([,v])=>v.at<=until).sort((a,b)=>a[1].at-b[1].at)[0];if(!next)break;now=next[1].at;timers.delete(next[0]);next[1].run();await Promise.resolve();}now=until;};
  const monitor=module.exports.createActivityMonitor({onStatusChange(){},onBatchActivity:(batch:any[])=>patches.push(...batch)});
  monitor.registerAgent({id:'agent',workspaceId:'ws',sessionId:'pty',agentType:'codex',status:'running',createdAt:now});
  fixture.data('pty','Working\x1b[1'); fixture.data('pty','G\x1b[2KRead src/alpha.ts');
  await advance(1100);
  assert.equal(patches.at(-1).activityText,'Read src/alpha.ts');
  fixture.data('pty','\x1b[1G\x1b[2K'+burst);
  await advance(1100);
  assert.equal(patches.at(-1).activityText,WORKING_TEXT,'separate bursts replace the painted row');
  monitor.destroy();
  console.log('PASS production activity monitor: split CSI and repaint remain readable across separately flushed PTY bursts.');
}
void monitorPath().catch(error=>{console.error(error);process.exitCode=1;});
