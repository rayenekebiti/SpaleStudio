import assert from 'node:assert/strict';
import type { TerminalSession } from '../src/shared/types';
import { agentFoundRunning, reconcileTerminalRuntime, isRecoveredShellOf } from '../src/renderer/lib/terminal-runtime-state';
import { RANDOM_AGENT_NAMES } from '../src/shared/constants';

const original: TerminalSession = {
  id: 't-fixture', type: 'agent', name: 'Juno', cwd: 'fixture', shell: 'cmd',
  archiveId: 'archive-old', historyKey: 'history-stable', historyArchiveIds: ['ancestor'],
  isActive: true, createdAt: 1, cliId: 'codex', resourceProvider: 'codex',
  agentId: 1, agentAvatar: 'old', conversationId: 2, autoAccept: true,
};
const agent = { id: original.id, archiveId: original.archiveId, state: 'agent' as const, cliId: 'codex', processId: '12:100' };
const swarmShell: TerminalSession = { ...original, type: 'terminal', name: 'Coordinator', resourceOwner: 'swarm:w' };
const swarmStarted = reconcileTerminalRuntime(swarmShell, agent);
assert.equal(swarmStarted.name, 'Coordinator', 'first configured shell-launched CLI keeps its roster name');
assert.notEqual(swarmStarted.historyBindingValid, false, 'first configured shell-launched CLI keeps its history binding');
assert.equal(swarmStarted.historyKey, swarmShell.historyKey);
assert.equal(swarmStarted.runtimeNamedProcessId, agent.processId);
const manualStarted = reconcileTerminalRuntime({ ...swarmShell, cliId: undefined, resourceProvider: undefined }, agent);
assert.equal(manualStarted.historyBindingValid, false, 'an unconfigured manual CLI cannot acquire a saved binding');
const observed = reconcileTerminalRuntime(original, agent);
assert.equal(observed.name, 'Juno');
assert.equal(observed.autoAccept, true);
assert.equal(reconcileTerminalRuntime(observed, agent), observed, 'same live process is stable, including Ctrl+C interrupt');
assert.equal(reconcileTerminalRuntime(observed, { ...agent, state: 'unknown', processId: undefined }), observed, 'incomplete scan cannot demote an agent');
assert.equal(reconcileTerminalRuntime(observed, { ...agent, archiveId: 'unrelated' }), observed, 'reused native ID cannot replace a different archive');
const shell = reconcileTerminalRuntime(observed, { ...agent, state: 'shell', cliId: undefined, processId: '10:99' });
assert.equal(shell.name, 'Terminal');
assert.equal(shell.type, 'terminal');
assert.equal(shell.cliId, undefined);
assert.equal(shell.resourceProvider, undefined);
assert.equal(shell.conversationId, undefined);
assert.equal(shell.autoAccept, false);
assert.equal(shell.historyKey, original.historyKey);
assert.deepEqual(shell.historyArchiveIds, original.historyArchiveIds);
assert.equal(shell.isActive, true);
const claudeSnapshot = { ...agent, cliId: 'claude', processId: '20:200' };
const claude = reconcileTerminalRuntime(shell, claudeSnapshot);
assert.equal(claude.type, 'agent');
assert.equal(claude.cliId, 'claude');
assert.equal(claude.name, 'Juno', 'an agent started again in the tile keeps the tile name');
assert.notEqual(claude.name, 'Terminal');
assert.equal(claude.autoAccept, false);
assert.equal(claude.historyBindingValid, false, 'manual replacement cannot inherit the original provider conversation');
assert.equal(reconcileTerminalRuntime(shell, claudeSnapshot).name, claude.name, 'floating and main views agree on the new name');
const restarted = reconcileTerminalRuntime(claude, { ...claudeSnapshot, processId: '20:201' });
assert.equal(restarted.name, claude.name, 'a new process generation in the same tile keeps its name');
assert.equal(restarted.historyBindingValid, false, 'a new process generation still cannot inherit the conversation');
const nativeAdoptedShell = reconcileTerminalRuntime({ ...observed, runtimeState: 'shell', runtimeProcessId: '10:99' },
  { ...agent, state: 'shell', cliId: undefined, processId: '10:99' });
assert.equal(nativeAdoptedShell.name, 'Terminal', 'native descriptor with stale creation labels is reconciled');
const nativeManualAgent = reconcileTerminalRuntime({ ...original, runtimeState: 'agent', runtimeProcessId: '12:300', historyBindingValid: false },
  { ...agent, processId: '12:300' });
assert.equal(nativeManualAgent.name, 'Juno', 'a replacement process keeps the tile name');
assert.equal(nativeManualAgent.historyBindingValid, false, 'a replacement process cannot inherit the conversation');
const plainTile: TerminalSession = { ...shell, runtimePreviousName: undefined, archiveId: 'plain' };
const firstAgent = reconcileTerminalRuntime(plainTile, { ...claudeSnapshot, archiveId: 'plain' });
assert.ok(RANDOM_AGENT_NAMES.includes(firstAgent.name), 'a tile that never had an agent gets a name from the pool');
assert.equal(reconcileTerminalRuntime(plainTile, { ...claudeSnapshot, archiveId: 'plain' }).name, firstAgent.name, 'floating and main views agree on a first name');
const ended = reconcileTerminalRuntime(original, { ...agent, state: 'ended' });
assert.equal(ended.isActive, false);
assert.equal(ended.type, 'agent', 'early direct-root exit stays eligible for ordinary-shell recovery');
const recovered = { ...shell, archiveId: 'new-archive', historyArchiveIds: ['ancestor', 'archive-old'] };
assert.equal(isRecoveredShellOf(original, recovered, 'archive-old'), true);
assert.equal(isRecoveredShellOf(original, { ...recovered, historyKey: 'other' }, 'archive-old'), false);
assert.equal(isRecoveredShellOf(original, { ...recovered, historyArchiveIds: [] }, 'archive-old'), false);
assert.equal(isRecoveredShellOf(original, { ...recovered, type: 'agent' }, 'archive-old'), false);
assert.equal(isRecoveredShellOf(original, { ...recovered, type: 'agent', runtimeState: 'agent', cliId: 'claude', runtimeProcessId: '30:400' }, 'archive-old'), true, 'linked shell is adoptable after another view already starts a manual agent');
assert.equal(agentFoundRunning(original, observed), false, 'the first native sight of an agent the app launched is not a found agent');
assert.equal(agentFoundRunning(swarmShell, swarmStarted), false, 'nor is a configured CLI the app launched through a shell');
assert.equal(agentFoundRunning(observed, observed), false, 'the same live process is not found twice');
assert.equal(agentFoundRunning(observed, shell), false, 'a shell is not an agent');
assert.equal(agentFoundRunning(shell, claude), true, 'an agent typed into a shell was found running');
assert.equal(agentFoundRunning(plainTile, firstAgent), true, 'and so is the first one in a plain tile');
assert.equal(agentFoundRunning(claude, restarted), true, 'and a new process generation of it');
console.log('PASS terminal runtime: process generations, shell fallback identity, history preservation, tile names kept, stale archive rejection, found agents');
