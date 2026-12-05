import assert from 'node:assert/strict';
import { describeTool, injectedOnly, modelInUse, modelLabel, tileChatItems, type HistoryMessage } from '../src/renderer/components/terminal/tile-chat-items';
import { observeTileConversationHook, observeTileTurnHook, settingPrompt, tileTurnRunning, TURN_QUIET_MS } from '../src/renderer/lib/tile-conversation';

const say = (id: string, role: HistoryMessage['role'], text: string, extra: Partial<HistoryMessage> = {}): HistoryMessage => ({ id, role, text, ...extra });
const groups: string[] = [];

{
  const items = tileChatItems([
    say('1:0', 'user', 'Fix the failing check'),
    say('2:0', 'assistant', 'Looking at it.'),
    say('3:0', 'tool', 'Tool: exec_command\n{"cmd":"git status --short","workdir":"D:\\\\fixture"}', { callId: 'call_1' }),
    say('4:0', 'tool', 'Tool: exec\ntext(await tools.exec_command({cmd:"npm test",tty:true}));\n', { callId: 'call_2' }),
    say('5:0', 'tool', 'Exit code: 0\nOutput:\n M src/a.rs\n', { callId: 'call_1' }),
    say('6:0', 'tool', 'Script failed\nWall time 0.2 seconds\nOutput:\n\n1 failing', { callId: 'call_2', failed: true }),
    say('7:0', 'tool', 'Tool: apply_patch\n*** Begin Patch\n*** Update File: D:\\fixture\\src\\a.rs\n@@\n-old\n+new\n*** End Patch', { callId: 'call_3' }),
    say('8:0', 'tool', 'Success. Updated the following files:\nM src/a.rs', { callId: 'call_3' }),
    say('9:1', 'tool', 'Tool: shell\n{"command":"git log -1"}', { callId: 'user-shell-9-1-0' }),
    say('9:1.out', 'tool', 'Exit code: 128\nOutput:\nfatal: bad revision', { callId: 'user-shell-9-1-0', failed: true }),
  ], 'D:\\fixture');
  assert.deepEqual(items.map(item => [item.kind, item.title ?? null, item.detail ?? null, item.status ?? null]), [
    ['user', null, null, null],
    ['assistant', null, null, null],
    ['command', 'git status --short', '', 'completed'],
    ['command', 'npm test', '', 'failed'],
    ['tool', 'Edit', 'src\\a.rs', 'completed'],
    ['command', 'git log -1', '', 'failed'],
  ]);
  assert.equal(items[2].text, 'Exit code: 0\nOutput:\n M src/a.rs\n');
  assert.equal(items[3].text, 'Script failed\nWall time 0.2 seconds\nOutput:\n\n1 failing');
  groups.push('Codex commands, scripts, edits and ! commands are one compact row each, outputs paired by call id');
}

{
  const items = tileChatItems([
    say('1:0', 'user', '/model'),
    say('2:0', 'user', 'Build the GUI'),
    say('3:1', 'tool', 'Tool: Bash\n{"command":"git status --short","description":"Show status"}', { callId: 'toolu_01' }),
    say('3:2', 'tool', 'Tool: Read\n{"file_path":"D:\\\\fixture\\\\src\\\\main.rs"}', { callId: 'toolu_02' }),
    say('4:0', 'tool', 'file body', { callId: 'toolu_02' }),
    say('4:1', 'tool', 'fatal: not a git repository', { callId: 'toolu_01', failed: true }),
    say('5:0', 'system', 'Context compacted.'),
    say('6:0', 'tool', 'Tool: Bash\n{"command":"ls"}', { callId: 'user-shell-6-0-0' }),
    say('7:0', 'tool', 'a.txt'),
    say('8:0', 'user', '[Request interrupted by user]'),
  ], 'D:\\fixture');
  assert.deepEqual(items.map(item => [item.kind, item.kind === 'user' || item.kind === 'note' ? item.text : item.title, item.detail ?? null, item.status ?? null]), [
    ['user', '/model', null, null],
    ['user', 'Build the GUI', null, null],
    ['command', 'git status --short', '', 'failed'],
    ['tool', 'Read', 'src\\main.rs', 'completed'],
    ['note', 'Context compacted.', null, null],
    ['command', 'ls', '', 'completed'],
    ['note', 'Stopped.', null, null],
  ]);
  groups.push('Claude Bash is a command row, file tools name their file, results pair by tool_use id, ! output folds into its command');
}

{
  assert.deepEqual(describeTool('shell', '{"command":["bash","-lc","git status --short"]}', undefined), { kind: 'command', title: 'git status --short', detail: '' });
  assert.deepEqual(describeTool('shell', '{"command":["powershell.exe","-NoProfile","-Command","Get-ChildItem -Force"]}', undefined), { kind: 'command', title: 'Get-ChildItem -Force', detail: '' });
  assert.deepEqual(describeTool('shell', '{"command":["git","status","--short"]}', undefined), { kind: 'command', title: 'git status --short', detail: '' });
  assert.deepEqual(describeTool('exec', 'const rows = await tools.list();\nreturn rows.length;', undefined), { kind: 'tool', title: 'exec', detail: 'const rows = await tools.list();' });
  assert.deepEqual(describeTool('exec_command', '{"cmd":"npm run build","workdir":"D:\\\\f", "x":"' + 'y'.repeat(50) + '\n[Preview shortened; full content remains in the CLI history.]', undefined), { kind: 'command', title: 'npm run build', detail: '' });
  groups.push('Shell wrappers unwrap to the command, shortened previews still name it, scripts show one line');
}

{
  const environment = '<environment_context>\n  <current_date>2026-11-01</current_date>\n  <timezone>Europe/Belgrade</timezone>\n  <filesystem><workspace_roots><root>F:\\w</root></workspace_roots><permission_profile type="managed" /></filesystem>\n</environment_context>';
  const agents = '# AGENTS.md instructions for F:\\w\n\n<INSTRUCTIONS>\n## Windows\n</INSTRUCTIONS>';
  const permissions = '<permissions instructions>\nApproved command prefixes\n- ["node", "scripts/x.ts"]\n- ["git", "status", "--short"]\n</permissions instructions>';
  const items = tileChatItems([
    say('1:0', 'system', permissions),
    say('2:0', 'user', `${agents}\n${environment}`),
    say('3:0', 'user', '<command-name>/model</command-name>\n            <command-message>model</command-message>\n            <command-args></command-args>'),
    say('4:0', 'user', '<local-command-stdout>Set model to Opus</local-command-stdout>'),
    say('5:0', 'user', 'Caveat: The messages below were generated by the user while running local commands. DO NOT respond.'),
    say('6:0', 'user', '<system-reminder>\nThe todo list is empty.\n</system-reminder>'),
    say('7:0', 'user', '<turn_aborted>\nThe user interrupted the previous turn on purpose.\n</turn_aborted>'),
    say('8:0', 'user', 'Why does <environment_context> show up in the GUI?'),
    say('9:0', 'user', '<b>bold</b> is not rendered'),
    say('10:0', 'user', '<my-widget>x</my-widget> renders twice'),
  ]);
  assert.deepEqual(items.map(item => item.text), ['Why does <environment_context> show up in the GUI?', '<b>bold</b> is not rendered', '<my-widget>x</my-widget> renders twice']);
  assert.equal(injectedOnly(environment), true);
  assert.equal(injectedOnly('<environment_context> shows as my message, hide it'), false);
  assert.equal(injectedOnly('<b>bold</b>'), false);
  groups.push('Unfiltered injected context, permission rules and Claude bookkeeping are hidden; a person mentioning a tag is kept');
}

{
  const run = (event: Record<string, unknown>, at?: number) => observeTileTurnHook('tt.g1', { cli: 'codex', agent: 'codex', spale_archive_id: 'arch-tt', ...event }, at);
  observeTileConversationHook('tt.g1', { hook_event_name: 'SessionStart', session_id: 'conv-tt', cli: 'codex', agent: 'codex', spale_archive_id: 'arch-tt' });
  assert.equal(tileTurnRunning('tt', 'arch-tt', 'codex'), false);
  assert.equal(run({ hook_event_name: 'UserPromptSubmit', session_id: 'conv-tt' }, 1000), true);
  assert.equal(tileTurnRunning('tt', 'arch-tt', 'codex', 2000), true);
  assert.equal(tileTurnRunning('tt', 'arch-other', 'codex', 2000), false, 'another run of the tile');
  assert.equal(tileTurnRunning('tt', 'arch-tt', 'claude', 2000), false, 'another CLI in the tile');
  run({ hook_event_name: 'Stop', session_id: 'conv-sub', parent_session_id: 'conv-tt' }, 3000);
  run({ hook_event_name: 'Stop', session_id: 'conv-nested' }, 3000);
  assert.equal(tileTurnRunning('tt', 'arch-tt', 'codex', 3000), true);
  run({ hook_event_name: 'PostToolUse', session_id: 'conv-tt' }, 1000 + TURN_QUIET_MS - 10);
  assert.equal(tileTurnRunning('tt', 'arch-tt', 'codex', 1000 + TURN_QUIET_MS + 10), true);
  assert.equal(tileTurnRunning('tt', 'arch-tt', 'codex', 1000 + 2 * TURN_QUIET_MS), false);
  run({ hook_event_name: 'UserPromptSubmit', session_id: 'conv-tt' }, 5000);
  assert.equal(run({ hook_event_name: 'Stop', session_id: 'conv-tt' }, 6000), true);
  assert.equal(tileTurnRunning('tt', 'arch-tt', 'codex', 6001), false);
  groups.push('A run\'s turn is running from its prompt to its own turn end; subagents, nested runs and silence do not count');
}

{
  const claude = [
    say('1:0', 'user', 'Plan the release'),
    say('2:0', 'assistant', 'Planned.', { model: 'claude-opus-5-5' }),
    say('3:0', 'user', '/model sonnet'),
    say('4:0', 'user', 'Now write it'),
    say('5:0', 'assistant', 'Writing.', { model: 'claude-sonnet-5-5' }),
    say('5:1', 'tool', 'Tool: Bash\n{"command":"ls"}', { callId: 'toolu_9', model: 'claude-sonnet-5-5' }),
    say('6:0', 'user', 'And test it'),
    say('7:0', 'assistant', 'Tested.', { model: 'claude-sonnet-5-5' }),
  ];
  const items = tileChatItems(claude);
  assert.deepEqual(items.map(item => [item.kind, item.detail ?? null, item.text]), [
    ['user', null, 'Plan the release'],
    ['assistant', null, 'Planned.'],
    ['note', 'switch', 'Opus 5.5 → Sonnet 5.5'],
    ['user', null, 'Now write it'],
    ['assistant', null, 'Writing.'],
    ['command', '', ''],
    ['user', null, 'And test it'],
    ['assistant', null, 'Tested.'],
  ]);
  assert.deepEqual(modelInUse(claude), { model: 'claude-sonnet-5-5' });
  const codex = tileChatItems([
    say('1:0', 'system', '', { model: 'gpt-6.2-astra', effort: 'xhigh' }),
    say('2:0', 'user', 'First'),
    say('3:0', 'assistant', 'One.'),
    say('4:0', 'system', '', { model: 'gpt-6.2-astra', effort: 'xhigh' }),
    say('5:0', 'user', 'Second'),
    say('6:0', 'assistant', 'Two.'),
    say('7:0', 'system', '', { model: 'gpt-6.2-astra', effort: 'medium' }),
    say('8:0', 'user', 'Third'),
    say('9:0', 'system', '', { model: 'gpt-6.1-sol', effort: 'medium' }),
    say('10:0', 'user', 'Fourth'),
  ]);
  assert.deepEqual(codex.filter(item => item.detail === 'switch').map(item => item.text), ['xhigh → medium', 'GPT-6.2 Astra → GPT-6.1 Sol']);
  assert.equal(codex.findIndex(item => item.text === 'xhigh → medium') + 1, codex.findIndex(item => item.text === 'Third'), 'the divider stands before the turn that used the new setting');
  assert.equal(modelLabel('claude-haiku-5-5-20261101'), 'Haiku 5.5');
  assert.equal(modelLabel('claude-opus-5'), 'Opus 5');
  assert.equal(modelLabel('opus'), 'Opus');
  assert.equal(modelLabel('qwen3-coder'), 'qwen3-coder');
  assert.equal(modelInUse([say('1:0', 'user', 'hi')]), null);
  assert.equal(tileChatItems([say('1:0', 'user', '/model')])[0].text, '/model', 'a bare /model typed in the terminal stays as said');
  assert.equal(settingPrompt({ prompt: '/model gpt-6.1-sol' }), true);
  assert.equal(settingPrompt({ prompt: '/effort high' }), true);
  assert.equal(settingPrompt({ prompt: '/models are great' }), false);
  assert.equal(settingPrompt({ prompt: 'use /model later' }), false);
  groups.push('A model or effort change shows once, as a divider before the turn that used it; /model and /effort sent from the chat are not turns');
}

console.log(`PASS ${groups.length} tile chat groups:\n- ${groups.join('\n- ')}`);
