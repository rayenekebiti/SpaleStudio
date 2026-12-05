import assert from 'node:assert/strict';
import { codexTerminalArgs, codexTerminalCommand } from '../src/renderer/lib/codex-terminal-launch';
import { resolvedShellCommand, resolvedTerminalLaunch } from '../src/renderer/lib/resource-provider';
import { buildAgentCommand, buildResumeCommand, buildPermissionCommand } from '../src/renderer/lib/swarm/command';

const inline = ['--no-alt-screen'];
const embedded = ['--no-alt-screen', '--no-daemon'];
let passed = 0;
function check(name: string, run: () => void) { run(); passed++; console.log('PASS ' + name); }
check('fresh and resumed Codex 0.157 use terminal scrollback and stay in the host job', () => {
  assert.deepEqual(codexTerminalArgs([], '0.157.0'), embedded);
  assert.deepEqual(codexTerminalArgs(['resume','saved-id'], '0.157.0'), [...embedded,'resume','saved-id']);
  assert.deepEqual(codexTerminalArgs(['fork','saved-id'], '0.157.0'), [...embedded,'fork','saved-id']);
});
check('older and unknown versions never receive the new daemon flag', () => {
  for (const version of [undefined, '0.155.1', '0.156.1', 'unknown']) assert.deepEqual(codexTerminalArgs([],version),inline);
  assert.deepEqual(codexTerminalArgs([],'1.0.0'),embedded);
});
check('explicit alternate-screen and remote choices remain intact', () => {
  for (const setting of ['tui.alternate_screen="always"', 'tui.alternate_screen = "auto"', 'tui.alternate_screen="never"']) {
    assert.deepEqual(codexTerminalArgs(['-c',setting], '0.157.0'), ['--no-daemon','-c',setting]);
  }
  assert.deepEqual(codexTerminalArgs(['--remote','ws://localhost:4444'], '0.157.0'), [...inline,'--remote','ws://localhost:4444']);
});
check('explicit defaults are deduplicated and prompt text is preserved', () => {
  assert.deepEqual(codexTerminalArgs([...embedded,'resume','saved-id'],'0.157.0'), [...embedded,'resume','saved-id']);
  assert.deepEqual(codexTerminalArgs(['-m','gpt-6','Please review the exec command'],'0.157.0'), [...embedded,'-m','gpt-6','Please review the exec command']);
  assert.deepEqual(codexTerminalArgs(['--','exec'],'0.157.0'), [...embedded,'--','exec']);
});
check('exec, Chat adapters, utility commands and help receive no interactive flags', () => {
  for (const command of ['exec','e','review','app-server','exec-server','login','mcp','doctor','help']) {
    const args=['-c','check_for_update_on_startup=false',command];
    assert.deepEqual(codexTerminalArgs(args,'0.157.0'),args);
  }
  for (const flag of ['--help','-h','--version','-V']) assert.deepEqual(codexTerminalArgs([flag],'0.157.0'),[flag]);
});
const resolution={file:'cmd.exe',args:['/d','/s','/c','C:\\Other User\\codex.cmd'],resolvedFrom:'C:\\Other User\\codex.cmd',managedUpdates:true,version:'0.157.0'};
check('fresh/restored direct launch keeps wrapper arguments and update fencing', () => {
  assert.deepEqual(resolvedTerminalLaunch('codex',resolution,['resume','saved-id']),{
    file:resolution.file,args:[...resolution.args,'-c','check_for_update_on_startup=false',...embedded,'resume','saved-id'],
  });
  const other={...resolution,managedUpdates:false,resolvedFrom:'C:\\tools\\claude.cmd'};
  assert.deepEqual(resolvedTerminalLaunch('claude',other,['--resume','saved-id']).args,[...other.args,'--resume','saved-id']);
});
for (const shell of ['cmd','powershell','posix'] as const) check(shell+' generated fresh/resume/permission launches retain both embedded flags', () => {
  const resolved=resolvedShellCommand(resolution,shell);
  const input={agentType:'codex',shell,autoApprove:false,launchMode:'normal' as const,prompt:'Fixture prompt',executablePath:resolution.resolvedFrom,managedUpdates:true,cliVersion:resolution.version};
  const fresh=buildAgentCommand(input);
  const commands=[resolved,fresh.type==='single'?fresh.command:fresh.launchCommand,buildResumeCommand({...input,nativeId:'saved-id'})!,buildPermissionCommand({...input,resolvedCommand:resolved})];
  for(const command of commands){assert.equal(command.split('--no-alt-screen').length,2);assert.equal(command.split('--no-daemon').length,2);}
  assert.doesNotMatch(resolvedShellCommand(resolution,shell,['exec','fixture prompt']),/--no-alt-screen|--no-daemon/);
});
check('string command respects an explicit screen choice without losing daemon isolation', () => {
  assert.equal(codexTerminalCommand('codex -c tui.alternate_screen="always"','0.157.0'),'codex -c tui.alternate_screen="always" --no-daemon');
  assert.equal(codexTerminalCommand('codex --no-alt-screen --no-daemon','0.157.0'),'codex --no-alt-screen --no-daemon');
});
console.log(`${passed} embedded Codex launch groups passed; no provider process launched.`);
