import assert from 'node:assert/strict';
import { buildAgentCommand, buildResumeCommand } from '../src/renderer/lib/swarm/command';
import type { AgentCliCapabilities } from '../src/shared/types';

const caps = (permissionModes: string[]): AgentCliCapabilities => ({cli:'claude',installed:true,permissionModes});
for (const shell of ['powershell','cmd','posix'] as const) {
  for (const [modes, expected] of [[['manual','auto','plan'],'manual'], [['default','plan'],'default']] as const) {
    const choices = {caps:caps([...modes])};
    const built = buildAgentCommand({agentType:'claude',prompt:'Read the task',shell,autoApprove:false,launchMode:'normal',choices});
    assert.equal(built.type,'single');
    if (built.type === 'single') {
      assert.ok(built.command.includes(`--permission-mode ${expected}`));
      assert.ok(!built.command.includes('--dangerously-skip-permissions'));
    }
    const resume = buildResumeCommand({agentType:'claude',nativeId:'test-native-id',shell,autoApprove:false,launchMode:'normal',choices});
    assert.ok(resume?.includes(`--permission-mode ${expected}`));
  }
  const skip = buildAgentCommand({agentType:'claude',prompt:'Read task',shell,autoApprove:true,launchMode:'normal',choices:{caps:caps(['manual'])}});
  assert.ok(skip.type === 'single' && skip.command.includes('--dangerously-skip-permissions'));
  const plan = buildAgentCommand({agentType:'claude',prompt:'Read task',shell,autoApprove:false,launchMode:'plan',choices:{caps:caps(['manual'])}});
  assert.ok(plan.type === 'single' && plan.command.includes('--permission-mode plan'));
}
console.log('Permission compatibility: new/old Claude safe mode, resume, explicit bypass and plan passed in three shell dialects.');
