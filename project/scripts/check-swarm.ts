#!/usr/bin/env tsx

import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import ts from 'typescript';
import { mailSignature, mailToken, verifyMailSignature } from '../src/renderer/lib/swarm/mail-sign';
import { INBOX_INJECTED_LINE, OPERATOR_PERMISSION_GUIDANCE, OPERATOR_REPLY_RULE, MAIL_BODY_TRANSPORT_LINE, RESOURCE_HANDOFF_PROMPT, SWARM_REPLY_STYLE, buildSwarmStandbyStartNote } from '../src/renderer/lib/swarm/prompts';
import { OPENCODE_PLUGIN_MARKER, opencodePluginScript } from '../src/renderer/lib/swarm/scripts';
import { createLaunchScreenTracker } from '../src/renderer/lib/swarm/launch-screen';

const asyncProofs: Array<() => Promise<void>> = [];
import { swarmScopeId, newMailId, SCOPE_ID_RE, joinPath, boardRelPath, swarmPaths } from '../src/renderer/lib/swarm/scope';
import { ensureClaudeHooks, removeClaudeHooks } from '../src/renderer/lib/swarm/mailbox';
import { applyPlanEvents, parsePlanEvent, effectiveGoalStatus } from '../src/renderer/lib/swarm/plan-fold';
import { mailScript, swarmScript, notifyScript, codexNotifyScript, claudeHookScript, cmdWrapper, shWrapper } from '../src/renderer/lib/swarm/scripts';
import {
  generateSwarmBoard, buildSwarmBoardPromptPrefix, generatePrimaryGoalEvent,
  buildSwarmResumePrompt, buildSwarmTaskPrompt, buildSwarmResumeCatchUpNudge, buildSwarmTaskCatchUpNudge,
  SWARM_MESSAGE_SHAPE_LINE, SWARM_REPLY_STYLE_LINE, SWARM_MEMORY_LINE, BOARD_SKILLS_HEADING, BRIEF_SKILLS_HEADING, refreshBoardSkills,
} from '../src/renderer/lib/swarm/prompts';
import { SWARM_PRESETS, presetOf, rosterRoles } from '../src/renderer/lib/swarm/roster';
import { agentsJson, rosterFingerprint } from '../src/renderer/lib/swarm/mailbox';
import {
  PAIR_REVIEW_MAX_ROUNDS, PAIR_REVIEW_STOP_ROUND, countReviewRounds, newestRoundNoteAt, pairTaskReviewLine,
  reviewCapChatLine, reviewPatchRelPath, reviewRequestMailBody, reviewRoundNoteText,
} from '../src/renderer/lib/swarm/pair-review';
import { layoutSwarm } from '../src/renderer/components/swarm/swarm-layout';
import { AREA_OUTPUT, AREA_RAW, AREA_WIKI, MEMORY_AREAS } from '../src/renderer/lib/memory/areas';
import {
  SWARM_SKILLS, SWARM_SKILL_BY_ID, SWARM_SKILL_CATEGORIES, customSkillId, resolveSkills, skillCatalogue, skillConflicts,
} from '../src/renderer/lib/swarm/skills';
import { parseMessage, parseSpans, shortTaskId, spansToText, type Block, type Span } from '../src/renderer/lib/swarm/message-markup';
import { parseMailFile } from '../src/renderer/lib/swarm/watchers';
import { MENU_TAIL_MAX, createMenuTailKeeper, isTurnBoundary } from '../src/renderer/lib/swarm/menu-tail';
import { PROBE_SILENT_COOLDOWN_MS, PROBE_WINDOW_MS, createWitnessProbe } from '../src/renderer/lib/witness-probe';
import { assignmentReaction, nudgePlan } from '../src/renderer/lib/swarm/lifecycle';
import { permissionPatternFor } from '../src/shared/agent-clis';
import { THINKING_TEXT, WORKING_TEXT, extractActivityText, isCliChatter } from '../src/renderer/lib/swarm/activity-text';
import { buildAgentCommand, buildResumeCommand, quoteArg, guardCommand, envPreamble, detectShellType } from '../src/renderer/lib/swarm/command';
import type { SwarmPlanEvent, SwarmRole, SwarmTask, SwarmTaskNote, SwarmTaskStatus } from '../src/renderer/lib/swarm/types';
import { SWARM_ROLES, SYSTEM_LABEL, isPairRoster, swarmShapeOf } from '../src/renderer/lib/swarm/types';
import {
  UNSAFE_ROOT_MESSAGE, describeWorkingFolder, workingFolderLaunchError, type FolderProbe,
} from '../src/renderer/lib/folder-rules';
import {
  MEMORY_SUMMARY_CHARS, matchMemoryAuthor, memoryAuthorId, memoryChangeDetail, memoryChangeKey, memoryChangeSummary, memoryChangeVerb,
} from '../src/renderer/lib/memory/changes';
import { MEMORY_CAPTURE_KINDS, MEMORY_HOOK_KINDS } from '../src/renderer/lib/memory/capture';
import {
  MEMORY_CARD_GAP, MEMORY_CARD_H, MEMORY_CARD_W, foldSwarmMemory, memoryCardSpot, memoryCardViewport,
  swarmMemoryEmptyLine, swarmMemoryEntries,
  swarmMemoryEntry, swarmMemoryUnread,
} from '../src/renderer/lib/swarm/memory-feed';
import type { MemoryChange } from '../src/shared/types';

let failed = 0;
function check(name: string, ok: boolean, detail?: string): void {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail && !ok ? ` — ${detail}` : ''}`);
  if (!ok) failed += 1;
}

const sid = swarmScopeId('default');
check('scope id is 14 hex digits', SCOPE_ID_RE.test(sid), sid);
check('scope id is stable', swarmScopeId('default') === sid);
check('scope id matches the Rust port (default)', sid === '13158eb7985464', sid);
check('scope id matches the Rust port (empty)', swarmScopeId('') === '0bdcb81aee8d83', swarmScopeId(''));
check('scope id matches the Rust port (ws-1)', swarmScopeId('ws-1') === '1a9e349d3b02d7', swarmScopeId('ws-1'));
check('scope id differs by input', swarmScopeId('other') !== sid);
check('joinPath keeps the root separator', joinPath('D:\\proj', '.spalecontest', 'swarms') === 'D:\\proj\\.spalecontest\\swarms' && joinPath('/home/me', '.spalecontest') === '/home/me/.spalecontest');
check('board path is relative with the root separator', boardRelPath('D:\\proj', sid) === `.spalecontest\\swarms\\${sid}\\SWARM_BOARD.md`);

const ws = 'ws';
const seedRaw = JSON.parse(generatePrimaryGoalEvent('Ship it'));
check('seed goal event has the sp-swarm shape', seedRaw.type === 'goal_created' && seedRaw.goal.id === 'goal-primary' && seedRaw.actorLabel === 'SpaleStudio');
const seed = parsePlanEvent({ ...seedRaw, timestamp: 1, goal: { ...seedRaw.goal, createdAt: 1, updatedAt: 1 } }, ws)!;
const t1: SwarmPlanEvent = { id: 'e1', type: 'task_created', timestamp: 2, actorLabel: 'Coordinator 1', workspaceId: ws, task: { id: 't1', goalId: 'goal-primary', title: 'A', ownerAgentLabel: 'Builder 1', ownedFiles: ['a.ts'] } };
const t1b: SwarmPlanEvent = { id: 'e2', type: 'task_updated', timestamp: 3, actorLabel: 'Builder 1', workspaceId: ws, task: { id: 't1', status: 'done' } };
const note: SwarmPlanEvent = { id: 'e3', type: 'task_note_added', timestamp: 4, actorLabel: 'Builder 1', workspaceId: ws, taskId: 't1', note: { id: 'n1', agentLabel: 'Builder 1', text: 'tests pass', timestamp: 4 } };
const once = applyPlanEvents({ goals: [], tasks: [] }, [seed, t1, t1b, note]);
const twice = applyPlanEvents(once, [seed, t1, t1b, note]);
check('fold: seed goal present', once.goals.length === 1 && once.goals[0].id === 'goal-primary' && once.goals[0].title === 'Ship it');
check('fold: task created then done', once.tasks.length === 1 && once.tasks[0].status === 'done' && once.tasks[0].ownerAgentLabel === 'Builder 1' && !!once.tasks[0].completedAt);
check('fold: note appended', once.tasks[0].notes.length === 1 && once.tasks[0].notes[0].text === 'tests pass');
check('fold: assigned status inferred from owner', applyPlanEvents({ goals: [], tasks: [] }, [t1]).tasks[0].status === 'assigned');
check('fold: re-applying the same events changes nothing', JSON.stringify(twice) === JSON.stringify(once));
check('fold: goal becomes completed when its tasks are', effectiveGoalStatus(once.goals[0], once.tasks) === 'completed');
check('parsePlanEvent rejects junk', parsePlanEvent({ id: 'x', type: 'nope' }, ws) === null && parsePlanEvent(null, ws) === null);

const mid = newMailId();
check('operator mail id shape', /^ui-\d{13}-[a-z0-9]{6}$/.test(mid), mid);
const parsed = parseMailFile({ id: '1700000000000-abcd1234', from: 'Builder 1', to: '@operator', body: 'hi', type: 'status', timestamp: '1700000000' }, ws);
check('mail file parses, seconds become milliseconds', !!parsed && parsed.timestamp === 1700000000 * 1000 && parsed.type === 'status');
check('mail file with no body is dropped', parseMailFile({ id: 'x', from: 'y', body: '' }, ws) === null);

check('activity text skips sp-mail chatter', extractActivityText('Compiled 12 files\r\nSent to @all\r\n--- End Inbox ---\r\n') === 'Compiled 12 files');
check('activity text strips ANSI without losing readable words', extractActivityText('\x1b[32mCompiled twelve files\x1b[0m\n') === 'Compiled twelve files');
check('activity text bounds an oversized token and preserves its prefix', extractActivityText(`\x1b[32m${'x'.repeat(120)}\x1b[0m\n`) === `${'x'.repeat(87)}...`);
const wholeWords = extractActivityText(`\x1b[32m${'compiled '.repeat(20)}\x1b[0m\n`) ?? '';
check('activity text stays bounded and truncates only at word boundaries', wholeWords.length <= 90
  && /^compiled(?: compiled)*\.\.\.$/.test(wholeWords));
check('activity text skips spinner frames', extractActivityText('Reading src/roster.ts\n✱ thinking with xhigh effort… (esc to interrupt)\n✳ thinking with xhigh effort…\n') === 'Reading src/roster.ts');
check('activity text skips glued spinner frames', extractActivityText('Wrote plan/smoke-test.md\n✱*•·+thinking with xhigh effort·thinking with xhigh effort\n') === 'Wrote plan/smoke-test.md');
check('activity text keeps a real line that starts with a bullet', extractActivityText('• Ran npm test — 12 passing\n') === 'Ran npm test — 12 passing');
check('activity text: a spinner alone is nothing', extractActivityText('⠋ ⠙ ⠹\n') === null);
const torn1 = '6 ✳✻⁺●·Recombobulating… 4.8k tokens · thinking with xhigh effort)thought for…';
const torn2 = '⁺Crafting…86·Crafting…Crafting… Crafting…Crafting……';
const torn3 = '⁺n3●i…tg⁺an5 *li✳✻ut✻baol●✻bu6✻mb*';
check('activity text: a welded Claude status line is chatter', isCliChatter(torn1) && isCliChatter(torn2) && isCliChatter(torn3));
check('activity text: a thinking burst says Thinking…', extractActivityText(torn1 + '\n') === THINKING_TEXT && extractActivityText(torn2 + '\n') === THINKING_TEXT, String(extractActivityText(torn1 + '\n')));
check('activity text: a torn frame says Working…', extractActivityText(torn3 + '\n') === WORKING_TEXT, String(extractActivityText(torn3 + '\n')));
check('activity text: the real line behind the frames still wins', extractActivityText('Wrote plan/smoke-test.md\n' + torn1 + '\n' + torn3 + '\n') === 'Wrote plan/smoke-test.md');
check('activity text: Codex and OpenCode spinners collapse the same way', extractActivityText('• Working (12s • esc to interrupt)\n') === WORKING_TEXT && extractActivityText('⠋ Thinking...\n') === THINKING_TEXT);
check('activity text: a lone gerund frame is still the spinner', extractActivityText('Compiling…\n') === THINKING_TEXT);
check('activity text: scraps are not a sentence', extractActivityText('tg\nmb\nn3i\n') === null, String(extractActivityText('tg\nmb\nn3i\n')));
check('activity text: a command, a path and a tool line survive as they are', extractActivityText('$ x\nls -l\n') === 'ls -l' && extractActivityText('src/x.ts\n') === 'src/x.ts' && extractActivityText('⏺ Read(src/renderer/lib/swarm/activity-text.ts)\n') === '⏺ Read(src/renderer/lib/swarm/activity-text.ts)');
check('activity text: one welded glyph is stripped from a real sentence', extractActivityText('✻ Welcome to Claude Code!\n') === 'Welcome to Claude Code!');
check('activity text: a raw burst with cursor codes still collapses', extractActivityText('\x1b[2K\r6 \x1b[36m✳\x1b[0m\x1b[3D✻⁺●·Recombobulating… \x1b[90m4.8k tokens · thinking with xhigh effort\x1b[0m)thought for…\x1b[1A\r') === THINKING_TEXT);
check('activity text: what it hands back reads as chatter to the dashboard walk', /[a-z]{3,24}ing…/.test(THINKING_TEXT.toLowerCase()) && /[a-z]{3,24}ing…/.test(WORKING_TEXT.toLowerCase()));

const ps = buildAgentCommand({ agentType: 'claude', prompt: 'p', shell: 'powershell', autoApprove: true, launchMode: 'normal', promptFilePath: 'D:\\p\\brief.md', promptRelPath: '.spalecontest\\swarms\\x\\brief.md' });
check('claude command: guard + flag + file instruction (powershell)', ps.type === 'single' && ps.command.startsWith("if (Get-Command 'claude'") && ps.command.includes('--dangerously-skip-permissions') && ps.command.includes("'Follow every instruction in .spalecontest\\swarms\\x\\brief.md"));
const kimi = buildAgentCommand({ agentType: 'kimi', prompt: 'p', shell: 'posix', autoApprove: false, launchMode: 'plan' });
check('kimi is two-step with the plan flag', kimi.type === 'two-step' && kimi.launchCommand.includes('kimi --plan') && kimi.followUpText === 'p');
for (const shell of ['cmd', 'powershell', 'posix'] as const) {
  const cline = buildAgentCommand({ agentType: 'cline', prompt: 'Read the brief and begin', shell, autoApprove: false, launchMode: 'normal' });
  check(`cline receives its initial prompt in the interactive launch (${shell})`, cline.type === 'single' && cline.command.includes('cline --auto-approve false -i ') && cline.command.includes('Read the brief and begin'));
}
const waitingScreen = createLaunchScreenTracker(['What can I do for you?']);
check('an explicit ready screen does not treat a large startup banner as input-ready', waitingScreen('\x1b[?1049h\x1b[2J' + 'Starting up…'.repeat(100)) === 'waiting');
check('ready screen text can arrive across output chunks', waitingScreen('What can I ') === 'waiting' && waitingScreen('\x1b[32mdo for you?\x1b[0m') === 'ready');
const positionedScreen = createLaunchScreenTracker(['What can I do for you?']);
check('positioned TUI ready wording survives collapsed spacing', positionedScreen('What\x1b[4Gcan\x1b[8GI\x1b[10Gdo\x1b[13Gfor\x1b[17Gyou?') === 'ready');
check('CLIs without explicit ready wording retain the generic screen heuristic', createLaunchScreenTracker()('\x1b[?1049h') === 'drawing');
check('cmd guard uses where', guardCommand('codex', 'codex x', 'npm i', 'cmd').startsWith('where codex >nul'));
check('env preamble puts bin first on PATH (posix)', envPreamble({ SWARM_AGENT_NAME: "Builder 1" }, '/r/.spalecontest/swarms/s/bin', 'posix').includes("export PATH='/r/.spalecontest/swarms/s/bin':\"$PATH\""));
check('shell type detection', detectShellType('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe') === 'powershell' && detectShellType('/bin/zsh') === 'posix' && detectShellType('C:\\Windows\\system32\\cmd.exe') === 'cmd');

const brief = buildSwarmBoardPromptPrefix({ rootPath: 'D:\\proj', agentLabel: 'Builder 1', role: 'builder', goal: 'Ship it', swarmScopeId: sid, allAgents: [{ label: 'Coordinator 1', role: 'coordinator' }, { label: 'Builder 1', role: 'builder' }], selectedSkills: ['ci-green'] });
check('brief names the agent and its tools', brief.startsWith('# Swarm brief for Builder 1\n') && brief.includes('sp-mail send --to "@operator"') && (brief.match(/\b[a-z]{2}-mail\b/g) ?? []).every((tool) => tool === 'sp-mail') && !/bridge[\s_-]*(?:mind|space|voice)/i.test(brief) && brief.includes('Keep mail to five lines at most'));
check('an Operator message is answered first, in one sp-mail, before the work goes on',
  brief.includes(OPERATOR_REPLY_RULE) && brief.indexOf(OPERATOR_REPLY_RULE) < brief.indexOf('## Your work as the Builder') && /outranks your current step/.test(OPERATOR_REPLY_RULE) && /Before you carry on, send one short reply/.test(OPERATOR_REPLY_RULE) && OPERATOR_REPLY_RULE.includes('sp-mail send --to "@operator"') && /never counts as noise/.test(OPERATOR_REPLY_RULE));
check('brief lists the other agents only', brief.includes('"Coordinator 1" (coordinator)') && !brief.includes('"Builder 1" (builder)'));
check('brief injects the chosen skill', brief.includes('**Checks stay passing:**'));
const board = generateSwarmBoard({ projectName: 'proj', goal: 'Ship it', agents: [{ label: 'Coordinator 1', role: 'coordinator' }] });
check('board template', board.startsWith('# Swarm Board: proj (') && board.includes('## Coordinator 1') && board.includes('`sp-swarm goal`'));

{
  const p = { rootPath: 'D:\\proj', agentLabel: 'Builder 1', swarmScopeId: sid };
  const roster = [{ label: 'Builder 1', role: 'builder' as const }, { label: 'Coordinator 1', role: 'coordinator' as const }];
  const launchBrief = (sel: Record<string, unknown>, role: SwarmRole = 'builder') =>
    buildSwarmBoardPromptPrefix({ ...p, role, goal: 'Ship it', allAgents: roster, ...sel });
  const resumeBrief = (sel: Record<string, unknown>, role: SwarmRole = 'builder') =>
    buildSwarmResumePrompt({ ...p, role, fromLabel: 'Coordinator 1', ...sel });
  const taskBrief = (sel: Record<string, unknown>, role: SwarmRole = 'builder') =>
    buildSwarmTaskPrompt({ ...p, role, taskId: 'task-4', taskTitle: 'Ship it', ...sel });
  const boardOf = (sel: Record<string, unknown>) => generateSwarmBoard({ projectName: 'proj', goal: 'Ship it', agents: roster, ...sel });

  const ids = SWARM_SKILLS.map((s) => s.id);
  check('skill ids are unique and slug-shaped', new Set(ids).size === ids.length && ids.every((i) => /^[a-z0-9-]+$/.test(i)));
  check('every skill has a category, a mark, a title and a body',
    SWARM_SKILLS.every((s) => SWARM_SKILL_CATEGORIES.includes(s.category) && !!s.icon && s.title.trim().length > 2 && s.body.trim().length > 120));
  check('every skill is checkable: a checklist with real lines',
    SWARM_SKILLS.every((s) => !!s.checklist && s.checklist.length > 0 && s.checklist.every((c) => c.trim().length > 10)));
  check('conflicts name real skills and both sides agree',
    SWARM_SKILLS.every((s) => (s.conflictsWith ?? []).every((o) => !!SWARM_SKILL_BY_ID[o] && (SWARM_SKILL_BY_ID[o].conflictsWith ?? []).includes(s.id))));
  check('every role a skill names is a real role', SWARM_SKILLS.every((s) => (s.roles ?? []).every((r) => SWARM_ROLES.includes(r))));
  const cliWords = /\b(claude|codex|opencode|kimi|anthropic|gpt)\b/i;
  check('no skill body names a CLI', SWARM_SKILLS.every((s) => !cliWords.test(s.body)));
  check('every body is written for a swarm, not for one assistant',
    SWARM_SKILLS.every((s) => /coordinator|\bmail\b|owns|owned|\btask\b|swarm/i.test(s.body)));

  let everywhere = true;
  let roleFiltered = true;
  for (const sk of SWARM_SKILLS) {
    const sel = { selectedSkills: [sk.id] };
    for (const role of SWARM_ROLES) {
      const wants = !sk.roles || sk.roles.length === 0 || sk.roles.includes(role) || (role === 'custom' && sk.roles.includes('builder'));
      const bodies = [launchBrief(sel, role), resumeBrief(sel, role), taskBrief(sel, role)];
      for (const text of bodies) {
        const there = text.includes(`**${sk.title}:**`) && text.includes(sk.body);
        if (wants && !there) { everywhere = false; console.log(`     ${sk.id} missing for ${role}`); }
        if (!wants && there) { roleFiltered = false; console.log(`     ${sk.id} leaked to ${role}`); }
      }
    }
    if (!boardOf(sel).includes(`**${sk.title}:**`)) { everywhere = false; console.log(`     ${sk.id} missing from the board`); }
  }
  check('every skill reaches the launch, resume and task briefs and the board', everywhere);
  check('a role-filtered skill reaches only its roles', roleFiltered);

  const HANDS_WORK_UP = /\b(mail|mailed|report|reported|route|routed|send|sent|tell|say|ask|asking|goes)\b[^.;]{0,60}\bthe Coordinator\b/i;
  const skillsSection = (text: string): string => {
    const from = text.indexOf(`## ${BRIEF_SKILLS_HEADING}`);
    if (from === -1) return '';
    const next = text.indexOf('\n## ', from + 1);
    return next === -1 ? text.slice(from) : text.slice(from, next);
  };
  const all = { selectedSkills: SWARM_SKILLS.map((s) => s.id) };
  const leaked = SWARM_SKILLS.filter((s) => (HANDS_WORK_UP.test(s.body) || HANDS_WORK_UP.test(s.description))
    && resolveSkills({ selectedSkills: [s.id] }, 'coordinator').length > 0);
  check('no rule that routes work to the Coordinator is briefed to the Coordinator',
    leaked.length === 0, leaked.map((s) => s.id).join(', '));
  check('and no coordinator brief carries such a sentence by any path',
    ![launchBrief(all, 'coordinator'), resumeBrief(all, 'coordinator'), taskBrief(all, 'coordinator')]
      .some((t) => HANDS_WORK_UP.test(skillsSection(t))));
  check('while the agents those rules were written for still get them',
    HANDS_WORK_UP.test(skillsSection(launchBrief(all, 'builder'))) && skillsSection(launchBrief(all, 'builder')).includes('**Only the assigned task:**'));
  check('Only the assigned task in particular is a worker\'s rule, and the board still lists it',
    !launchBrief({ selectedSkills: ['no-scope-creep'] }, 'coordinator').includes('**Only the assigned task:**')
    && boardOf({ selectedSkills: ['no-scope-creep'] }).includes('(Builder, Scout, Reviewer only)'));

  const two = { selectedSkills: ['ci-green', 'root-cause'] };
  check('the resume brief carries the skills', resumeBrief(two).includes('**Checks stay passing:**') && resumeBrief(two).includes('**Find the cause first:**'));
  check('the task brief carries the skills', taskBrief(two).includes('**Checks stay passing:**') && taskBrief(two).includes('**Find the cause first:**'));
  check('both respawn briefs use the same heading as the launch brief',
    resumeBrief(two).includes(`## ${BRIEF_SKILLS_HEADING}`) && taskBrief(two).includes(`## ${BRIEF_SKILLS_HEADING}`) && launchBrief(two).includes(`## ${BRIEF_SKILLS_HEADING}`));
  check('a checklist reaches the agent as what its completion mail must show',
    launchBrief({ selectedSkills: ['ci-green'] }).includes('Completion mail must show: Linter, type check and tests all run and quoted.'));

  const b2 = boardOf(two);
  check('the board block sits above the task breakdown',
    b2.includes(`## ${BOARD_SKILLS_HEADING}`) && b2.indexOf(`## ${BOARD_SKILLS_HEADING}`) < b2.indexOf('## Task Breakdown') && b2.includes('**Mission:**') && b2.indexOf('**Mission:**') < b2.indexOf(`## ${BOARD_SKILLS_HEADING}`));
  const l2 = launchBrief(two);
  check('the brief block sits between the goal and the messaging section',
    l2.includes('**Mission:**') && l2.indexOf('**Mission:**') < l2.indexOf(`## ${BRIEF_SKILLS_HEADING}`) && l2.indexOf(`## ${BRIEF_SKILLS_HEADING}`) < l2.indexOf('## Reaching the others'));
  check('the board says which roles a filtered skill binds', boardOf({ selectedSkills: ['migration-safe'] }).includes('(Builder, Reviewer only)')
    && !launchBrief({ selectedSkills: ['migration-safe'] }).includes('(Builder, Reviewer only)'));

  for (const sel of [{ selectedSkills: [] }, {}]) {
    check(`no stray heading when nothing is chosen (${JSON.stringify(sel)})`,
      ![launchBrief(sel), resumeBrief(sel), taskBrief(sel), boardOf(sel)].some((t) => t.includes(BOARD_SKILLS_HEADING) || t.includes(BRIEF_SKILLS_HEADING)));
  }

  const jumbled = launchBrief({ selectedSkills: ['root-cause', 'incremental-commits', 'root-cause', 'not-a-skill'] });
  check('ids come back in catalogue order, once each, junk dropped',
    jumbled.indexOf('**Commit in small steps:**') < jumbled.indexOf('**Find the cause first:**')
    && jumbled.split('**Find the cause first:**').length === 2
    && !jumbled.includes('not-a-skill'));

  const mine = { id: customSkillId('No Vendored Copies'), category: 'workflow' as const, title: 'No Vendored Copies', description: 'x', body: 'Never vendor a dependency into this repository; add it to the manifest and mail the Coordinator.', icon: 'pen', custom: true };
  const withMine = { selectedSkills: [mine.id, 'ci-green'], customSkills: [mine] };
  check('a custom id is a slug that cannot collide with a built-in', /^custom-[a-z0-9-]+$/.test(mine.id) && !SWARM_SKILL_BY_ID[mine.id]);
  check('a custom skill reaches all four paths',
    [launchBrief(withMine), resumeBrief(withMine), taskBrief(withMine), boardOf(withMine)].every((t) => t.includes('**No Vendored Copies:**') && t.includes(mine.body)));
  const edited = { selectedSkills: ['ci-green'], skillOverrides: { 'ci-green': 'Run the checks and paste the output into your completion mail.' } };
  check('an edited body replaces the shipped one everywhere',
    [launchBrief(edited), resumeBrief(edited), taskBrief(edited), boardOf(edited)].every((t) => t.includes('paste the output') && !t.includes('two rounds')));
  check('a custom skill cannot shadow a built-in id',
    skillCatalogue({ customSkills: [{ ...mine, id: 'ci-green', title: 'Hijack' }] }).filter((s) => s.id === 'ci-green').length === 1);
  check('resolveSkills filters custom skills by role too',
    resolveSkills({ selectedSkills: [mine.id], customSkills: [{ ...mine, roles: ['scout'] }] }, 'builder').length === 0);
  check('the wizard can see the conflicting pair',
    skillConflicts({ selectedSkills: ['refactor-only', 'test-driven'] }).length === 1 && skillConflicts({ selectedSkills: ['refactor-only'] }).length === 0);

  const live = boardOf({ selectedSkills: ['documentation'] }).replace('| - | Nothing filed yet: the Coordinator opens the first task | - | - | - | - |', '| t1 | Real work | Builder 1 | a.ts | — | DONE |');
  const rolled = refreshBoardSkills(live, two);
  check('re-engaging rewrites only the skills section of a live board',
    rolled.includes('**Find the cause first:**') && rolled.includes('**Checks stay passing:**') && !rolled.includes('**Explain the why:**')
    && rolled.includes('| t1 | Real work | Builder 1 | a.ts | — | DONE |') && rolled.indexOf(`## ${BOARD_SKILLS_HEADING}`) < rolled.indexOf('## Task Breakdown'));
  check('and clears it when the operator turned everything off',
    !refreshBoardSkills(live, { selectedSkills: [] }).includes(BOARD_SKILLS_HEADING) && refreshBoardSkills(live, { selectedSkills: [] }).includes('| t1 | Real work'));
  check('a board with no skills section gains one', refreshBoardSkills(boardOf({}), two).includes('**Find the cause first:**'));
  const crlfRolled = refreshBoardSkills(live.replace(/\n/g, '\r\n'), two);
  check('re-engaging keeps what sits between the skills block and the breakdown',
    [rolled, refreshBoardSkills(live, { selectedSkills: [] })].every((b) => b.includes(SWARM_MEMORY_LINE))
    && rolled.slice(rolled.indexOf(SWARM_MEMORY_LINE)) === live.slice(live.indexOf(SWARM_MEMORY_LINE)));
  check('re-engaging twice changes nothing more', refreshBoardSkills(rolled, two) === rolled);
  check('a board saved with CRLF keeps its memory rule and loses its stale skills',
    crlfRolled.includes(SWARM_MEMORY_LINE) && !crlfRolled.includes('**Explain the why:**'));

  const nudge = buildSwarmTaskCatchUpNudge({ ...p, role: 'builder', taskId: 'task-4', ...two });
  check('the task nudge names the active skills and points at the board',
    nudge.includes('Checks stay passing, Find the cause first') && nudge.includes(BOARD_SKILLS_HEADING) && !nudge.includes('two rounds'));
  check('the resume nudge does the same', buildSwarmResumeCatchUpNudge({ ...p, role: 'builder', ...two }).includes('Checks stay passing, Find the cause first'));
  check('a nudge for a swarm with no skills says nothing about them',
    !buildSwarmResumeCatchUpNudge({ ...p, role: 'builder' }).includes(BOARD_SKILLS_HEADING));

  const midTurn = [
    buildSwarmResumePrompt({ ...p, role: 'builder', fromLabel: 'Coordinator 1' }),
    buildSwarmTaskPrompt({ ...p, role: 'builder', taskId: 'task-4', taskTitle: 'Repair sync' }),
    buildSwarmResumeCatchUpNudge({ ...p, role: 'builder' }),
    buildSwarmTaskCatchUpNudge({ ...p, role: 'builder', taskId: 'task-4' }),
  ];
  check('every mid-swarm prompt requests the assigned owner task fields',
    midTurn.every(text => text.includes('sp-swarm task list --owner "Builder 1" --json')));
  check('mid-swarm prompts fetch board sections only on demand and omit full board/history',
    midTurn.every(text => text.includes('one section at a time')
      && !text.includes('Re-read ') && !text.includes('Completed Work Log')
      && !text.includes('## Task Breakdown') && !text.includes('| Ref | Piece of work |')));
  check('all role briefs reuse structured task ids and avoid a duplicate board-generation step',
    (['coordinator', 'builder', 'scout', 'reviewer', 'custom'] as const).every(role => {
      const text = launchBrief({}, role);
      return text.includes('keep the ids you find and change only the fields that changed')
        && !text.includes('Mirror the breakdown in the board table')
        && !text.includes('update board log') && !text.includes('Read SWARM_BOARD.md BEFORE');
    }));
  check('initial and resumed agents receive the shell-safe multiline transport contract',
    [...midTurn, ...(['coordinator', 'builder', 'scout', 'reviewer', 'custom'] as const).map(role => launchBrief({}, role))]
      .every(text => text.includes(MAIL_BODY_TRANSPORT_LINE)));
}

const dir = mkdtempSync(join(tmpdir(), 'spale-swarm-'));
try {
  const bin = join(dir, 'bin');
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, 'sp-mail.cjs'), mailScript());
  writeFileSync(join(bin, 'sp-swarm.cjs'), swarmScript());
  writeFileSync(join(bin, 'sp-notify.cjs'), notifyScript());
  writeFileSync(join(bin, 'sp-codex-notify.cjs'), codexNotifyScript());
  writeFileSync(join(bin, 'sp-claude-hook.cjs'), claudeHookScript());
  writeFileSync(join(bin, 'sp-mail.cmd'), cmdWrapper('sp-mail'));
  writeFileSync(join(bin, 'sp-mail'), shWrapper('sp-mail'));
  writeFileSync(join(dir, 'agents.json'), JSON.stringify([{ label: 'Coordinator 1', role: 'coordinator' }, { label: 'Builder 1', role: 'builder' }]));
  const env: NodeJS.ProcessEnv = { ...process.env, SWARM_AGENT_NAME: 'Coordinator 1' };
  delete env.SWARM_AGENT_TOKEN;
  const run = (script: string, args: string[], e = env) => spawnSync(process.execPath, [join(bin, script), ...args], { env: e, encoding: 'utf8' });

  const send = run('sp-mail.cjs', ['send', '--to', '@all', '--body', 'hi']);
  check('sp-mail send exits 0 and says Sent', send.status === 0 && send.stdout.includes('Sent to @all'), send.stderr);
  const inboxB = readdirSync(join(dir, 'inbox', 'Builder 1'));
  const inboxC = existsSync(join(dir, 'inbox', 'Coordinator 1')) ? readdirSync(join(dir, 'inbox', 'Coordinator 1')) : [];
  const transcript = readdirSync(join(dir, 'transcript'));
  check('sp-mail @all lands in every other inbox and the transcript, not the sender inbox', inboxB.length === 1 && inboxC.length === 0 && transcript.length === 1);
  check('sp-mail writes whole files and leaves no temp behind', ![...inboxB, ...inboxC, ...transcript].some((f) => !f.endsWith('.json')));
  const mail = JSON.parse(readFileSync(join(dir, 'inbox', 'Builder 1', inboxB[0]), 'utf8'));
  check('sp-mail payload', mail.from === 'Coordinator 1' && mail.to === '@all' && mail.body === 'hi' && mail.type === 'message' && /^\d+$/.test(mail.timestamp) && /^\d{13}-[0-9a-f]{8}$/.test(mail.id));
  check('sp-mail leaves a nudge for the recipient', existsSync(join(dir, 'nudges', 'Builder 1.txt')));
  const checkB = run('sp-mail.cjs', ['check', '--consume'], { ...process.env, SWARM_AGENT_NAME: 'Builder 1' });
  check('sp-mail check --consume prints and consumes', checkB.status === 0 && checkB.stdout.includes('From: Coordinator 1') && readdirSync(join(dir, 'inbox', 'Builder 1')).length === 0);
  check('sp-mail check --consume clears the recipient nudge once its inbox is empty', !existsSync(join(dir, 'nudges', 'Builder 1.txt')));
  writeFileSync(join(dir, 'nudges', 'Builder 1.txt'), 'Message from Coordinator 1\n');
  run('sp-mail.cjs', ['check'], { ...process.env, SWARM_AGENT_NAME: 'Builder 1' });
  check('a plain check keeps the nudge', existsSync(join(dir, 'nudges', 'Builder 1.txt')));
  const staleConsume = run('sp-mail.cjs', ['check', '--consume'], { ...process.env, SWARM_AGENT_NAME: 'Builder 1' });
  check('sp-mail check --consume over an already empty inbox drops a stale nudge', staleConsume.status === 0 && !existsSync(join(dir, 'nudges', 'Builder 1.txt')));
  writeFileSync(join(dir, 'nudges', 'Builder 1.txt'), 'Message from Coordinator 1\n');
  const staleInject = run('sp-mail.cjs', ['check', '--inject'], { ...process.env, SWARM_AGENT_NAME: 'Builder 1' });
  check('the hook inject over an already empty inbox drops it too and prints nothing', staleInject.status === 0 && staleInject.stdout === '' && !existsSync(join(dir, 'nudges', 'Builder 1.txt')));
  writeFileSync(join(dir, 'nudges', 'Nobody Yet.txt'), 'Message from Coordinator 1\n');
  const missingInbox = run('sp-mail.cjs', ['check', '--consume'], { ...process.env, SWARM_AGENT_NAME: 'Nobody Yet' });
  check('a consuming check with no inbox folder drops the stale nudge as well', missingInbox.status === 0 && !existsSync(join(dir, 'nudges', 'Nobody Yet.txt')));
  const bad = run('sp-mail.cjs', ['send', '--to', 'x', '--type', 'bogus', '--body', 'y']);
  check('sp-mail rejects a bad type', bad.status === 1);

  const codexHome = join(dir, 'codex-home');
  mkdirSync(codexHome, { recursive: true });
  const mark = join(codexHome, 'previous-notify-ran.txt');
  writeFileSync(join(codexHome, 'config.toml'), `model = "gpt-5"\nnotify = [\n  '${process.execPath.replace(/\\/g, '/')}',\n  "-e",\n  'require("fs").writeFileSync("${mark.replace(/\\/g, '/')}", process.argv[1] || "")',\n]\n`);
  const codexEnv = { ...env, SWARM_AGENT_NAME: 'Builder 1', CODEX_HOME: codexHome };
  const other = run('sp-codex-notify.cjs', ['{"type":"agent-turn-started"}'], codexEnv);
  check('sp-codex-notify: a non-final event writes no status', other.status === 0 && !existsSync(join(dir, 'status', 'Builder 1.json')), other.stderr);
  const done = run('sp-codex-notify.cjs', ['{"type":"agent-turn-complete","turn-id":"t1"}'], codexEnv);
  const codexStatusFile = join(dir, 'status', 'Builder 1.json');
  check('sp-codex-notify: agent-turn-complete writes the swarm status idle', done.status === 0 && existsSync(codexStatusFile) && JSON.parse(readFileSync(codexStatusFile, 'utf8')).status === 'idle' && JSON.parse(readFileSync(codexStatusFile, 'utf8')).agent === 'Builder 1', done.stderr);
  const chained = (() => { for (let i = 0; i < 40 && !existsSync(mark); i++) spawnSync(process.execPath, ['-e', 'setTimeout(()=>{},50)']); return existsSync(mark) ? readFileSync(mark, 'utf8') : null; })();
  check('sp-codex-notify: the previous notify from config.toml still runs with the payload', chained !== null && chained.includes('agent-turn-complete'), chained);
  const notifyRegression = spawnSync(process.execPath, [join(__dirname, 'check-codex-notify.cjs')], { encoding: 'utf8', windowsHide: true });
  check('sp-codex-notify: root TOML strings, table scope and invalid-command regressions',
    notifyRegression.status === 0, notifyRegression.stderr || notifyRegression.stdout);

  const INJECT_BUDGET = 16 * 1024;
  const fullBlocks = (out: string) => (out.match(/^From: /gm) || []).length;
  const bigInbox = join(dir, 'inbox', 'Scout 9');
  mkdirSync(bigInbox, { recursive: true });
  for (let n = 0; n < 30; n++) {
    const id = `${String(1789390000000 + n * 1000)}-${String(n).padStart(8, '0')}`;
    writeFileSync(join(bigInbox, id + '.json'), JSON.stringify({ id, from: 'Coordinator 1', to: 'Scout 9', type: 'message', timestamp: String(1789390000 + n), body: `**Mail ${n} headline**\n` + 'x'.repeat(8000) }) + '\n');
  }
  const bigInject = run('sp-mail.cjs', ['check', '--inject'], { ...env, SWARM_AGENT_NAME: 'Scout 9' });
  const injectedBytes = Buffer.byteLength(bigInject.stdout, 'utf8');
  check('sp-mail --inject stays within the 16 KiB injection budget for a 240 KB inbox', bigInject.status === 0 && injectedBytes <= INJECT_BUDGET && bigInject.stdout.includes('--- SpaleSwarm Inbox ---') && bigInject.stdout.includes('--- End Inbox ---'), injectedBytes);
  check('sp-mail --inject carries the newest messages in full and older ones as one line each', bigInject.stdout.includes('**Mail 29 headline**\n' + 'x'.repeat(8000)) && /- Coordinator 1 \| message \| \*\*Mail 0 headline\*\* \| /.test(bigInject.stdout) && !bigInject.stdout.includes('**Mail 0 headline**\n' + 'x'.repeat(8000)), bigInject.stdout.slice(0, 400));
  const overflowDir = join(bigInbox, 'overflow');
  const overflowCount = existsSync(overflowDir) ? readdirSync(overflowDir).filter((f) => f.endsWith('.json')).length : 0;
  check('sp-mail --inject moves the set-aside messages to inbox/<agent>/overflow and consumes the rest', overflowCount > 0 && overflowCount === 30 - fullBlocks(bigInject.stdout) && readdirSync(bigInbox).filter((f) => f.endsWith('.json')).length === 0, { overflowCount, full: fullBlocks(bigInject.stdout) });
  const readBack = run('sp-mail.cjs', ['check', '--overflow', '--consume'], { ...env, SWARM_AGENT_NAME: 'Scout 9' });
  check('sp-mail check --overflow --consume prints the set-aside messages in full and empties the folder', readBack.status === 0 && readBack.stdout.includes('**Mail 0 headline**\n' + 'x'.repeat(8000)) && readdirSync(overflowDir).filter((f) => f.endsWith('.json')).length === 0, readBack.stdout.slice(0, 200));
  const smallInject = run('sp-mail.cjs', ['check', '--inject'], { ...env, SWARM_AGENT_NAME: 'Scout 9' });
  check('sp-mail --inject on an empty inbox prints nothing', smallInject.status === 0 && smallInject.stdout === '', smallInject.stdout);
  const floodInbox = join(dir, 'inbox', 'Scout 8');
  mkdirSync(floodInbox, { recursive: true });
  for (let n = 0; n < 2000; n++) {
    const id = `${String(1789390000000 + n * 1000)}-${String(n).padStart(8, '0')}`;
    writeFileSync(join(floodInbox, id + '.json'), JSON.stringify({ id, from: 'Coordinator 1', to: 'Scout 8', type: 'message', timestamp: String(1789390000 + n), body: `**Flood ${n}** ` + 'y'.repeat(80) }) + '\n');
  }
  const flood = run('sp-mail.cjs', ['check', '--inject'], { ...env, SWARM_AGENT_NAME: 'Scout 8' });
  const floodBytes = Buffer.byteLength(flood.stdout, 'utf8');
  const floodOverflow = readdirSync(join(floodInbox, 'overflow')).filter((f) => f.endsWith('.json')).length;
  check('sp-mail --inject keeps 2,000 small mails within the budget: summaries count and the rest is one count line', flood.status === 0 && floodBytes <= INJECT_BUDGET && /\[\d+ older messages set aside to stay under the injection budget \(\d+ not listed here\)/.test(flood.stdout) && floodOverflow === 2000 - fullBlocks(flood.stdout) && flood.stdout.includes('**Flood 1999**'), { floodBytes, floodOverflow, full: fullBlocks(flood.stdout) });
  const hugeInbox = join(dir, 'inbox', 'Scout 7');
  mkdirSync(hugeInbox, { recursive: true });
  writeFileSync(join(hugeInbox, '1789390000000-00000001.json'), JSON.stringify({ id: '1789390000000-00000001', from: 'Coordinator 1', to: 'Scout 7', type: 'message', timestamp: '1789390000', body: '**Huge report**\n' + 'z'.repeat(200 * 1024) }) + '\n');
  const huge = run('sp-mail.cjs', ['check', '--inject'], { ...env, SWARM_AGENT_NAME: 'Scout 7' });
  const hugeBytes = Buffer.byteLength(huge.stdout, 'utf8');
  check('sp-mail --inject sets a 200 KB newest mail aside with its header and first line instead of injecting it whole', huge.status === 0 && hugeBytes <= INJECT_BUDGET && !huge.stdout.includes('z'.repeat(1024)) && /- Coordinator 1 \| message \| \*\*Huge report\*\* \| 1789390000000-00000001\.json/.test(huge.stdout) && readdirSync(join(hugeInbox, 'overflow')).length === 1, { hugeBytes });
  const hugeBack = run('sp-mail.cjs', ['check', '--overflow', '--consume'], { ...env, SWARM_AGENT_NAME: 'Scout 7' });
  check('and it is read whole from overflow afterwards', hugeBack.status === 0 && hugeBack.stdout.includes('z'.repeat(200 * 1024)), hugeBack.stdout.length);
  const loneInbox = join(dir, 'inbox', 'Scout 5');
  mkdirSync(loneInbox, { recursive: true });
  writeFileSync(join(loneInbox, '1789390000000-00000001.json'), JSON.stringify({ id: '1789390000000-00000001', from: 'Coordinator 1', to: 'Scout 5', type: 'message', timestamp: '1789390000', body: '**Lone report**\n' + 'w'.repeat(14 * 1024) }) + '\n');
  const lone = run('sp-mail.cjs', ['check', '--inject'], { ...env, SWARM_AGENT_NAME: 'Scout 5' });
  check('sp-mail --inject carries a lone 14 KB mail whole when nothing needs setting aside', lone.status === 0 && Buffer.byteLength(lone.stdout, 'utf8') <= INJECT_BUDGET && lone.stdout.includes('w'.repeat(14 * 1024)) && !existsSync(join(loneInbox, 'overflow')), Buffer.byteLength(lone.stdout, 'utf8'));
  const gapInbox = join(dir, 'inbox', 'Scout 6');
  mkdirSync(gapInbox, { recursive: true });
  for (const [n, kb] of [[0, 1], [1, 15], [2, 10]] as const) {
    const id = `${String(1789390000000 + n * 1000)}-${String(n).padStart(8, '0')}`;
    writeFileSync(join(gapInbox, id + '.json'), JSON.stringify({ id, from: 'Coordinator 1', to: 'Scout 6', type: 'message', timestamp: String(1789390000 + n), body: `**Gap ${n}**\n` + String.fromCharCode(97 + n).repeat(kb * 1024) }) + '\n');
  }
  const gap = run('sp-mail.cjs', ['check', '--inject'], { ...env, SWARM_AGENT_NAME: 'Scout 6' });
  check('sp-mail --inject stops at the first mail that does not fit; an older one is summarised, not injected around it', gap.status === 0 && gap.stdout.includes('c'.repeat(10 * 1024)) && !gap.stdout.includes('b'.repeat(1024)) && !gap.stdout.includes('a'.repeat(1024)) && /\[2 older messages set aside/.test(gap.stdout) && /\*\*Gap 0\*\*/.test(gap.stdout) && /\*\*Gap 1\*\*/.test(gap.stdout), gap.stdout.slice(0, 300));


  const signed = run('sp-mail.cjs', ['send', '--to', 'Builder 1', '--body', 'signed hi'], { ...process.env, SWARM_AGENT_NAME: 'Coordinator 1', SWARM_AGENT_TOKEN: 'tok-1' });
  check('sp-mail send with a token exits 0', signed.status === 0, signed.stderr);
  const signedFile = readdirSync(join(dir, 'inbox', 'Builder 1')).filter((f) => f.endsWith('.json')).sort().pop()!;
  const signedMail = JSON.parse(readFileSync(join(dir, 'inbox', 'Builder 1', signedFile), 'utf8'));
  check('sp-mail signs when it has a token', /^[0-9a-f]{64}$/.test(signedMail.sig ?? ''));
  check('sp-mail does not sign without one', mail.sig === undefined);
  asyncProofs.push(async () => {
    const fields = { id: signedMail.id, from: signedMail.from, to: signedMail.to, type: signedMail.type, body: signedMail.body };
    check('the script and mail-sign.ts agree on the signature', (await mailSignature('tok-1', fields)) === signedMail.sig);
    const secret = 'secret-1';
    const token = await mailToken(secret, 'Coordinator 1');
    const sig = await mailSignature(token, fields);
    check('a message signed with the derived token verifies under the secret', await verifyMailSignature(secret, fields, sig));
    check('a message signed with another token does not', !(await verifyMailSignature(secret, fields, signedMail.sig)));
    check('an unsigned message does not', !(await verifyMailSignature(secret, fields, undefined)));
    check('the same signature under another sender label does not', !(await verifyMailSignature(secret, { ...fields, from: 'Builder 1' }, sig)));
    check('a changed body does not', !(await verifyMailSignature(secret, { ...fields, body: 'signed hi!' }, sig)));
  });

  const emptyInject = run('sp-mail.cjs', ['check', '--inject'], { ...process.env, SWARM_AGENT_NAME: 'Scout 9' });
  check('an empty inbox injects nothing at all', emptyInject.status === 0 && emptyInject.stdout === '', JSON.stringify(emptyInject.stdout));

  const transportInbox = join(dir, 'inbox', 'Transport Probe');
  const latestTransportMail = () => {
    const file = readdirSync(transportInbox).filter(f => f.endsWith('.json')).sort().pop()!;
    return JSON.parse(readFileSync(join(transportInbox, file), 'utf8'));
  };
  const bodyFile = join(dir, 'message with spaces.md');
  const fullBody = '**Storage blocked**\r\nReason: café and "quotes" survive.\r\nBlocking path: D:\\project\\board.rs\r\nDecision requested: confirm $(literal) & <contract>.\r\n';
  writeFileSync(bodyFile, '\ufeff' + fullBody, 'utf8');
  const fileSend = run('sp-mail.cjs', ['send', '--to', 'Transport Probe', '--type', 'escalation', '--body-file', bodyFile], { ...env, SWARM_AGENT_TOKEN: 'transport-token' });
  const fileMail = latestTransportMail();
  check('UTF-8 body files preserve every line, Unicode, quotes and shell characters', fileSend.status === 0 && fileMail.body === fullBody, fileSend.stderr);
  check('the actual renderer mail parser receives the full actionable escalation', parseMailFile(fileMail, 'w')?.content === fullBody);
  asyncProofs.push(async () => check('a body-file signature covers the exact complete multiline body',
    (await mailSignature('transport-token', fileMail)) === fileMail.sig));
  const readTransport = run('sp-mail.cjs', ['check', '--consume'], { ...env, SWARM_AGENT_NAME: 'Transport Probe' });
  check('the recipient sees the entire escalation, not only the transcript headline', readTransport.stdout.includes(fullBody));

  for (const flag of [['--body-stdin'], ['--body-file', '-']]) {
    const stdinSend = spawnSync(process.execPath, [join(bin, 'sp-mail.cjs'), 'send', '--to', 'Transport Probe', ...flag], { env, encoding: 'utf8', input: fullBody });
    check(`stdin transport round trips (${flag.join(' ')})`, stdinSend.status === 0 && latestTransportMail().body === fullBody, stdinSend.stderr);
  }
  const beforeInvalid = readdirSync(join(dir, 'transcript')).length;
  const missingFile = run('sp-mail.cjs', ['send', '--to', 'Transport Probe', '--body-file', join(dir, 'missing.md')]);
  const ambiguousBody = run('sp-mail.cjs', ['send', '--to', 'Transport Probe', '--body', 'one', '--body-file', bodyFile]);
  const absentRecipient = run('sp-mail.cjs', ['send', '--to', '--body', 'single line']);
  const absentBody = run('sp-mail.cjs', ['send', '--to', 'Transport Probe', '--body']);
  check('missing files and conflicting body sources report errors without partial deliveries',
    missingFile.status === 1 && missingFile.stderr.includes('Could not read message body') && ambiguousBody.status === 1
      && absentRecipient.status === 1 && absentBody.status === 1
      && readdirSync(join(dir, 'transcript')).length === beforeInvalid);

  const headline = '**Native storage blocked**';
  const structured = run('sp-mail.cjs', ['send', '--to', 'Transport Probe', '--type', 'escalation', '--body', headline,
    '--reason', 'Need an atomic upsert', '--blocking-path', 'src-tauri/src/board.rs', '--decision', 'Approve the contract']);
  const structuredMail = latestTransportMail();
  check('structured escalation fields are in the visible signed body', structured.status === 0
    && structuredMail.body.includes('Reason: Need an atomic upsert\nBlocking path: src-tauri/src/board.rs\nDecision requested: Approve the contract')
    && !structuredMail.body.includes('Delivery warning'));

  if (process.platform === 'win32') {
    const psQuote = (text: string) => "'" + text.replace(/'/g, "''") + "'";
    const wrapper = psQuote(join(bin, 'sp-mail.cmd'));
    const viaShell = (args: string) => spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `& ${wrapper} send --to 'Transport Probe' --type escalation ${args}`], { env, encoding: 'utf8', windowsHide: true });
    const safe = viaShell(`--body-file ${psQuote(bodyFile)}`);
    check('real PowerShell to CMD wrapper preserves a multiline body file', safe.status === 0 && latestTransportMail().body === fullBody, safe.stderr);
    const operatorSend = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `& ${wrapper} send --to '@operator' --body-file ${psQuote(bodyFile)}`], { env, encoding: 'utf8', windowsHide: true });
    const operatorInbox = join(dir, 'inbox', '@operator');
    check('quoting the Operator recipient survives PowerShell splatting rules', operatorSend.status === 0
      && readdirSync(operatorInbox).some(name => JSON.parse(readFileSync(join(operatorInbox, name), 'utf8')).body === fullBody));
    const broken = viaShell(`--body ${psQuote(headline + '\nReason: this line is lost by CMD')}`);
    const flagged = latestTransportMail();
    check('a legacy multiline argument reduced to a headline is delivered with a truncation warning', broken.status === 0
      && flagged.body.startsWith(headline) && flagged.body.includes('Delivery warning') && flagged.body.includes('truncated'));
  }

  const damagedPath = join(transportInbox, 'damaged.json');
  const damaged = '{"from":"Builder 1","body":"**Blocked**\\nReason: storage';
  writeFileSync(damagedPath, damaged);
  const old = new Date(Date.now() - 10_000);
  utimesSync(damagedPath, old, old);
  const damagedRead = run('sp-mail.cjs', ['check', '--consume'], { ...env, SWARM_AGENT_NAME: 'Transport Probe' });
  check('malformed bodies are shown as possibly truncated and preserved byte for byte', damagedRead.stdout.includes('Delivery warning')
    && damagedRead.stdout.includes(damaged) && existsSync(damagedPath + '.unreadable')
    && readFileSync(damagedPath + '.unreadable', 'utf8') === damaged);
  check('a consumed malformed body is not printed repeatedly', !run('sp-mail.cjs', ['check', '--consume'], { ...env, SWARM_AGENT_NAME: 'Transport Probe' }).stdout.includes(damaged));

  const goal = run('sp-swarm.cjs', ['goal', 'create', '--id', 'goal-primary', '--title', 'Ship it']);
  check('sp-swarm goal create', goal.status === 0 && goal.stdout.includes('Created goal goal-primary'), goal.stderr);
  const task = run('sp-swarm.cjs', ['task', 'create', '--goal', 'primary', '--title', 'Write tests', '--owner', 'Builder 1', '--files', 'a.ts,b.ts', '--acceptance', 'green']);
  check('sp-swarm task create', task.status === 0 && task.stdout.includes('Created task task-'), task.stderr);
  const list = run('sp-swarm.cjs', ['task', 'list', '--json']);
  const tasks = JSON.parse(list.stdout);
  check('sp-swarm task list --json', Array.isArray(tasks) && tasks.length === 1 && tasks[0].status === 'assigned' && tasks[0].ownerAgentLabel === 'Builder 1' && tasks[0].ownedFiles.length === 2 && tasks[0].goalId === 'goal-primary');
  const upd = run('sp-swarm.cjs', ['task', 'update', '--id', tasks[0].id, '--status', 'done', '--note', 'all green'], { ...process.env, SWARM_AGENT_NAME: 'Builder 1' });
  check('sp-swarm task update with note', upd.status === 0 && upd.stdout.includes('Added note') && upd.stdout.includes('Updated task'));
  const state = JSON.parse(run('sp-swarm.cjs', ['state']).stdout);


  check('sp-swarm state folds the same way the renderer does', state.tasks[0].status === 'done' && state.tasks[0].notes.length === 1 && !!state.tasks[0].completedAt);
  const events = readdirSync(join(dir, 'plan', 'events')).filter((f) => f.endsWith('.json'));
  const folded = applyPlanEvents({ goals: [], tasks: [] }, events.sort().map((f) => parsePlanEvent(JSON.parse(readFileSync(join(dir, 'plan', 'events', f), 'utf8')), ws)!));
  check('renderer fold of the script\'s events agrees', folded.tasks[0].status === 'done' && folded.tasks[0].notes[0].text === 'all green' && folded.goals[0].title === 'Ship it');

  run('sp-swarm.cjs', ['task', 'update', '--id', tasks[0].id, '--status', 'blocked', '--note', 'Waiting on native dispatch']);
  const blocked = JSON.parse(run('sp-swarm.cjs', ['state']).stdout).tasks[0];
  check('a blocked update records its same-command note as the visible reason', blocked.blockedReason === 'Waiting on native dispatch'
    && blocked.notes.at(-1).text === 'Waiting on native dispatch');
  run('sp-swarm.cjs', ['task', 'update', '--id', tasks[0].id, '--status', 'blocked', '--blockedReason', 'Explicit reason', '--blocked', 'Alias reason', '--note', 'Extra context']);
  check('an explicit blocked reason takes precedence over the alias and note', JSON.parse(run('sp-swarm.cjs', ['state']).stdout).tasks[0].blockedReason === 'Explicit reason');
  run('sp-swarm.cjs', ['task', 'update', '--id', tasks[0].id, '--status', 'building', '--note', 'Resumed']);
  check('a nonblocked progress note is not stored as a blocking reason', !JSON.parse(run('sp-swarm.cjs', ['state']).stdout).tasks[0].blockedReason);

  const removedAt = Date.now() + 1;
  writeFileSync(join(dir, 'plan', 'events', 'evt-zzzzzzzz-0001.json'), JSON.stringify({ id: 'evt-zzzzzzzz-0001', type: 'task_removed', timestamp: removedAt, actorLabel: '@operator', taskId: tasks[0].id }));
  writeFileSync(join(dir, 'plan', 'events', 'evt-zzzzzzzz-0002.json'), JSON.stringify({ id: 'evt-zzzzzzzz-0002', type: 'task_updated', timestamp: removedAt + 1, actorLabel: 'Builder 1', task: { id: tasks[0].id, title: 'Write tests', status: 'building' } }));
  const afterRemove = JSON.parse(run('sp-swarm.cjs', ['state']).stdout);
  check('sp-swarm state folds task_removed like the renderer', Array.isArray(afterRemove.tasks) && afterRemove.tasks.length === 0);
  const listAfter = JSON.parse(run('sp-swarm.cjs', ['task', 'list', '--json']).stdout);
  check('sp-swarm task list drops the removed task', Array.isArray(listAfter) && listAfter.length === 0);
  const laterEvents = readdirSync(join(dir, 'plan', 'events')).filter((f) => f.endsWith('.json')).sort();
  const foldedAfter = applyPlanEvents({ goals: [], tasks: [] }, laterEvents.map((f) => parsePlanEvent(JSON.parse(readFileSync(join(dir, 'plan', 'events', f), 'utf8')), ws)).filter((e): e is NonNullable<typeof e> => !!e));
  check('renderer fold agrees after the removal', foldedAfter.tasks.length === 0);

  const criteria25 = Array.from({ length: 25 }, (_, n) => `criterion ${n + 1} holds, with a comma`).join(';');
  const files45 = Array.from({ length: 45 }, (_, n) => `src/part-${n + 1}.ts`).join(',');
  const wide = run('sp-swarm.cjs', ['task', 'create', '--goal', 'primary', '--title', 'Wide task', '--owner', 'Builder 1', '--files', files45, '--acceptance', criteria25]);
  const wideList = JSON.parse(run('sp-swarm.cjs', ['task', 'list', '--json']).stdout);
  const wideTask = (Array.isArray(wideList) ? wideList : wideList.tasks).find((t: { title?: string }) => t.title === 'Wide task');
  check('sp-swarm stores 25 acceptance criteria and 45 files whole', wide.status === 0 && !!wideTask && wideTask.acceptanceCriteria.length === 25 && wideTask.acceptanceCriteria[0] === 'criterion 1 holds, with a comma' && wideTask.ownedFiles.length === 45, { status: wide.status, criteria: wideTask?.acceptanceCriteria?.length, files: wideTask?.ownedFiles?.length });
  const tooMany = run('sp-swarm.cjs', ['task', 'create', '--goal', 'primary', '--title', 'Too wide', '--owner', 'Builder 1', '--acceptance', Array.from({ length: 250 }, (_, n) => `c${n}`).join(';')]);
  check('sp-swarm refuses a list over the cap and names the cap instead of clipping', tooMany.status === 1 && /Too many entries: 250 given, at most 200/.test(tooMany.stderr) && !JSON.stringify(JSON.parse(run('sp-swarm.cjs', ['task', 'list', '--json']).stdout)).includes('Too wide'), tooMany.stderr.slice(0, 200));

  const orderEvents = [
    { id: 'create-order', type: 'task_created', timestamp: 100, task: { id: 'order-probe', title: 'First', status: 'open' } },
    { id: 'owner-order', type: 'task_updated', timestamp: 200, task: { id: 'order-probe', ownerAgentLabel: 'Builder 2' } },
    { id: 'note-order', type: 'task_note_added', timestamp: 250, taskId: 'order-probe', note: { id: 'order-note', text: 'Delayed note', timestamp: 250, agentLabel: 'Builder 2' } },
    { id: 'progress-order', type: 'task_updated', timestamp: 300, task: { id: 'order-probe', status: 'building' } },
    { id: 'title-order-a', type: 'task_updated', timestamp: 400, task: { id: 'order-probe', title: 'A' } },
    { id: 'title-order-b', type: 'task_updated', timestamp: 400, task: { id: 'order-probe', title: 'B' } },
  ].map(event => ({ ...event, actorLabel: 'Coordinator 1' }));
  orderEvents.forEach((event, index) => writeFileSync(join(dir, 'plan', 'events', `reversed-${orderEvents.length - index}.json`), JSON.stringify(event)));
  const cliOrdered = JSON.parse(run('sp-swarm.cjs', ['state']).stdout).tasks.find((task: SwarmTask) => task.id === 'order-probe');
  const rendererOrdered = applyPlanEvents({ goals: [], tasks: [] }, [...orderEvents].reverse().map(event => parsePlanEvent(event, ws)!)).tasks[0];
  check('CLI task state orders event content instead of arbitrary event filenames', cliOrdered.title === 'B' && cliOrdered.status === 'building'
    && cliOrdered.ownerAgentLabel === 'Builder 2' && cliOrdered.notes[0].text === 'Delayed note' && cliOrdered.updatedAt === 400);
  check('CLI and renderer agree when independent updates arrive out of order', ['title', 'status', 'ownerAgentLabel', 'updatedAt'].every(field =>
    cliOrdered[field] === rendererOrdered[field as keyof SwarmTask]) && JSON.stringify(cliOrdered.notes) === JSON.stringify(rendererOrdered.notes));

  const notify = run('sp-notify.cjs', ['idle', 'Finished working', 'done'], { ...process.env, SWARM_AGENT_NAME: 'Builder 1' });
  const statusFile = JSON.parse(readFileSync(join(dir, 'status', 'Builder 1.json'), 'utf8'));
  check('sp-notify writes status/<Label>.json', notify.status === 0 && statusFile.status === 'idle' && statusFile.agent === 'Builder 1' && typeof statusFile.timestamp === 'number');
  check('sp-notify leaves no temp behind', readdirSync(join(dir, 'status')).every((f) => f.endsWith('.json')));

  const hook = spawnSync(process.execPath, [join(bin, 'sp-claude-hook.cjs'), 'stop'], { env: { ...process.env, SWARM_AGENT_NAME: 'Builder 1', SPALESTUDIO_SWARM_SCOPE_ID: 'x' }, input: JSON.stringify({ cwd: dir, session_id: 's1' }), encoding: 'utf8' });
  const after = JSON.parse(readFileSync(join(dir, 'status', 'Builder 1.json'), 'utf8'));
  check('hook stop → sp-notify idle', hook.status === 0 && after.title === 'Finished working', hook.stderr);
  const choicesDir = join(dir, 'choices');
  mkdirSync(choicesDir, { recursive: true });
  const ownGrant = `grant-${'a'.repeat(64)}.json`;
  const otherSessionGrant = `grant-${'b'.repeat(64)}.json`;
  const otherAgentGrant = `grant-${'c'.repeat(64)}.json`;
  const legacyGrant = `grant-${'d'.repeat(64)}.json`;
  for (const [name, owner, session] of [[ownGrant, 'Builder 1', 's1'], [otherSessionGrant, 'Builder 1', 's2'], [otherAgentGrant, 'Builder 2', 's1']]) {
    writeFileSync(join(choicesDir, name), JSON.stringify({ agent: owner, nativeSessionId: session, body: name.slice(6, -5) }));
  }
  writeFileSync(join(choicesDir, legacyGrant), JSON.stringify({ body: 'd'.repeat(64) }));
  writeFileSync(join(choicesDir, 'grant-unrelated.json'), '{}');
  const ownChoice = 'choice-1-1111111111111111';
  const otherChoice = 'choice-1-2222222222222222';
  const seedChoice = (id: string, session: string) => {
    writeFileSync(join(choicesDir, id + '.json'), JSON.stringify({ agent: 'Builder 1', body: JSON.stringify({ nativeSessionId: session }) }));
    writeFileSync(join(choicesDir, id + '.answer.json'), '{}');
  };
  seedChoice(ownChoice, 's1'); seedChoice(otherChoice, 's2');
  const hookEvent = (event: string) => spawnSync(process.execPath, [join(bin, 'sp-claude-hook.cjs'), event], { env: { ...env, SWARM_AGENT_NAME: 'Builder 1' }, input: JSON.stringify({ cwd: dir, session_id: 's1' }), encoding: 'utf8' });
  const turnStop = hookEvent('stop');
  check('an ordinary turn Stop clears pending requests but preserves allow-session consent', turnStop.status === 0
    && existsSync(join(choicesDir, ownGrant)) && !existsSync(join(choicesDir, ownChoice + '.json'))
    && !existsSync(join(choicesDir, ownChoice + '.answer.json')));
  seedChoice(ownChoice, 's1');
  const sessionEnd = hookEvent('session-end');
  check('SessionEnd removes only this native session grants, requests and answers', sessionEnd.status === 0
    && !existsSync(join(choicesDir, ownGrant)) && !existsSync(join(choicesDir, ownChoice + '.json'))
    && !existsSync(join(choicesDir, ownChoice + '.answer.json'))
    && [otherSessionGrant, otherAgentGrant, legacyGrant, 'grant-unrelated.json', otherChoice + '.json', otherChoice + '.answer.json'].every(name => existsSync(join(choicesDir, name))));
  check('replayed SessionEnd cleanup is harmless', hookEvent('session-end').status === 0 && existsSync(join(choicesDir, otherSessionGrant)));
  const grantNonce = 'a'.repeat(32);
  const grantInput = { command: 'npm test' };
  const grantKey = createHash('sha256').update(JSON.stringify(['Builder 1', 's1', grantNonce, 'Bash', grantInput])).digest('hex');
  const legacyPath = join(choicesDir, `grant-${grantKey}.json`);
  const legacySig = createHmac('sha256', 'legacy-token').update([grantKey, '@operator', 'Builder 1', 'choice_grant', grantKey].join('\n')).digest('hex');
  writeFileSync(legacyPath, JSON.stringify({ body: grantKey, sig: legacySig }));
  const reused = spawnSync(process.execPath, [join(bin, 'sp-claude-hook.cjs'), 'permission-request'], {
    env: { ...env, SWARM_AGENT_NAME: 'Builder 1', SWARM_AGENT_TOKEN: 'legacy-token', SPALE_RESOURCE_NONCE: grantNonce }, encoding: 'utf8',
    input: JSON.stringify({ cwd: dir, session_id: 's1', tool_name: 'Bash', tool_input: grantInput }),
  });
  const upgraded = JSON.parse(readFileSync(legacyPath, 'utf8'));
  check('verified reuse upgrades a legacy grant without changing consent or its signature', reused.status === 0
    && JSON.parse(reused.stdout).hookSpecificOutput.decision.behavior === 'allow'
    && upgraded.agent === 'Builder 1' && upgraded.nativeSessionId === 's1' && upgraded.sig === legacySig);
  check('an upgraded legacy grant is cleaned at native session end', hookEvent('session-end').status === 0 && !existsSync(legacyPath));
  const idleNote = spawnSync(process.execPath, [join(bin, 'sp-claude-hook.cjs'), 'notification'], { env: { ...process.env, SWARM_AGENT_NAME: 'Builder 1', SPALESTUDIO_SWARM_SCOPE_ID: 'x' }, input: JSON.stringify({ cwd: dir, notification_type: 'idle_prompt' }), encoding: 'utf8' });
  const afterIdle = JSON.parse(readFileSync(join(dir, 'status', 'Builder 1.json'), 'utf8'));
  check('hook notification(idle_prompt) → idle, not needs-input', idleNote.status === 0 && afterIdle.status === 'idle', JSON.stringify(afterIdle));
  const permNote = spawnSync(process.execPath, [join(bin, 'sp-claude-hook.cjs'), 'notification'], { env: { ...process.env, SWARM_AGENT_NAME: 'Builder 1', SPALESTUDIO_SWARM_SCOPE_ID: 'x' }, input: JSON.stringify({ cwd: dir, notification_type: 'permission_prompt' }), encoding: 'utf8' });
  const afterPerm = JSON.parse(readFileSync(join(dir, 'status', 'Builder 1.json'), 'utf8'));
  check('hook notification(permission_prompt) → needs-input', permNote.status === 0 && afterPerm.status === 'needs-input', JSON.stringify(afterPerm));
  const plain = spawnSync(process.execPath, [join(bin, 'sp-claude-hook.cjs'), 'user-prompt-submit'], { env: { ...process.env, SWARM_AGENT_NAME: '' }, input: '{}', encoding: 'utf8' });
  check('hook without SWARM_AGENT_NAME is silent', plain.status === 0 && plain.stdout === '');
  const toCoordinator = run('sp-mail.cjs', ['send', '--to', 'Coordinator 1', '--body', 'review please'], { ...process.env, SWARM_AGENT_NAME: 'Builder 1' });
  check('sp-mail by-name send to the Coordinator exits 0', toCoordinator.status === 0, toCoordinator.stderr);
  const inject = spawnSync(process.execPath, [join(bin, 'sp-claude-hook.cjs'), 'user-prompt-submit'], { env: { ...process.env, SWARM_AGENT_NAME: 'Coordinator 1' }, input: JSON.stringify({ cwd: dir }), encoding: 'utf8' });
  check('hook user-prompt-submit injects the inbox', inject.status === 0 && inject.stdout.includes('--- SpaleSwarm Inbox ---') && inject.stdout.includes('From: Builder 1'), inject.stdout.slice(0, 200));
} finally {
  rmSync(dir, { recursive: true, force: true });
}

{
  const seedRaw = JSON.parse(generatePrimaryGoalEvent('Clear the deck'));
  const seed = parsePlanEvent({ ...seedRaw, timestamp: 1, goal: { ...seedRaw.goal, createdAt: 1, updatedAt: 1 } }, 'ws')!;
  const made: SwarmPlanEvent = { id: 'r1', type: 'task_created', timestamp: 2, actorLabel: 'Coordinator 1', workspaceId: 'ws', task: { id: 'tx', goalId: 'goal-primary', title: 'Probe', ownerAgentLabel: 'Builder 1', ownedFiles: [] } };
  const cancelled: SwarmPlanEvent = { id: 'r2', type: 'task_updated', timestamp: 3, actorLabel: 'Coordinator 1', workspaceId: 'ws', task: { id: 'tx', status: 'cancelled' } };
  const removed = parsePlanEvent({ id: 'r3', type: 'task_removed', timestamp: 4, actorLabel: '@operator', taskId: 'tx' }, 'ws');
  check('fold: a removal event parses with its task id', removed?.type === 'task_removed' && removed.taskId === 'tx');
  check('fold: a removal without a task id is not an event', parsePlanEvent({ id: 'r4', type: 'task_removed', timestamp: 4, actorLabel: '@operator' }, 'ws') === null);
  const before = applyPlanEvents({ goals: [], tasks: [] }, [seed, made, cancelled]);
  check('fold: cancelling keeps the task listed as cancelled', before.tasks.length === 1 && before.tasks[0].status === 'cancelled');
  const after = applyPlanEvents(before, [removed!]);
  check('fold: removing drops it from the plan', after.tasks.length === 0 && after.goals.length === 1);
  const late = applyPlanEvents(after, [cancelled]);
  check('fold: a removal is the last word on that id', late.tasks.length === 0);
}

{
  const claudeCaps = {
    cli: 'claude', installed: true,
    model: { flag: '--model', separator: ' ', choices: ['claude-opus-5'], suggestions: ['opus'], help: '', source: 'binary' as const },
    effort: { flag: '--effort', separator: ' ', choices: ['low', 'medium', 'high', 'xhigh', 'max'], suggestions: [], help: '', source: 'help' as const },
  };
  const codexCaps = {
    cli: 'codex', installed: true,
    model: { flag: '--model', separator: ' ', choices: ['gpt-5.3-codex'], suggestions: [], help: '', source: 'binary' as const },
    effort: { flag: '-c', separator: ' ', choices: ['low', 'medium', 'high', 'xhigh'], suggestions: [], help: '', source: 'binary' as const, configKey: 'model_reasoning_effort' },
  };
  const base = { prompt: 'go', shell: 'posix' as const, autoApprove: false, launchMode: 'normal' as const };
  const withBoth = buildAgentCommand({ ...base, agentType: 'claude', choices: { model: 'opus', effort: 'xhigh', caps: claudeCaps } });
  const cmdOf = (b: ReturnType<typeof buildAgentCommand>) => (b.type === 'single' ? b.command : b.launchCommand);
  check('claude: --model and --effort in the CLI\'s form', cmdOf(withBoth).includes("--model 'opus'") && cmdOf(withBoth).includes("--effort 'xhigh'"), cmdOf(withBoth));
  const codex = buildAgentCommand({ ...base, agentType: 'codex', choices: { model: 'gpt-5.3-codex', effort: 'high', caps: codexCaps } });
  check('codex: effort goes through -c model_reasoning_effort=…', cmdOf(codex).includes("-c 'model_reasoning_effort=high'") && cmdOf(codex).includes("--model 'gpt-5.3-codex'"), cmdOf(codex));
  const codexNotify = buildAgentCommand({ ...base, agentType: 'codex', binDir: 'D:\\proj\\.spalecontest\\swarms\\abc\\bin' });
  const literal = "notify=['node','D:/proj/.spalecontest/swarms/abc/bin/sp-codex-notify.cjs']";
  check('codex: the swarm notify override names the scope bin script (posix)', cmdOf(codexNotify).includes('-c ' + quoteArg(literal, 'posix')), cmdOf(codexNotify));
  const codexNotifyCmd = buildAgentCommand({ ...base, shell: 'cmd' as const, agentType: 'codex', binDir: 'D:\\proj\\.spalecontest\\swarms\\abc\\bin' });
  check('codex: the notify override survives the cmd shell', cmdOf(codexNotifyCmd).includes('-c "' + literal + '"'), cmdOf(codexNotifyCmd));
  const codexNotifyPs = buildAgentCommand({ ...base, shell: 'powershell' as const, agentType: 'codex', binDir: 'D:\\proj\\.spalecontest\\swarms\\abc\\bin' });
  check('codex: the notify override survives PowerShell (single quotes doubled, no double quotes inside)', cmdOf(codexNotifyPs).includes("-c 'notify=[''node'',''D:/proj/.spalecontest/swarms/abc/bin/sp-codex-notify.cjs'']'") && !cmdOf(codexNotifyPs).includes('"node"'), cmdOf(codexNotifyPs));
  const codexResume = buildResumeCommand({ agentType: 'codex', nativeId: 'thread-1', autoApprove: false, launchMode: 'normal', shell: 'posix', binDir: 'D:\\proj\\.spalecontest\\swarms\\abc\\bin' });
  check('codex: a resumed session carries the same notify override', !!codexResume && codexResume.includes('sp-codex-notify.cjs') && codexResume.includes('thread-1'), codexResume);
  const claudeNoNotify = buildAgentCommand({ ...base, agentType: 'claude', binDir: 'D:\\proj\\.spalecontest\\swarms\\abc\\bin' });
  check('claude: no notify override', !cmdOf(claudeNoNotify).includes('notify='), cmdOf(claudeNoNotify));
  const unknown = buildAgentCommand({ ...base, agentType: 'claude', choices: { model: 'opus', effort: 'high', caps: null } });
  check('unknown capabilities: no flag is guessed', !cmdOf(unknown).includes('--model') && !cmdOf(unknown).includes('--effort'), cmdOf(unknown));
  const nothing = buildAgentCommand({ ...base, agentType: 'claude', choices: { caps: claudeCaps } });
  check('no choice: no flag', !cmdOf(nothing).includes('--model') && !cmdOf(nothing).includes('--effort'), cmdOf(nothing));
  const hostile = buildAgentCommand({ ...base, agentType: 'claude', choices: { model: 'opus; rm -rf /', caps: claudeCaps } });
  check('a value that is not an identifier is dropped, not quoted through', !cmdOf(hostile).includes('rm -rf'), cmdOf(hostile));
  const eq = buildAgentCommand({ ...base, agentType: 'claude', choices: { model: 'opus', caps: { ...claudeCaps, model: { ...claudeCaps.model, separator: '=' } } } });
  check('a CLI whose help shows --model=<x> gets the = form', cmdOf(eq).includes("--model='opus'"), cmdOf(eq));
}

{
  const roles = ['coordinator', 'builder', 'scout', 'reviewer'] as const;
  const briefs = roles.map((role) => ({
    role,
    text: buildSwarmBoardPromptPrefix({ rootPath: 'D:\\proj', agentLabel: 'Builder 1', role, goal: 'Ship it', swarmScopeId: sid, allAgents: [{ label: 'Coordinator 1', role: 'coordinator' }, { label: 'Builder 1', role: 'builder' }] }),
  }));
  for (const b of briefs) check(`the ${b.role} brief carries the message shape`, b.text.includes(SWARM_MESSAGE_SHAPE_LINE));
  const resume = buildSwarmResumePrompt({ rootPath: 'D:\\proj', agentLabel: 'Builder 1', role: 'builder', fromLabel: 'Coordinator 1', swarmScopeId: sid });
  check('the resume brief carries it', resume.includes(SWARM_MESSAGE_SHAPE_LINE));
  const taskBrief = buildSwarmTaskPrompt({ rootPath: 'D:\\proj', agentLabel: 'Builder 1', role: 'builder', taskId: 'task-abc12345-def67890', taskTitle: 'Remount probe', swarmScopeId: sid });
  check('the new-task brief carries it', taskBrief.includes(SWARM_MESSAGE_SHAPE_LINE));
  check('the resume nudge carries it', buildSwarmResumeCatchUpNudge({ agentLabel: 'Builder 1', swarmScopeId: sid, rootPath: 'D:\\proj' }).includes(SWARM_MESSAGE_SHAPE_LINE));
  check('the new-task nudge carries it', buildSwarmTaskCatchUpNudge({ agentLabel: 'Builder 1', swarmScopeId: sid, rootPath: 'D:\\proj', taskId: 'task-abc12345-def67890', taskTitle: 'Remount probe' }).includes(SWARM_MESSAGE_SHAPE_LINE));
  check('the shape asks for a headline, a title and no boilerplate', /headline/i.test(SWARM_MESSAGE_SHAPE_LINE) && /Call a task by its title/.test(SWARM_MESSAGE_SHAPE_LINE) && SWARM_MESSAGE_SHAPE_LINE.includes('stock status phrases'));
  const boardMd = generateSwarmBoard({ projectName: 'proj', goal: 'Ship it', agents: [{ label: 'Coordinator 1', role: 'coordinator' }] });
  check('the board says the same thing in one line', boardMd.includes(SWARM_MESSAGE_SHAPE_LINE));
  const one = briefs[1].text;
  check('the brief no longer models "task-3 \'Smoke test\'" as the way to name work', !one.includes("task-3 'Smoke test'"));

  for (const b of briefs) check(`the ${b.role} brief carries the memory rule`, b.text.includes(SWARM_MEMORY_LINE));
  check('the board carries it too, for an agent respawned into a fresh session', boardMd.includes(SWARM_MEMORY_LINE));
  check('the rule names all three areas', MEMORY_AREAS.every((a) => SWARM_MEMORY_LINE.includes(a)));
  check('it says search Wiki first',
    new RegExp(`\\*\\*${AREA_WIKI}\\*\\* holds the settled record: before you rely on`).test(SWARM_MEMORY_LINE)
    && new RegExp(`look in ${AREA_WIKI} with \`memory_search\``).test(SWARM_MEMORY_LINE));
  check('it says an agent writes to Output',
    new RegExp(`\\*\\*${AREA_OUTPUT}\\*\\* takes your own results, through \`memory_write\``).test(SWARM_MEMORY_LINE));
  check('it forbids writing Wiki, and says who owns it',
    new RegExp(`Nothing goes into ${AREA_WIKI} by your hand`).test(SWARM_MEMORY_LINE)
    && /only its distiller adds to it/.test(SWARM_MEMORY_LINE));
  check('and it says where Raw comes from',
    new RegExp(`\\*\\*${AREA_RAW}\\*\\* is unsorted input`).test(SWARM_MEMORY_LINE));
}

{
  const TASKS = [{ id: 'task-mtegxpzn-a692bae1', title: 'Remount probe', status: 'done' }];
  const AGENTS = ['Builder 1', 'Builder 10', 'Scout 1'];
  const ctx = { tasks: TASKS, agents: AGENTS };
  const kinds = (b: Block[]) => b.map((x) => x.kind).join(',');
  const spansOf = (b: Block) => (b.kind === 'para' || b.kind === 'headline' ? b.spans : []);
  const find = (spans: Span[], kind: Span['kind']): Span | undefined => {
    for (const s of spans) {
      if (s.kind === kind) return s;
      if (s.kind === 'strong' || s.kind === 'em') { const inner = find(s.spans, kind); if (inner) return inner; }
    }
    return undefined;
  };

  const headline = parseMessage('**Remount probe passes**\nThe watcher reattaches after a reload.', ctx);
  check('a bold first line is a headline, even with no blank line after it', kinds(headline) === 'headline,para', kinds(headline));
  check('the headline keeps its words and loses its asterisks', spansToText(spansOf(headline[0])) === 'Remount probe passes');
  check('a markdown heading is a headline too', parseMessage('## Codebase report\ntext', ctx)[0].kind === 'headline');
  check('bold in the middle of a sentence stays inline', kinds(parseMessage('It is **done** now', ctx)) === 'para');

  const rich = parseMessage('The run is *green* and `npm test` passes.', ctx);
  check('italics and inline code are read apart', !!find(spansOf(rich[0]), 'em') && !!find(spansOf(rich[0]), 'code'));
  check('snake_case survives: underscores are not italics', spansToText(parseSpans('set SWARM_AGENT_NAME first')) === 'set SWARM_AGENT_NAME first' && !find(parseSpans('set SWARM_AGENT_NAME first'), 'em'));

  const list = parseMessage('Two things:\n- one\n- two', ctx);
  check('a hyphen list is a list, not three paragraphs', kinds(list) === 'para,list' && list[1].kind === 'list' && list[1].items.length === 2, kinds(list));
  const ol = parseMessage('1. first\n2. second', ctx);
  check('a numbered list is ordered', ol[0].kind === 'list' && ol[0].ordered && ol[0].items.length === 2);
  check('an italic line is not mistaken for a bullet', parseMessage('*careful* here', ctx)[0].kind === 'para');

  const fenced = parseMessage('before\n```ts\nconst a = 1;\n```\nafter', ctx);
  check('a fenced block comes out as code with its language', kinds(fenced) === 'para,code,para' && fenced[1].kind === 'code' && fenced[1].lang === 'ts' && fenced[1].text === 'const a = 1;');
  check('an unclosed fence still ends cleanly, which is what a folded body leaves', parseMessage('text\n```\ncut off', ctx).some((b) => b.kind === 'code'));

  const named = parseSpans('task-mtegxpzn-a692bae1 is finished', ctx);
  const ref = find(named, 'task');
  check('a task id becomes the task\'s title', ref?.kind === 'task' && ref.text === 'Remount probe' && ref.resolved && ref.status === 'done', ref);
  check('the id itself is kept, so the click knows where to go', ref?.kind === 'task' && ref.id === 'task-mtegxpzn-a692bae1');
  const unknown = find(parseSpans('task-zzzzzzzz-11112222 vanished', ctx), 'task');
  check('an id with no task behind it falls back to a short id', unknown?.kind === 'task' && unknown.text === 'task-11112222' && !unknown.resolved, unknown);
  check('shortTaskId keeps a plain id it cannot split', shortTaskId('task-42') === 'task-42');

  const at = find(parseSpans('@Builder 10 owns it', ctx), 'mention');
  check('the longest roster label wins, so @Builder 1 cannot eat @Builder 10', at?.kind === 'mention' && at.label === 'Builder 10' && at.known, at);
  const addr = find(parseSpans('sent to @all', ctx), 'mention');
  check('@all is a mention even though it is not an agent', addr?.kind === 'mention' && addr.label === 'all');
  const stranger = find(parseSpans('@nobody replied', ctx), 'mention');
  check('an unknown mention is marked unknown, not coloured as a roster agent', stranger?.kind === 'mention' && !stranger.known);
  const late = find(parseSpans('write to me@1 and then @Builder 1 takes it', ctx), 'mention');
  check('a bare @ earlier in the line does not eat the mention after it', late?.kind === 'mention' && late.label === 'Builder 1' && late.known, late);

  const path = find(parseSpans('edited src/renderer/lib/swarm/prompts.ts, then ran it', ctx), 'path');
  check('a path is set in mono without its trailing comma', path?.kind === 'path' && path.text === 'src/renderer/lib/swarm/prompts.ts', path);
  check('a bare filename counts too', find(parseSpans('see check-swarm.ts for it', ctx), 'path')?.kind === 'path');
  check('"and/or" is prose, not a path', !find(parseSpans('one and/or the other', ctx), 'path'));
  check('a windows path is still one path', find(parseSpans('open D:\\SpaleStudio\\src\\main.ts now', ctx), 'path')?.kind === 'path');
  const huge = 'x'.repeat(80_000);
  const t0 = Date.now();
  parseMessage(huge, ctx);
  const spent = Date.now() - t0;
  check('an 80,000-character token parses in well under a frame budget', spent < 50, `${spent}ms`);
  const paste = `${'stack overflow at frame '.repeat(400)}\n${'a'.repeat(40_000)}\n`.repeat(4);
  const t1 = Date.now();
  parseMessage(paste, ctx);
  const pasted = Date.now() - t1;
  check('a pasted stack trace parses without hanging the pane', pasted < 200, `${pasted}ms`);
  check('a real path still survives the bounded pattern', find(parseSpans(`see ${'deep/'.repeat(12)}file.ts`, ctx), 'path')?.kind === 'path');

  const frames: string[] = [];
  for (let i = 0; i < 1000; i += 1) {
    frames.push(
      `    at Object.fn${i} (D:/proj/src/renderer/components/swarm/SwarmView.tsx:${i}:${i % 90})`
      + ` <- webpack://app/./src/mod${i}.ts?a@b@c=${i} @ 0x${(i * 7919).toString(16)}`
      + ` [owner=build${i}@runner.local] retry @ ${i % 24}h — frame ${i} of the pasted trace`,
    );
  }
  const trace = frames.join('\n');
  check('the pasted-trace corpus is the size the measurement claims',
    trace.length > 200_000 && (trace.match(/@/g) ?? []).length === 5000,
    `${trace.length} bytes, ${(trace.match(/@/g) ?? []).length} at-signs`);
  const t2 = Date.now();
  const traced = parseMessage(trace, ctx);
  const scanned = Date.now() - t2;
  check('200 KB of stack frames with 5,000 at-signs parses in well under a tenth of a second',
    scanned < 100, `${scanned}ms — was 4,036ms when every '@' re-sliced the remainder`);
  const tally: Record<string, number> = {};
  const tallySpans = (spans: readonly Span[]): void => {
    for (const s of spans) {
      tally[s.kind] = (tally[s.kind] ?? 0) + 1;
      if (s.kind === 'strong' || s.kind === 'em') tallySpans(s.spans);
    }
  };
  for (const b of traced) if ('spans' in b) tallySpans(b.spans);
  check('and comes apart into exactly the spans the slower scan found',
    traced.length === 1 && tally.text === 4001 && tally.path === 2000 && tally.mention === 3000 && tally.task === undefined,
    JSON.stringify(tally));
  check('with every character of it accounted for',
    traced.map((b) => ('spans' in b ? spansToText(b.spans) : '')).join('') === trace.trim());

  const html = parseMessage('<b>not bold</b> <script>alert(1)</script>', ctx);
  check('HTML is text, never markup', spansToText(spansOf(html[0])).includes('<b>not bold</b>') && spansToText(spansOf(html[0])).includes('<script>'));
  const pane = readFileSync(join(__dirname, '..', 'src', 'renderer', 'components', 'swarm', 'SwarmChatPane.tsx'), 'utf8');
  const markup = readFileSync(join(__dirname, '..', 'src', 'renderer', 'components', 'common', 'Markup.tsx'), 'utf8');
  check('and the pane has no way to inject any', !pane.includes('dangerouslySetInnerHTML') && !markup.includes('dangerouslySetInnerHTML'));
  check('the pane renders the parsed blocks rather than the raw string', pane.includes('parseMessage(') && pane.includes('<Blocks blocks='));
  check('the pane imports the one shared renderer rather than keeping its own', pane.includes("from '../common/Markup'"));
  check('a task reference in the chat opens the plan on that task', pane.includes('onOpenTask') && markup.includes('onOpenTask'));
  check('the message type is a word, not a capsule', pane.includes('ssc-kind') && !pane.includes("className=\"ssc-to is-type\""));
  check('a path carries its own break opportunities rather than breaking mid-word', markup.includes('<wbr />'));
  check('the modal wears the same mark and role colour as the pane', pane.includes('ssm-who') && /ssm-who[^\n]*--msg-tone/.test(pane));
  const css = ['swarm-styles.css', 'swarm-launch.css'].map(f => readFileSync(join(__dirname, '..', 'src', 'renderer', 'components', 'swarm', f), 'utf8')).join('');
  check('the addressing gives way before the type word does', /\.ssc-to \{ flex: 0 200 auto/.test(css) && /\.ssc-kind \{ flex: 0 1 auto/.test(css));
  check('and in a narrow dock it is dropped whole rather than ellipsised', /@container \(max-width: \d+px\) \{ \.ssc-to \{ display: none/.test(css) && /\.ssc-run \{ container-type: inline-size/.test(css));
  check('Reply takes no width of its own, so no dock width has to drop it', /\.ssc-reply \{ position: absolute;/.test(css) && !/\{[^}]*\.ssc-reply[^}]*\{ display: none/.test(css) && /\.ssc-head:has\(\.ssc-reply\) time/.test(css));
  check('a status run is set in one voice, not four', !/data-type='status'\] \.ssc-body \.ssc-lede \{/.test(css) && /data-type='status'\] \.ssc-body \{[^}]*font-size/.test(css));
  check('a task reference is set as a word in the sentence, not as a button',
    /\.ssc-task \{[^}]*display: inline;/.test(css) && /\.ssc-task \{[^}]*text-align: inherit;/.test(css));
  check('and its underline is drawn on the lines, so both renderings match',
    /\.ssc-task \{[^}]*text-decoration: underline;/.test(css) && !/\.ssc-task \{[^}]*border-bottom:/.test(css));
  check('the hint line never opens with an orphaned separator', !/\.ssv-tip[^{]*::before/.test(css));
  check('with no width to share the dock is a sheet that stops at the composer, and what it covers leaves the tab order',
    /@container swarmview \(max-width: 720px\) \{[\s\S]{0,420}?\.ssd \{ position: absolute; inset: 0 0 var\(--ssv-foot, 0px\);[\s\S]{0,240}?\.ssv-body:has\(\.ssd\) \.ssb-canvas, \.ssv-body:has\(\.ssd\) \.ssv-stagebar \{ visibility: hidden; \}/.test(css));
  check('a message\'s actions stand outside its bubble and take no width from it',
    /\.ssc-message-actions \{ position: absolute;/.test(css) && !/\.ssc-message-actions \{[^}]*float:/.test(css));
  check('the pop centres itself with translate, which its fade-in leaves alone',
    /\.ssb-pop \{[^}]*translate: calc\(-50% \+ var\(--pop-shift, 0px\)\) var\(--pop-lift, 0px\);/.test(css) && !/\.ssb-pop \{[^}]*transform:/.test(css));
  check('a tight tile gives up its clock and its state word before its name',
    /@container ssbhead \(max-width: 240px\) \{ \.ssb-tile-clock \{ display: none; \} \}/.test(css) && /@container ssbhead \(max-width: 200px\) \{ \.ssb-tile-state \{ font-size: 0;/.test(css));
  check('no role colour is used as text in the dock panes',
    ['.ssd-role', '.ssd-task label, .ssd-tail label', '.ssa-name', '.ssa-filter[aria-pressed=\'true\']', '.ssc-who', '.ssc-sys-in b', '.ssc-live-head b', '.ssm-who b']
      .every((rule) => { const at = css.indexOf(`\n${rule} {`); return at >= 0 && /(?:^|[ ;{])color: var\(--text-(primary|secondary|tertiary)\)/.test(css.slice(at, css.indexOf('}', at))); }));
  check('a pressed filter is filled neutrally', /\.ssa-filter\[aria-pressed='true'\] \{[^}]*background: var\(--bg-press\);/.test(css));
  check('and no selection in Swarm borrows the accent-tinted token', !css.includes('--bg-selected') && !/\.is-on \{[^}]*background: rgba\(var\(--accent-rgb\)/.test(css));

  check('an empty message parses to nothing', parseMessage('   \n\n', ctx).length === 0);
  const long = parseMessage(Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n'), ctx);
  check('forty hard-wrapped lines are one paragraph, not forty', long.length === 1 && long[0].kind === 'para');
}

{
  const home = 'C:\\Users\\alex';
  const probeOf = (p: string): FolderProbe => (p ? 'folder' : 'missing');
  const say = (p: string, probe: FolderProbe = probeOf(p)) => describeWorkingFolder(p, { home, probe });

  const refused: Array<[string, string]> = [
    ['C:\\', 'a drive root'],
    ['C:', 'a drive root without its slash'],
    ['/', 'the unix root'],
    ['\\\\server\\share', 'a UNC share root'],
    ['C:\\Users\\alex', 'home itself — the folder the bug was about'],
    ['C:/Users/alex/', 'home spelled the other way, with a trailing slash'],
    ['c:\\users\\ALEX', 'home in the wrong case'],
    ['C:\\Users', 'every account on the machine'],
    ['C:\\Users\\alex\\AppData\\Roaming', 'the roaming profile'],
    ['C:\\Users\\alex\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup', 'the Startup folder'],
    ['C:\\Windows\\Temp', 'inside Windows — no door beside the wall'],
    ['C:\\Program Files', 'Program Files'],
    ['C:\\Program Files (x86)\\thing', 'inside Program Files (x86)'],
    ['C:\\ProgramData', 'ProgramData'],
  ];
  for (const [path, why] of refused) {
    const v = say(path);
    check(`refused, and told why: ${why}`, v.state === 'unsafe-root' && v.message === UNSAFE_ROOT_MESSAGE, JSON.stringify(v));
  }

  const allowed: Array<[string, string]> = [
    ['D:\\SpaleStudio', 'a real project'],
    ['C:\\Users\\alex\\Desktop\\thing', 'under home, but not home'],
    ['C:\\Users\\other\\code', "another account's project — Windows' own permissions cover that"],
    ['\\\\server\\share\\project', 'a project on a share'],
    ['/home/me/code', 'a unix project'],
  ];
  for (const [path, why] of allowed) {
    const v = say(path);
    check(`allowed with nothing to say: ${why}`, v.state === 'ok' && v.ok && v.message === null, JSON.stringify(v));
  }

  check('an empty field says nothing at all', (() => { const v = say(''); return v.state === 'empty' && v.message === null; })());
  check('a folder still being read says nothing yet', (() => { const v = say('D:\\later', 'unknown'); return v.state === 'checking' && v.message === null; })());
  check('a folder that really is missing keeps the old sentence',
    (() => { const v = say('D:\\nope', 'missing'); return v.state === 'missing' && v.message === 'That folder does not exist yet.'; })());
  check('and home is never called missing, whatever the probe answered',
    say('C:\\Users\\alex', 'missing').message === UNSAFE_ROOT_MESSAGE);

  check('with no home known, a drive root is still refused', describeWorkingFolder('C:\\', { home: '', probe: 'folder' }).state === 'unsafe-root');
  check('with no home known, an ordinary folder is not', describeWorkingFolder('C:\\Users\\alex', { home: '', probe: 'folder' }).state === 'ok');

  check('launch refuses home with the rule, not with "not found"',
    workingFolderLaunchError('C:\\Users\\alex', { home, probe: 'folder' }) === UNSAFE_ROOT_MESSAGE);
  check('launch still reports a genuinely missing folder by name',
    workingFolderLaunchError('D:\\nope', { home, probe: 'missing' }) === 'Folder not found: D:\\nope');
  check('launch lets a real project through', workingFolderLaunchError('D:\\SpaleStudio', { home, probe: 'folder' }) === null);

  const trustStore = readFileSync(join(__dirname, '..', 'src', 'renderer', 'stores', 'trust-store.ts'), 'utf8');
  check('the trust toast and the builder say the rule in the same words',
    trustStore.includes('UNSAFE_ROOT_MESSAGE') && !trustStore.includes('it cannot be trusted for running things'));

  const wizard = readFileSync(join(__dirname, '..', 'src', 'renderer', 'components', 'swarm', 'SwarmWizard.tsx'), 'utf8');
  check('the working folder is probed through the ungated picker door',
    wizard.includes('probeFolder(') && !/fsx\.isDirectory\(/.test(wizard));
  check('the completions are read through it too, not through the trust gate',
    wizard.includes('listFoldersIn(') && !/fsx\.listDir\(/.test(wizard));
  check('a keystroke retires the answer already in flight',
    /const req = \+\+reqRef\.current;/.test(wizard) && (wizard.match(/req !== reqRef\.current/g) ?? []).length >= 2);
  check('the field no longer opens prefilled with the one folder the rule refuses',
    !/setRoot\(\(r\) => r \|\| h\)/.test(wizard));
}

{
  const agents = [
    { id: 'a1', label: 'Coordinator 1', agentType: 'claude', lastActivityAt: 100, sessionId: 't1' },
    { id: 'a2', label: 'Builder 1', agentType: 'claude', lastActivityAt: 900 },
    { id: 'a3', label: 'Builder 2', agentType: 'codex', lastActivityAt: 500, sessionId: 't3' },
  ];
  const change = (over: Partial<MemoryChange>): MemoryChange => ({
    when: 1_000, at: '2026-08-30 12:00:00', hub: 'D:\\proj', title: 'A memory',
    kind: 'created', by: 'claude', links: [], summary: '', ...over,
  });

  const impostors = [
    ...agents,
    { id: 'a4', label: 'you', agentType: 'claude', lastActivityAt: 99 },
    { id: 'a5', label: 'SpaleStudio', agentType: 'codex', lastActivityAt: 99 },
  ];
  check('a person is never an agent', matchMemoryAuthor('you', impostors) === null);
  check('the app itself is never an agent', matchMemoryAuthor('SpaleStudio', impostors) === null);
  check('a blank author is nobody', matchMemoryAuthor('', agents) === null && matchMemoryAuthor(undefined, agents) === null);
  check('a CLI nobody in this swarm runs is nobody', matchMemoryAuthor('kimi', agents) === null);
  check('the CLI id finds the one agent that runs it', matchMemoryAuthor('codex', agents)?.label === 'Builder 2');
  check("claude-code is claude", memoryAuthorId('claude-code') === 'claude' && memoryAuthorId('Claude Code') === 'claude');
  check('a record that does name an agent is taken at its word', matchMemoryAuthor('Builder 1', agents)?.id === 'a2');
  check('among several of one CLI, the live one is named', matchMemoryAuthor('claude', agents)?.label === 'Coordinator 1');
  check('with none live, the most recent is named',
    matchMemoryAuthor('claude', agents.map((a) => ({ ...a, sessionId: undefined })))?.label === 'Builder 1');

  const feed = swarmMemoryEntries([
    change({ when: 500, title: 'Before the swarm' }),
    change({ when: 2_000, title: 'By the person', by: 'you' }),
    change({ when: 3_000, title: 'By a builder', by: 'claude', summary: 'the trust rule' }),
    change({ when: 4_000, title: 'By codex', by: 'codex', kind: 'linked', links: ['Trust model', 'Hub rules'] }),
    change({ when: 4_000, title: 'By codex', by: 'codex', kind: 'linked', links: ['Trust model', 'Hub rules'] }),
  ], agents, 1_000);
  check('a write from before the swarm is not the swarm’s', !feed.some((e) => e.title === 'Before the swarm'));
  check('a write of the person’s own is not the swarm’s', !feed.some((e) => e.title === 'By the person'));
  check('the swarm’s own writes are kept', feed.length === 2, JSON.stringify(feed.map((e) => e.title)));
  check('newest first', feed[0].title === 'By codex' && feed[1].title === 'By a builder');
  check('the same record twice is one entry', new Set(feed.map((e) => e.key)).size === feed.length);
  check('each entry names the agent it was matched to', feed[0].agentLabel === 'Builder 2' && feed[1].agentLabel === 'Coordinator 1');
  check('the links come through as titles', feed[0].links.join('|') === 'Trust model|Hub rules');

  check('every kind has a sentence', (['created', 'updated', 'linked', 'renamed', 'deleted'] as const)
    .every((k) => /^[a-z]/.test(memoryChangeVerb(k)) && memoryChangeVerb(k).length > 4));
  check('the summary is what is said when there is one', memoryChangeDetail(change({ summary: 'the trust rule' })) === 'the trust rule');
  check('links stand in for a missing summary',
    memoryChangeDetail(change({ links: ['Trust model'] })) === 'linked to Trust model'
    && memoryChangeDetail(change({ links: ['a', 'b'] })) === 'linked to 2 notes');
  check('nothing to say says nothing', memoryChangeDetail(change({})) === '');
  check('the vault’s own bookkeeping word is not a summary',
    memoryChangeDetail(change({ summary: 'saved' })) === ''
    && memoryChangeDetail(change({ summary: 'saved', links: ['Trust model'] })) === 'linked to Trust model');
  check('a surface with a link cluster is given the words only',
    memoryChangeSummary(change({ summary: 'saved', links: ['a', 'b'] })) === ''
    && memoryChangeSummary(change({ summary: 'the trust rule' })) === 'the trust rule');
  check('but a rename’s summary is real and is kept',
    memoryChangeDetail(change({ kind: 'renamed', summary: 'renamed from Trust; 2 note(s) relinked' })).startsWith('renamed from Trust'));
  check('a summary from an agent is bounded',
    memoryChangeDetail(change({ summary: 'x'.repeat(4000) })).length <= MEMORY_SUMMARY_CHARS);
  check('and flattened, so it cannot become three lines',
    !memoryChangeDetail(change({ summary: 'one\ntwo\r\nthree' })).includes('\n'));

  check('unread counts what arrived since you looked', swarmMemoryUnread(feed, 3_000) === 1);
  check('nothing is unread when you have seen it all', swarmMemoryUnread(feed, 9_000) === 0);
  const folded = foldSwarmMemory(feed, swarmMemoryEntry(change({ when: 5_000, title: 'Newer', by: 'codex' }), agents));
  check('a new write goes to the top', folded[0].title === 'Newer' && folded.length === 3);
  check('a write already in the feed changes nothing at all', foldSwarmMemory(feed, feed[0]) === feed);
  check('and nothing to fold changes nothing at all', foldSwarmMemory(feed, null) === feed);

  const base = change({});
  check('the record’s identity is hub, title, kind and instant',
    memoryChangeKey(base) !== memoryChangeKey(change({ kind: 'updated' }))
    && memoryChangeKey(base) !== memoryChangeKey(change({ when: 1_001 }))
    && memoryChangeKey(base) === memoryChangeKey(change({ by: 'codex', summary: 'other' })));

  const half = { hw: 118, hh: 56 };
  const above = memoryCardSpot({ x: 400, y: 400 }, half, 800);
  check('a card stands clear above its tile', above.place === 'above' && above.y === 400 - half.hh - MEMORY_CARD_GAP);
  check('and the gap is real', 400 - above.y >= half.hh + MEMORY_CARD_GAP);
  const below = memoryCardSpot({ x: 400, y: 60 }, half, 800);
  check('with no room above it goes below', below.place === 'below' && below.y === 60 + half.hh + MEMORY_CARD_GAP);
  check('a card on the left edge stays whole', memoryCardSpot({ x: 4, y: 400 }, half, 800).x === MEMORY_CARD_W / 2);
  check('a card on the right edge stays whole', memoryCardSpot({ x: 796, y: 400 }, half, 800).x === 800 - MEMORY_CARD_W / 2);

  const stage = { w: 900, h: 600 };
  const card = { w: MEMORY_CARD_W, h: 100 };
  const v1 = memoryCardViewport(stage, 800, 1, { x: 0, y: 0 });
  check('the world is centred in the stage, not pinned to its corner',
    v1.originX === (900 - 800) / 2 && v1.originY === (600 - 800) / 2);
  const screenY = (y: number, v = v1) => v.originY + y * v.zoom;
  const screenX = (x: number, v = v1) => v.originX + x * v.zoom;

  const nearTop = { x: 400, y: 400 - 220 };
  check('the tile has room above it in the WORLD and none on the stage',
    nearTop.y - half.hh - MEMORY_CARD_GAP - card.h >= 0 && screenY(nearTop.y) < 100);
  const seen = memoryCardSpot(nearTop, half, 800, card, MEMORY_CARD_GAP, v1);
  check('a tile at the top of the STAGE gets its card underneath',
    seen.place === 'below' && screenY(seen.y) + card.h <= stage.h + 0.001);
  check('and the world would have said above, which is the bug',
    memoryCardSpot(nearTop, half, 800, card).place === 'above');

  const nearBottom = { x: 400, y: 400 + 280 };
  const low = memoryCardSpot(nearBottom, half, 800, card, MEMORY_CARD_GAP, v1);
  check('a tile at the foot of the stage keeps its card above',
    low.place === 'above' && screenY(low.y) - card.h >= -0.001);
  const offRight = memoryCardSpot({ x: 790, y: 400 }, half, 800, card, MEMORY_CARD_GAP, v1);
  check('and a tile at the edge is clamped in the stage, not in the board',
    screenX(790) + card.w / 2 > stage.w
    && Math.abs(screenX(offRight.x) + card.w / 2 - stage.w) < 0.001);

  const v2 = memoryCardViewport(stage, 800, 2, { x: 0, y: 0 });
  const zoomed = memoryCardSpot({ x: 400, y: 400 - 60 }, half, 800, card, MEMORY_CARD_GAP, v2);
  const top2 = (v2.originY + zoomed.y * v2.zoom) - (zoomed.place === 'above' ? card.h * v2.zoom : 0);
  check('the whole card is inside the stage at every zoom',
    top2 >= -0.001 && top2 + card.h * v2.zoom <= stage.h + 0.001);

  const tiny = memoryCardViewport({ w: 900, h: 120 }, 800, 1, { x: 0, y: 0 });
  const squeezed = memoryCardSpot({ x: 400, y: 400 }, half, 800, card, MEMORY_CARD_GAP, tiny);
  const topS = (tiny.originY + squeezed.y * tiny.zoom) - (squeezed.place === 'above' ? card.h : 0);
  check('and when neither side fits, the title is what survives', topS >= -0.001);

  check('the unmeasured height errs tall', MEMORY_CARD_H >= 110);

  check('an empty feed says one sentence', (swarmMemoryEmptyLine(true).match(/\./g) ?? []).length === 1);
  check('and a project with no hub says so instead', swarmMemoryEmptyLine(false) !== swarmMemoryEmptyLine(true));

  const controller = readFileSync(join(__dirname, '..', 'src', 'renderer', 'lib', 'swarm', 'controller.ts'), 'utf8');
  const kinds = Array.from(controller.matchAll(/captureMemory\('([a-z-]+)'/g)).map((m) => m[1]);
  check('the swarm records something', kinds.length >= 4, JSON.stringify(kinds));
  check('and never a kind the shell already writes',
    kinds.every((k) => !MEMORY_HOOK_KINDS.includes(k)), JSON.stringify(kinds));
  check('every kind it does send is one the renderer is allowed',
    kinds.every((k) => (MEMORY_CAPTURE_KINDS as readonly string[]).includes(k)), JSON.stringify(kinds));
  check('the memory server is written before the agents start, not after',
    controller.indexOf('ensureMemoryMcp(') < controller.indexOf('runWithConcurrency(leaders'));

  const read = (...parts: string[]) => readFileSync(join(__dirname, '..', 'src', 'renderer', ...parts), 'utf8');
  const board = read('components', 'swarm', 'SwarmBoard.tsx');
  const pane = read('components', 'swarm', 'SwarmMemoryPane.tsx');
  const cardFile = read('components', 'swarm', 'MemoryNoteCard.tsx');
  const dockFile = read('components', 'swarm', 'SwarmDock.tsx');
  const panel = read('components', 'panels', 'MemoryPanel.tsx');

  check('the board card is placed against the stage, not the board square',
    board.includes('memoryCardViewport(') && cardFile.includes('view: MemoryCardViewport | null'));
  check('and it measures the card rather than assuming its height',
    cardFile.includes('el.offsetHeight'));
  check('a swarm memory watch is keyed by its hub as well as its workspace',
    board.includes('memoryHubKey(hub)') && board.includes('watchSwarmMemory(swarm.workspaceId, memoryHub)')
    && board.includes('useSwarmMemoryHub(swarm.rootPath)') && !board.includes('watchSwarmMemory(swarm.workspaceId, swarm.rootPath)'));
  check('and a destroyed swarm takes its watch with it',
    board.includes('dropMemoryWatch(') && board.includes('watch.deck.clear()'));
  check('the unread count outlives the subtree that draws it',
    pane.includes('unreadCounters') && pane.includes('useSyncExternalStore(counter.subscribe')
    && !/useSwarmMemoryUnread[\s\S]{0,600}useState\(0\)/.test(pane));
  check('a tile watches the hub that owns its folder, not the folder',
    cardFile.includes('resolveMemoryHub(folder)') && !cardFile.includes('subscribeMemoryChanges(folder,'));
  check('and the tile note is chrome rather than terminal output',
    read('components', 'terminal', 'TerminalPanel.tsx').includes('ssmn-tile-band'));
  check('pressing a title looks again before giving up on it',
    panel.includes('noteRetry') && panel.indexOf('noteRetry.current = noteRequest') < panel.indexOf("open(hit ? { kind: 'note'"));
  const minW = Number(/const MIN_W = (\d+)/.exec(dockFile)?.[1] ?? 0);
  check('the dock is never narrower than its panes are worth reading',
    minW >= 345, String(minW));

  const tileHeader = read('components', 'terminal', 'TerminalHeader.tsx');
  check('the board offers Follow only while the agent has a live terminal',
    board.includes('const canFollow = isAgentLive(agent)')
    && /\{canFollow && agent\.sessionId && \(/.test(board));
  check('and it follows through the presence store, not by opening a file itself',
    board.includes('watchAgent(agent.sessionId as string)')
    && !/OPEN_FILE_IN_EDITOR_EVENT/.test(board));
  check('the terminal tile watches the same way, from the same place',
    tileHeader.includes("from '../../stores/presence-store'")
    && tileHeader.includes('watchAgent(session.id)')
    && tileHeader.includes('s.following === session.id'));
  check('and only on an agent tile that has a panel to follow in',
    /session\.type === 'agent' && !isFloating && \(/.test(tileHeader));

  const swarmCss = ['swarm-styles.css', 'swarm-launch.css'].map(f => readFileSync(join(__dirname, '..', 'src', 'renderer', 'components', 'swarm', f), 'utf8')).join('');
  const header = read('components', 'swarm', 'SwarmHeader.tsx');

  check('the row of views wraps rather than shrinking its words',
    /\.ssv-views \{[^}]*flex-wrap: wrap/.test(swarmCss)
    && /\.ssv-view \{[^}]*flex-shrink: 0/.test(swarmCss)
    && !/\.ssv-view \{[^}]*text-overflow: ellipsis/.test(swarmCss));
  check('and the dock keeps its close button at the edge of its head',
    /\.ssd-close \{[^}]*flex-shrink: 0/.test(swarmCss)
    && /\.ssd-bar \{[^}]*display: flex/.test(swarmCss)
    && /<button type="button" className="ssv-icon-btn ssd-close"/.test(dockFile));
  check('and every view is one the header offers, with the agent pane still reachable from the dock',
    dockFile.includes("onSelectTab('agent-detail')")
    && ['Board', 'Roster', 'Plan', 'Chat', 'Activity', 'Memory', 'Git'].every((word) => header.includes(`label: '${word}'`)));

  check('a memory card is never ellipsised',
    /^\.ssmn-title \{[^}]*white-space: normal/m.test(swarmCss)
    && !/^\.ssmn-title \{[^}]*text-overflow: ellipsis/m.test(swarmCss)
    && !/\.ssmn-detail \{[^}]*-webkit-line-clamp/.test(swarmCss));
  check('only the tile-sized version keeps one line',
    /\.ssmn-card\.is-minimal \.ssmn-title \{[^}]*text-overflow: ellipsis/.test(swarmCss));

  check('a git card never ellipsises the branch it names',
    !/\.ssgc-where \{[^}]*text-overflow: ellipsis/.test(swarmCss)
    && /\.ssgc-where \{[^}]*white-space: normal/.test(swarmCss)
    && /\.ssgc-where \{[^}]*overflow-wrap: break-word/.test(swarmCss));

  check('the swarm header does not shout its folder',
    !/\.ssv-path \{[^}]*text-transform: uppercase/.test(swarmCss));
  check('and does not cut it either',
    !/\.ssv-path \{[^}]*text-overflow: ellipsis/.test(swarmCss));
  check('and does not say it twice when the swarm is named after it',
    header.includes('folderIsTheName'));

  const NO_CUT = [
    '.ssv-goal-title',
    '.ssv-mission-text',
    '.ssv-name',
    '.ssv-name-text',
    '.ssv-goal-row > span',
    '.ssb-pop-task em',
    '.ssd-task em',
    '.ssg-task-title',
    '.ssg-task-why',
    '.ssp-goal',
    '.sspc-title',
  ];
  const rule = (sel: string) => new RegExp(`^${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{[^}]*`, 'm');
  const cut = NO_CUT.filter((sel) => {
    const m = swarmCss.match(rule(sel));
    return !m || /text-overflow: ellipsis/.test(m[0]) || /white-space: nowrap/.test(m[0]);
  });
  check('no goal, mission or task title in the swarm views ends in an ellipsis', cut.length === 0, cut.join(', '));
  check('the scale carries no text at all',
    !swarmCss.includes('.ssv-scale-name') && !swarmCss.includes('.ssv-goal-title-head')
    && !header.includes('ssv-scale-name') && !header.includes('splitGoalTitle'));
  check('and the titles get a line of their own rather than the width left over',
    /\.ssv-goal-line \{[^}]*flex-wrap: wrap/.test(swarmCss)
    && /<\/div>\s*\{\/\*[\s\S]*?\*\/\}\s*\{!missionSaysTheOnlyGoal && goals\.length > 0 && \(\s*<div className="ssv-goal-line">/.test(header));
  check('a lone goal the mission already says is printed once, above',
    header.includes('missionSaysTheOnlyGoal') && header.includes('sameText(goals[0].goal.title, mission)'));
  const fold = readFileSync(join(__dirname, '..', 'src', 'renderer', 'lib', 'swarm', 'plan-fold.ts'), 'utf8');
  check('...even when the plan fold cut the title short of the brief',
    fold.includes('title: str(raw.goal.title, 240)') && header.includes('b.startsWith(a)')
    && !header.includes('flat(goals[0].goal.title) === flat(mission)'));
  check('and a plan with a goal but no tasks says so instead of measuring nothing',
    header.includes("liveTasks.length === 0 ? 'No tasks yet'") && !header.includes('"0 of 0 tasks" can only be'));
  check('a path and a terminal tail still give up their ends',
    /\.ssb-pop-cwd \{[^}]*text-overflow: ellipsis/.test(swarmCss)
    && /\.ssd-cwd \{[^}]*text-overflow: ellipsis/.test(swarmCss)
    && /\.ssd-tail div \{[^}]*text-overflow: ellipsis/.test(swarmCss)
    && /\.ssb-pop-tail div \{[^}]*text-overflow: ellipsis/.test(swarmCss));

  const gitFeed = read('lib', 'swarm', 'git-feed.ts');
  const gitCard = read('components', 'swarm', 'GitEventCard.tsx');
  check('the repository is watched the way memory changes are',
    gitFeed.includes('export function subscribeGitEvents') && gitFeed.includes('feed.primed')
    && gitFeed.includes('document.hidden'));
  check('a first read announces nothing',
    /if \(!feed\.primed\) \{[\s\S]*?feed\.primed = true;[\s\S]*?return;/.test(gitFeed));
  check('a push is an ahead count that fell', gitFeed.includes("kind: 'push'") && gitFeed.includes('feed.ahead'));
  check('the roster is read at delivery, not captured at subscribe',
    board.includes('useSwarmStore.getState().swarms[workspaceId]') && board.includes('swarmGitEvent(record, swarm.agents)'));
  check('a commit nobody can attribute stands on the swarm\u2019s own tile',
    board.includes("a.role === 'coordinator'"));
  check('the git card is the memory card with a different noun',
    gitCard.includes("className={`ssmn-card") && gitCard.includes('memoryCardSpot('));
  check('and the swarm mounts the app\u2019s own Git panel rather than a second one',
    read('components', 'swarm', 'SwarmGitPane.tsx').includes('<GitTab') && dockFile.includes("SwarmGitPane as GitPane"));
}

{
  check('the Pair preset is first and is two agents',
    SWARM_PRESETS[0].id === 'pair-2' && SWARM_PRESETS[0].count === 2 && SWARM_PRESETS[0].label === 'Pair'
    && SWARM_PRESETS[0].description === 'Builder and reviewer');
  const twoRoles = rosterRoles(2);
  check('generateRoster(2) is builder + reviewer with NO coordinator',
    twoRoles.length === 2 && twoRoles[0] === 'builder' && twoRoles[1] === 'reviewer'
    && isPairRoster(twoRoles.map((role) => ({ role }))));
  check('three agents still start with a coordinator', rosterRoles(3)[0] === 'coordinator');
  check('every preset has exactly its own count of roles', SWARM_PRESETS.every((p) => p.roles.length === p.count));
  check('every preset resolves to itself', SWARM_PRESETS.every((p) => presetOf(p.roles)?.id === p.id));
  check('no two presets are the same team', SWARM_PRESETS.every((p, i) =>
    SWARM_PRESETS.findIndex((q) => q.roles.length === p.roles.length && [...q.roles].sort().join(',') === [...p.roles].sort().join(',')) === i));
  check('a fresh roster of each DEFAULT preset size is that preset',
    SWARM_PRESETS.filter((p) => !p.variantOf).every((p) => presetOf(rosterRoles(p.count))?.id === p.id));
  check('the same team in another order is still the preset', presetOf([...rosterRoles(3)].reverse())?.id === 'core-3');
  const team = (id: string) => SWARM_PRESETS.find((p) => p.id === id)!.roles.join(',');
  check('Pair is a builder and a reviewer', team('pair-2') === 'builder,reviewer');
  check('Core is coordinator, builder, reviewer', team('core-3') === 'coordinator,builder,reviewer');
  check('Recon stays available as the other three', team('recon-3') === 'coordinator,builder,scout');
  check('Squad is the recommended five', team('squad-5') === 'coordinator,builder,builder,scout,reviewer'
    && SWARM_PRESETS.find((p) => p.id === 'squad-5')?.recommended === true);
  check('Squad · verify trades the scout for a verifier', team('verify-5') === 'coordinator,builder,builder,verifier,reviewer');
  check('Crew is four builders with a scout, a reviewer and a verifier',
    team('crew-8') === 'coordinator,builder,builder,builder,builder,scout,reviewer,verifier');
  check('Full Swarm is six builders, two scouts, two reviewers and a verifier',
    team('full-12') === 'coordinator,builder,builder,builder,builder,builder,builder,scout,scout,reviewer,reviewer,verifier');
  check('no default roster under eight agents carries a verifier',
    [2, 3, 4, 5, 6, 7].every((n) => !rosterRoles(n).includes('verifier')));
  check('every default roster from eight up carries exactly one verifier',
    [8, 9, 10, 12, 16].every((n) => rosterRoles(n).filter((r) => r === 'verifier').length === 1));
  check('a saved three of coordinator, builder and scout is still Recon',
    presetOf(['coordinator', 'builder', 'scout'])?.id === 'recon-3');
  check('a saved eight in the old shape is nobody\'s preset rather than silently rewritten',
    presetOf(['coordinator', 'builder', 'builder', 'builder', 'builder', 'builder', 'scout', 'reviewer']) === null);
  check('one agent removed is nobody\'s preset', presetOf(rosterRoles(5).slice(1)) === null);
  check('and Core without its coordinator really is the Pair', presetOf(rosterRoles(3).slice(1))?.id === 'pair-2');
  check('one role changed is nobody\'s preset', presetOf(['coordinator', 'builder', 'builder']) === null);
  check('two builders are not the pair', presetOf(['builder', 'builder']) === null);
  {
    const roster = (over: Partial<{ status: string; sessionId: string; scheduling: 'queued' | 'admitted' | 'parked' }>) =>
      JSON.parse(agentsJson([{ label: 'A', role: 'builder' as const, ...over }]))[0].status as string;
    check('a live session is ready', roster({ status: 'running', sessionId: 's1', scheduling: 'admitted' }) === 'ready');
    check('an agent waiting for its first task is standby, not queued',
      roster({ status: 'standby', scheduling: 'queued' }) === 'standby');
    check('an agent waiting for a machine slot is queued',
      roster({ status: 'spawning', scheduling: 'queued' }) === 'queued');
    check('an agent that handed its turn back is parked',
      roster({ status: 'idle', sessionId: 's1', scheduling: 'parked' }) === 'parked');
    check('a finished agent is done and an errored one is stopped',
      roster({ status: 'done' }) === 'done' && roster({ status: 'error' }) === 'stopped');
    check('and with no session and nothing scheduled it reads standby rather than ready',
      roster({ status: 'idle' }) === 'standby');
    check('the fingerprint moves when a status moves, and not otherwise',
      rosterFingerprint([{ label: 'A', role: 'builder', status: 'standby' }]) !== rosterFingerprint([{ label: 'A', role: 'builder', status: 'running', sessionId: 's1' }])
      && rosterFingerprint([{ label: 'A', role: 'builder', status: 'running', sessionId: 's1' }]) === rosterFingerprint([{ label: 'A', role: 'builder', status: 'running', sessionId: 's2' }]));
  }
  check('a pair is two agents and no coordinator, nothing else',
    !isPairRoster([{ role: 'coordinator' }, { role: 'builder' }])
    && !isPairRoster([{ role: 'builder' }, { role: 'builder' }, { role: 'reviewer' }])
    && isPairRoster([{ role: 'builder' }, { role: 'reviewer' }]));
  check('the shape is read off the roster when the flag is missing, and the flag wins when set',
    swarmShapeOf({ agents: [{ role: 'builder' }, { role: 'reviewer' }] }) === 'pair'
    && swarmShapeOf({ agents: [{ role: 'coordinator' }, { role: 'builder' }] }) === 'swarm'
    && swarmShapeOf({ shape: 'swarm', agents: [{ role: 'builder' }, { role: 'reviewer' }] }) === 'swarm');

  const pairRoster = [{ label: 'Builder 1', role: 'builder' as const }, { label: 'Reviewer 1', role: 'reviewer' as const }];
  const pairBrief = (role: SwarmRole, label: string) => buildSwarmBoardPromptPrefix({
    rootPath: 'D:\\proj', agentLabel: label, role, goal: 'Ship it', swarmScopeId: sid, shape: 'pair', allAgents: pairRoster,
  });
  const pb = pairBrief('builder', 'Builder 1');
  const pr = pairBrief('reviewer', 'Reviewer 1');
  check('both pair briefs carry the style lines',
    [pb, pr].every((t) => t.includes(SWARM_REPLY_STYLE_LINE) && t.includes(SWARM_MESSAGE_SHAPE_LINE)));
  check('the pair builder never names a Coordinator', !/coordinator/i.test(pb));
  check('the pair reviewer never names a Coordinator either', !/coordinator/i.test(pr));
  check('the pair builder writes its own task list, in its first turn',
    pb.includes('**First turn.**') && pb.includes('--owner "Builder 1"') && pb.includes('keep any ids already there'));
  check('the pair builder reports worker_done to the Reviewer by name',
    pb.includes('--to "Reviewer 1" --type worker_done'));
  check('pair escalations go to the operator', [pb, pr].every((t) => t.includes('--to "@operator" --type escalation')));
  check('the pair reviewer moves the task itself',
    pr.includes('sp-swarm task update --id <task-id> --status done --note "approved: summary"')
    && pr.includes('--status building'));
  check('the pair reviewer is handed the patch folder, not scrollback',
    pr.includes(`.spalecontest\\swarms\\${sid}\\review`));
  check('approval ends the mission: swarm_complete to @all and @operator, from the reviewer',
    pr.includes('--to "@all" --type swarm_complete') && pr.includes('--to "@operator" --type swarm_complete'));
  check('a swarm-shaped brief is untouched by the pair work',
    buildSwarmBoardPromptPrefix({ rootPath: 'D:\\proj', agentLabel: 'Builder 1', role: 'builder', goal: 'Ship it', swarmScopeId: sid, allAgents: pairRoster })
      .includes("the Coordinator's assignment mail"));

  const pairBoard = generateSwarmBoard({ projectName: 'proj', goal: 'Ship it', shape: 'pair', agents: pairRoster });
  check('the pair board assigns structured planning to the builder and automatic mirroring to the app',
    pairBoard.includes('Planning: the Builder files the whole task list itself')
    && pairBoard.includes('Studio copies that structured plan to SpaleBoard on its own')
    && pairBoard.includes('the Builder opens the first task')
    && !pairBoard.includes('the Coordinator opens the first task'));
  check('a shapeless board still reads for a coordinator',
    generateSwarmBoard({ projectName: 'proj', goal: 'Ship it', agents: pairRoster }).includes('Planning: the Coordinator files each task'));

  const sysNote = (n: number): SwarmTaskNote => ({ id: `n${n}`, agentLabel: SYSTEM_LABEL, text: reviewRoundNoteText(n, 'x.patch'), timestamp: n });
  const agentNote: SwarmTaskNote = { id: 'na', agentLabel: 'Builder 1', text: 'Review round 9 — nice try', timestamp: 9 };
  check('rounds are counted only from SpaleStudio\u2019s own notes',
    countReviewRounds([]) === 0
    && countReviewRounds([sysNote(1)]) === 1
    && countReviewRounds([sysNote(1), sysNote(2), agentNote]) === 2);
  check('the third arrival at review is the hard stop', PAIR_REVIEW_MAX_ROUNDS === 2 && PAIR_REVIEW_STOP_ROUND === 3);
  check('newestRoundNoteAt reads only SpaleStudio’s own round notes',
    newestRoundNoteAt([]) === null
    && newestRoundNoteAt([agentNote]) === null
    && newestRoundNoteAt([sysNote(1), sysNote(2), agentNote]) === 2);
  {
    const noteAt = newestRoundNoteAt([sysNote(1)]);
    const replayedTransitionAt = 0.5;
    const freshTransitionAt = 5;
    check('a replayed arrival at review is older than its own round note (skip)',
      noteAt !== null && noteAt >= replayedTransitionAt);
    check('a fresh arrival at review is younger than every round note (relay)',
      noteAt !== null && noteAt < freshTransitionAt);
  }
  const rel = reviewPatchRelPath('D:\\proj', sid, 'task-1', 2);
  check('the round patch lives inside the ignored .spale folder',
    rel === `.spalecontest\\swarms\\${sid}\\review\\task-1-2.patch`
    && reviewPatchRelPath('/home/me/p', sid, 'task-1', 1) === `.spalecontest/swarms/${sid}/review/task-1-1.patch`);
  const mail = reviewRequestMailBody({ taskTitle: 'Ship it', taskId: 'task-1', round: 1, patchRelPath: rel });
  check('the review mail opens with a bold headline, names the patch path and both verdict commands',
    mail.startsWith('**Review requested: Ship it**') && mail.includes(rel)
    && mail.includes('--status building') && mail.includes('--status done'));
  check('the review mail keeps to the house bounds', mail.length <= 4000 && mail.split('\n').length <= 5);
  check('the cap line names the task and asks the person to step in',
    reviewCapChatLine('Ship it').includes('"Ship it"') && /step in/i.test(reviewCapChatLine('Ship it')));
  check('a pair task in review says which round, from the notes',
    pairTaskReviewLine({ status: 'review', notes: [sysNote(1)] }) === `round 1 of ${PAIR_REVIEW_MAX_ROUNDS}`
    && pairTaskReviewLine({ status: 'review', notes: [] }) === null
    && pairTaskReviewLine({ status: 'building', notes: [sysNote(1)] }) === null);

  const pairRoom = { width: 1200, height: 700, centerX: 400, top: 100 };
  const pts = layoutSwarm([{ label: 'Reviewer 1', role: 'reviewer' }, { label: 'Builder 1', role: 'builder' }], pairRoom).tiles;
  const b = pts.get('Builder 1')!;
  const r = pts.get('Reviewer 1')!;
  check('the pair layout puts both tiles on one line', b.y === r.y && b.h === r.h);
  check('the writer stands left and the reviewer right, whichever way the roster was typed',
    b.x + b.w < r.x && b.role === 'builder' && r.role === 'reviewer');
  const cpts = layoutSwarm([{ label: 'B', role: 'builder' }, { label: 'R', role: 'reviewer' }], pairRoom, { compact: true }).tiles;
  check('the compact board draws the pair closer together',
    cpts.get('R')!.x - cpts.get('B')!.x < r.x - b.x);
}

{
  const keeper = createMenuTailKeeper();

  keeper.feed('t1', 'Bash command\r\n\u001b[1mpowershell -Command "npm test"\u001b[0m\r\n');
  keeper.feed('t1', 'Do you want to proceed?\r\n> 1. Yes\r\n  2. No\r\n');
  const tail = keeper.tail('t1') ?? '';
  check('the tail is ANSI-stripped', tail.includes('powershell -Command') && !tail.includes('\u001b'), tail);
  check('a fed menu matches the CLI permission pattern on the tail', permissionPatternFor('claude').test(tail));
  check('and the generic pattern too, for a CLI the roster cannot name', permissionPatternFor(undefined).test(tail));

  const consent = createMenuTailKeeper();
  consent.feed('t5', 'WARNING: Claude Code running in Bypass Permissions mode\r\n\r\n'
    + 'By proceeding, you accept all responsibility for actions taken while running in Bypass Permissions mode.\r\n\r\n'
    + '❯ No, exit\r\n  Yes, I accept\r\n\r\nEnter to confirm · Esc to cancel\r\n');
  check('the bypass-permissions consent dialog holds the gate', permissionPatternFor('claude').test(consent.tail('t5') ?? ''));
  const trust = createMenuTailKeeper();
  trust.feed('t6', 'Quick safety check: Is this a project you created or one you trust?\r\n\r\n'
    + '❯ No, exit\r\n  Yes, I trust this folder\r\n\r\nEnter to confirm · Esc to cancel\r\n');
  check('the folder-trust dialog holds the gate', permissionPatternFor('claude').test(trust.tail('t6') ?? ''));
  const mcp = createMenuTailKeeper();
  mcp.feed('t7', 'New MCP server found in this project: spalecontest-memory\r\n\r\n  Use this MCP server\r\n'
    + '❯ Continue without using this MCP server\r\n\r\nEnter to confirm · Esc to cancel\r\n');
  check('any Enter-to-confirm selector holds the gate', permissionPatternFor('claude').test(mcp.tail('t7') ?? ''));

  const collapsed = createMenuTailKeeper();
  collapsed.feed('t8', 'uacceptallresponsibilityforactionstakenwhilerunninginBypassPermissionsmode.'
    + 'https://code.claude.com/docs/en/security❯No,exitYes,IacceptEntertoconfirm·Esctocancel');
  check('the same dialog with its whitespace collapsed still holds the gate',
    permissionPatternFor('claude').test(collapsed.tail('t8') ?? ''));

  check('the generic pattern holds on the consent dialog too',
    permissionPatternFor(undefined).test(consent.tail('t5') ?? '')
    && permissionPatternFor(undefined).test(collapsed.tail('t8') ?? '')
    && permissionPatternFor(undefined).test(trust.tail('t6') ?? '')
    && permissionPatternFor(undefined).test(mcp.tail('t7') ?? ''));

  const echo = createMenuTailKeeper();
  echo.feed('t2', 'y');
  echo.feed('t2', '\r\n');
  check('keystroke echoes leave no tail', echo.tail('t2') === undefined);

  const heard = createMenuTailKeeper();
  check('a session nothing has arrived for is unwitnessed', !heard.witnessed('t9'));
  heard.feed('t9', 'y');
  check('keystroke echoes witness nothing', !heard.witnessed('t9'));
  heard.feed('t9', 'real output from the CLI\r\n');
  check('real output witnesses the session', heard.witnessed('t9'));
  heard.retire('t9');
  check('a turn boundary retires the tail but never the witness', heard.tail('t9') === undefined && heard.witnessed('t9'));
  heard.prune(new Set());
  check('the witness leaves only with the session', !heard.witnessed('t9'));

  check('MENU_TAIL_MAX matches the pair tail window', MENU_TAIL_MAX === 2000);
  keeper.feed('t1', 'x'.repeat(3 * MENU_TAIL_MAX));
  check('the tail never grows past the window', (keeper.tail('t1') ?? '').length === MENU_TAIL_MAX);

  keeper.feed('t3', 'other session output here\n');
  keeper.retire('t1');
  check('retiring one session leaves the others', keeper.tail('t1') === undefined && keeper.tail('t3') !== undefined);
  keeper.feed('t4', 'yet another session speaking\n');
  keeper.prune(new Set(['t4']));
  check('pruning keeps only the sessions the swarm tracks',
    keeper.tail('t3') === undefined && keeper.tail('t4') !== undefined && keeper.size() === 1);

  check('Stop, UserPromptSubmit, SessionStart and SessionEnd are boundaries',
    ['Stop', 'UserPromptSubmit', 'SessionStart', 'SessionEnd'].every(isTurnBoundary));
  check('Notification is not a boundary — it is how a menu ANNOUNCES itself',
    !isTurnBoundary('Notification') && !isTurnBoundary('PreToolUse') && !isTurnBoundary(''));

  const src = readFileSync(join(__dirname, '..', 'src', 'renderer', 'lib', 'swarm', 'controller.ts'), 'utf8');
  const wake = src.slice(src.indexOf('private async wakeAgent'), src.indexOf('private wakePolicy'));
  check('wakeAgent consults both witnesses, tail included — and names the CLI itself',
    wake.includes('awaitingPermissionMenu(a.sessionId, this.menuTails.tail(a.sessionId), a.agentType)'));
  check('a gated wake is skipped before anything is counted or typed',
    wake.indexOf('awaitingPermissionMenu(') !== -1 && wake.indexOf('wakeBudget.reserveWake(') !== -1
    && wake.indexOf('awaitingPermissionMenu(') < wake.indexOf('wakeBudget.reserveWake(')
    && wake.indexOf('awaitingPermissionMenu(') < wake.indexOf('pasteInstruction('));
  check('the monitor-only witness is gone from the wake path', !src.includes('sessionHasOpenPrompt('));
  const hook = src.slice(src.indexOf('private onHookEvent'), src.indexOf('private onSubagentEvent'));
  check('a relayed turn boundary retires the tail',
    hook.includes('if (isTurnBoundary(name)) this.menuTails.retire(sessionId);'));
  check('an exit retires it too', /onTerminalExit\(\(sessionId\) => \{\s*this\.menuTails\.retire\(sessionId\);/.test(src));
  const feed = src.slice(src.indexOf('onTerminalData((sessionId, data)'), src.indexOf('onTerminalExit((sessionId)'));
  check('the tail is fed only for sessions a swarm agent holds',
    feed.includes('if (!this.isSwarmSession(sessionId)) return;')
    && feed.indexOf('!this.isSwarmSession(') < feed.indexOf('this.menuTails.feed(sessionId, data);'));
  check('and the archive that session is writing to is recorded off the same chunk',
    feed.includes('this.rememberArchive(sessionId);'));
  const guardrail = src.slice(src.indexOf('private async guardrailTick'));
  check('and pruned to the tracked sessions on the guardrail tick',
    /const sessionIds = this\.swarmSessionIds\(\);\s*this\.menuTails\.prune\(sessionIds\);/.test(guardrail));
  check('parked input witnesses are pruned against the same tracked sessions',
    guardrail.includes('for (const sessionId of this.parkedInputWitness.keys()) if (!sessionIds.has(sessionId)) this.parkedInputWitness.delete(sessionId);'));
  check('a hook boundary, a status-file idle and an exit are the ONLY three retire paths',
    (src.match(/menuTails\.retire\(/g) ?? []).length === 3);
  check('the status-file idle retires the tail beside the stop it puts on record',
    /this\.menuTails\.retire\(a\.sessionId\);\s*this\.stoppedTurns\.set\(a\.sessionId, at\);/.test(src));
  const monitorStatus = src.slice(src.indexOf('private onMonitorStatus'), src.indexOf('private async onHeartbeatStale'));
  check('the monitor\'s idle judgment never touches the tail', !monitorStatus.includes('menuTails'));
}

{
  const coordinated = [{ label: 'Coordinator 1', role: 'coordinator' as const }, { label: 'Builder 1', role: 'builder' as const }];
  const pair = [{ label: 'Builder 1', role: 'builder' as const }, { label: 'Reviewer 1', role: 'reviewer' as const }];
  const t = (status: SwarmTaskStatus, owner?: string) => ({ status, ownerAgentLabel: owner });
  const cp = nudgePlan(coordinated, [t('building', 'Builder 1')]);
  check('a coordinated swarm still nudges its coordinator', cp.target === 'Coordinator 1' && cp.buttonLabel === 'Wake coordinator');
  const rv = nudgePlan(pair, [t('review', 'Builder 1')]);
  check('a pair with work in review nudges the reviewer by name', rv.target === 'Reviewer 1' && rv.buttonLabel === 'Wake Reviewer 1');
  const bd = nudgePlan(pair, [t('building', 'Builder 1')]);
  check('a pair mid-build nudges the member holding the task', bd.target === 'Builder 1' && bd.buttonLabel === 'Wake Builder 1');
  check('a pair with no plan yet nudges the builder, who writes it', nudgePlan(pair, []).target === 'Builder 1');
  check('a two-builder pair in review nudges the one not owning the work',
    nudgePlan([{ label: 'Builder 1', role: 'builder' as const }, { label: 'Builder 2', role: 'builder' as const }], [t('review', 'Builder 1')]).target === 'Builder 2');
  check('done and cancelled tasks steer the nudge nowhere', nudgePlan(pair, [t('done', 'Builder 1'), t('cancelled', 'Reviewer 1')]).target === 'Builder 1');
  check('the pair button always names the recipient the mail goes to', rv.buttonLabel === `Wake ${rv.target}` && bd.buttonLabel === `Wake ${bd.target}`);
  check('a pair nudge never claims a coordinator or mails the whole roster', rv.target !== '@all' && !rv.message.includes('workers'));

  const headerSrc = readFileSync(join(__dirname, '..', 'src', 'renderer', 'components', 'swarm', 'SwarmHeader.tsx'), 'utf8');
  check('the header button takes its words from nudgePlan',
    headerSrc.includes('nudgePlan(swarm.agents, swarm.tasks).buttonLabel') && !headerSrc.includes('>Wake coordinator<'));
  const ctl = readFileSync(join(__dirname, '..', 'src', 'renderer', 'lib', 'swarm', 'controller.ts'), 'utf8').replace(/\r\n/g, '\n');
  const controllerAst = ts.createSourceFile('controller.ts', ctl, ts.ScriptTarget.Latest, true);
  const controllerClass = controllerAst.statements.find((node): node is ts.ClassDeclaration =>
    ts.isClassDeclaration(node) && node.name?.text === 'SwarmController');
  const methodBody = (name: string): string => {
    const method = controllerClass?.members.find((node): node is ts.MethodDeclaration =>
      ts.isMethodDeclaration(node) && node.name.getText(controllerAst) === name);
    if (!method?.body) throw new Error(`Missing controller method: ${name}`);
    return method.body.getText(controllerAst);
  };
  check('the controller sends to the same plan\'s target',
    ctl.includes('nudgePlan(s.agents, s.tasks)') && !ctl.includes("'@all', 'Status check"));


  const actingGuard = /\n[ \t]*if \(this\.watchOnly\.has\(workspaceId\)\) return;/g;
  check('the acting paths stand down for a watch-only swarm',
    (ctl.match(actingGuard) || []).length >= 2, (ctl.match(actingGuard) || []).length);
  check('...including the reaction path that wakes, respawns and relays',
    /\n[ \t]*if \(this\.watchOnly\.has\(workspaceId\)\) return;\n[ \t]*if \(this\.halted\.has\(workspaceId\)\) return;/.test(methodBody('onPlanEvents')));
  check('opening the view is what graduates it to acting',
    /this\.watchOnly\.delete\(workspaceId\);\s*this\.attached\.add\(workspaceId\);/.test(methodBody('attach')));
  check('adoption marks the swarm watch-only before it touches anything',
    /this\.watchOnly\.add\(ws\);\s*reconcileWithLiveTerminals\(ownedAlive, ws, this\.launching\);/.test(methodBody('adoptLiveSwarms')));
  check('a swarm with nothing alive is never adopted',
    /const alive = await this\.liveTerminalIds\(undefined, live\);\s*if \(alive\.size === 0\) return;/.test(methodBody('adoptLiveSwarms')));
}

async function checkWitnessProbe(): Promise<void> {
  const fake = (opts: {
    witnessed?: boolean;
    size?: { cols: number; rows: number } | null;
    speakOnResize?: string | null;
  } = {}) => {
    const keeper = createMenuTailKeeper();
    if (opts.witnessed) keeper.feed('s1', 'earlier real output\r\n');
    const calls: Array<[number, number]> = [];
    let waited = 0;
    let clock = 1_000_000;
    const probe = createWitnessProbe({
      witnessed: (id) => keeper.witnessed(id),
      size: () => (opts.size === undefined ? { cols: 120, rows: 30 } : opts.size),
      resize: (id, cols, rows) => {
        calls.push([cols, rows]);
        if (opts.speakOnResize) keeper.feed(id, opts.speakOnResize);
      },
      wait: (ms) => { waited += ms; return Promise.resolve(); },
      now: () => clock,
    });
    return { probe, keeper, calls, waitedMs: () => waited, tick: (ms: number) => { clock += ms; } };
  };

  const seen = fake({ witnessed: true });
  check('a witnessed session skips the probe — no jiggle at all',
    (await seen.probe.probe('s1')) === 'witnessed' && seen.calls.length === 0);

  const menu = fake({ speakOnResize: 'Do you want to proceed?\r\n> 1. Yes\r\n  2. No\r\n' });
  check('an unwitnessed session is jiggled one column down and straight back',
    (await menu.probe.probe('s1')) === 'witnessed'
    && JSON.stringify(menu.calls) === JSON.stringify([[119, 30], [120, 30]]));
  check('a menu repaint feeds a tail the byte gate holds',
    permissionPatternFor('claude').test(menu.keeper.tail('s1') ?? ''));

  const idle = fake({ speakOnResize: 'some scrollback\r\n│ > │\r\n' });
  check('an idle repaint is witnessed and passes the byte gate — mail flows',
    (await idle.probe.probe('s1')) === 'witnessed'
    && !permissionPatternFor('claude').test(idle.keeper.tail('s1') ?? ''));

  const floor = fake({ size: { cols: 20, rows: 30 }, speakOnResize: 'repaint\r\n' });
  await floor.probe.probe('s1');
  check('at the clamp floor the jiggle goes one column UP',
    JSON.stringify(floor.calls) === JSON.stringify([[21, 30], [20, 30]]));

  const slim = fake({ size: { cols: 12, rows: 3 }, speakOnResize: 'repaint\r\n' });
  check('a tile narrower than the floor is jiggled at the PTY size, not its own',
    (await slim.probe.probe('s1')) === 'witnessed'
    && JSON.stringify(slim.calls) === JSON.stringify([[21, 5], [20, 5]]));

  const mute = fake({ speakOnResize: null });
  check('a session silent through the probe window is held',
    (await mute.probe.probe('s1')) === 'silent'
    && mute.calls.length === 2 && mute.waitedMs() >= PROBE_WINDOW_MS);
  check('a silent verdict is cached — no re-jiggle inside the cooldown',
    (await mute.probe.probe('s1')) === 'silent' && mute.calls.length === 2);
  mute.tick(PROBE_SILENT_COOLDOWN_MS + 1);
  check('after the cooldown the probe really tries again',
    (await mute.probe.probe('s1')) === 'silent' && mute.calls.length === 4);
  mute.keeper.feed('s1', 'it finally spoke on its own\r\n');
  check('speech during the cooldown beats the cached silence',
    (await mute.probe.probe('s1')) === 'witnessed');

  const headless = fake({ size: null });
  check('a session with no measured tile is held without a jiggle or a wait',
    (await headless.probe.probe('s1')) === 'silent'
    && headless.calls.length === 0 && headless.waitedMs() === 0);

  for (const repaint of ['│ > │\r\n', 'Do you want to proceed?\r\n> 1. Yes\r\n  2. No\r\n']) {
    const opts = { size: null as { cols: number; rows: number } | null, speakOnResize: repaint };
    const mounted = fake(opts);
    check('an unmeasured terminal stays held until it has evidence',
      (await mounted.probe.probe('s1')) === 'silent' && mounted.calls.length === 0);
    opts.size = { cols: 120, rows: 30 };
    check('mounting a previously hidden tile allows an immediate evidence probe',
      (await mounted.probe.probe('s1')) === 'witnessed' && mounted.calls.length === 2);
    check('the newly mounted tile preserves the actual menu verdict',
      permissionPatternFor('claude').test(mounted.keeper.tail('s1') ?? '') === repaint.includes('proceed?'));
  }

  const shared = fake({ speakOnResize: null });
  const first = shared.probe.probe('s1');
  const second = shared.probe.probe('s1');
  check('concurrent callers share one in-flight probe — one jiggle, one verdict',
    (await first) === 'silent' && (await second) === 'silent' && shared.calls.length === 2);

  const src = readFileSync(join(__dirname, '..', 'src', 'renderer', 'lib', 'swarm', 'controller.ts'), 'utf8');
  const wake = src.slice(src.indexOf('private async wakeAgent'), src.indexOf('private wakePolicy'));
  check('wakeAgent probes an unwitnessed session before judging the gate',
    /\(await this\.witnessProbe\.probe\(a\.sessionId\)\) === 'silent'\) return (false|this\.noteWakeSkip\()/.test(wake)
    && wake.indexOf('witnessProbe.probe(') < wake.indexOf('awaitingPermissionMenu(')
    && /const parked = this\.agent\(workspaceId, a\.id\)\?\.scheduling === 'parked';\s*\n\s*if \(!parked\) \{/.test(wake));
  const typeAt = src.slice(src.indexOf('private async typeAtAgent'), src.indexOf('private queueHeldPaste'));
  check('the operator paste door probes, judges the fed tail, then pastes',
    typeAt.indexOf('witnessProbe.probe(') !== -1
    && typeAt.indexOf('witnessProbe.probe(') < typeAt.indexOf('awaitingPermissionMenu(')
    && typeAt.indexOf('awaitingPermissionMenu(') < typeAt.indexOf('pasteInstruction('));
  const send = src.slice(src.indexOf('async sendOperatorMessage'), src.indexOf('async rebrief'));
  check('operator mail types through the probed door and queues a held line',
    send.includes('this.typeAtAgent(') && send.includes('this.queueHeldPaste('));
  check('the operator line reports where it went, stored apart from addMessage',
    send.includes("state: 'held'") && send.includes("state: 'busy'") && send.includes("state: 'typed'") && send.includes("state: 'inbox'") && send.includes("state: 'started'") && send.includes("state: 'respawned'")
    && send.indexOf('setMessageDelivery(') > send.indexOf('addMessage(') && send.includes('return delivery;'));
  check('a held line that later lands stops saying Held',
    src.slice(src.indexOf('private async flushHeldPastes'), src.indexOf('private async wakeAgent')).includes('setMessageDelivery('));
  check('the guardrail tick retries the held operator lines',
    src.slice(src.indexOf('private async guardrailTick')).includes('await this.flushHeldPastes();'));
}

async function checkClaudeHooks(): Promise<void> {
  const files = new Map<string, string>();
  const g = globalThis as unknown as { window?: unknown };
  g.window = {
    spalestudio: {
      swarmReadFiles: (paths: string[]) => Promise.resolve(paths.map((f) => files.get(f) ?? null)),
      swarmWriteFile: (path: string, content: string) => {
        files.set(path, content);
        return Promise.resolve({ success: true });
      },
    },
  };
  const p = swarmPaths('D:\\proj', swarmScopeId('default'));
  const settingsNow = (): Record<string, never> => JSON.parse(files.get(p.claudeSettings) ?? '{}');

  files.set(p.claudeSettings, `${JSON.stringify({ permissions: { allow: ['Bash(git status)'] } }, null, 2)}\n`);
  await ensureClaudeHooks(p);
  const installed = settingsNow() as unknown as { hooks: Record<string, Array<{ matcher: string; hooks: Array<{ command: string; timeout?: number }> }>> };
  check('the seven hooks include native SessionEnd cleanup and all six existing contracts',
    Object.keys(installed.hooks ?? {}).length === 7
    && !!installed.hooks?.SessionEnd?.[0]?.hooks?.[0]?.command?.includes('session-end')
    && !!installed.hooks?.Stop?.[0]?.hooks?.[0]?.command?.includes('sp-claude-hook.cjs')
    && installed.hooks?.PreToolUse?.[0]?.matcher === 'AskUserQuestion'
    && installed.hooks?.PreToolUse?.[0]?.hooks?.[0]?.timeout === 150
    && !!installed.hooks?.PreToolUse?.[0]?.hooks?.[0]?.command?.includes('pre-tool-use')
    && installed.hooks?.PermissionRequest?.[0]?.matcher === ''
    && installed.hooks?.PermissionRequest?.[0]?.hooks?.[0]?.timeout === 150
    && !!installed.hooks?.PermissionRequest?.[0]?.hooks?.[0]?.command?.includes('permission-request'),
    JSON.stringify(installed.hooks));

  await removeClaudeHooks(p);
  const cleaned = settingsNow();
  check('removing them takes the empty hooks object with it',
    !('hooks' in cleaned), JSON.stringify(cleaned));
  check('and the rest of the file is left exactly as it was',
    JSON.stringify(cleaned) === JSON.stringify({ permissions: { allow: ['Bash(git status)'] } }),
    JSON.stringify(cleaned));

  const mine = { matcher: '', hooks: [{ type: 'command', command: 'node ./tools/mine.js' }] };
  files.set(p.claudeSettings, `${JSON.stringify({ hooks: { PreToolUse: [mine] } }, null, 2)}\n`);
  await ensureClaudeHooks(p);
  await removeClaudeHooks(p);
  const theirs = settingsNow() as unknown as { hooks?: Record<string, unknown[]> };
  check('a project with a hook of its own keeps it, and keeps the object',
    Object.keys(theirs.hooks ?? {}).length === 1
    && JSON.stringify(theirs.hooks?.PreToolUse) === JSON.stringify([mine]),
    JSON.stringify(theirs));
}

{
  const base = { rootPath: 'D:\\p', goal: 'Ship', swarmScopeId: '13158eb7985464', allAgents: [{ label: 'Coordinator 1', role: 'coordinator' as const }, { label: 'Builder 1', role: 'builder' as const }, { label: 'Writer', role: 'custom' as const }], selectedSkills: [] as string[] };
  const lazyCoord = buildSwarmBoardPromptPrefix({ ...base, agentLabel: 'Coordinator 1', role: 'coordinator', lazyWorkers: true });
  const eagerCoord = buildSwarmBoardPromptPrefix({ ...base, agentLabel: 'Coordinator 1', role: 'coordinator' });
  check('a lazy launch tells the coordinator its workers are on standby',
    lazyCoord.includes('Studio starts you first')
    && lazyCoord.includes('Scouts, Builders, Reviewers, Verifiers and custom workers are on standby')
    && lazyCoord.includes('A by-name mail naming concrete areas can also start a Scout')
    && lazyCoord.includes('A task entering review starts the review roles')
    && !lazyCoord.includes('Everyone else follows within moments'));
  check('an eager launch gets the eager timing paragraph', eagerCoord.includes('Everyone else follows within moments') && !eagerCoord.includes('on standby'));
  const writer = buildSwarmBoardPromptPrefix({ ...base, agentLabel: 'Writer', role: 'custom', roleBrief: 'Keeps the docs in step with the code.' });
  check('a custom role with a brief is briefed in the operator\'s words, over the builder\'s mechanics',
    writer.includes('## Writer: your job, as the Operator wrote it') && writer.includes('Keeps the docs in step with the code.') && writer.includes('## How the work runs') && writer.includes('--type worker_done') && !writer.includes('## Your work as the Builder'));
  check('a custom role without a brief is the builder', buildSwarmBoardPromptPrefix({ ...base, agentLabel: 'Writer', role: 'custom' }).includes('## Your work as the Builder'));
  check('a Claude brief says the inbox arrives by itself', buildSwarmBoardPromptPrefix({ ...base, agentLabel: 'Builder 1', role: 'builder', inboxInjected: true }).includes(INBOX_INJECTED_LINE));
  check('other CLIs are not told that', !buildSwarmBoardPromptPrefix({ ...base, agentLabel: 'Builder 1', role: 'builder' }).includes(INBOX_INJECTED_LINE));
  const resumed = { ...base, agentLabel: 'Builder 1', role: 'builder' as const, fromLabel: 'Coordinator 1' };
  const injectedResume = buildSwarmResumeCatchUpNudge({ ...resumed, inboxInjected: true });
  const manualResume = buildSwarmResumeCatchUpNudge(resumed);
  check('a resumed injected inbox is acted on without a second mailbox read',
    injectedResume.includes('"SpaleSwarm Inbox"') && !injectedResume.includes('sp-mail check --consume')
    && injectedResume.includes('sp-swarm task list --owner "Builder 1"') && injectedResume.includes('A message from Coordinator 1'));
  check('a resumed CLI without injection still consumes its mailbox',
    manualResume.includes('sp-mail check --consume') && !manualResume.includes('"SpaleSwarm Inbox"')
    && manualResume.includes('sp-swarm task list --owner "Builder 1"') && manualResume.includes('A message from Coordinator 1'));
  const controller = readFileSync(join(process.cwd(), 'src/renderer/lib/swarm/controller.ts'), 'utf8');
  const resumeCalls = controller.match(/buildSwarmResumeCatchUpNudge\(\{[^\n]+/g) ?? [];
  check('every controller resume catch-up chooses injection from the recipient CLI', resumeCalls.length === 3
    && resumeCalls.every((call) => /agentLabel: (\w+)\.label,.*inboxInjected: hookInjectsInbox\(\1\.agentType\)/.test(call)));
  check('the standby start note names the task', buildSwarmStandbyStartNote({ agentLabel: 'Builder 1', taskId: 'task-1', taskTitle: 'Write tests' }).includes('task-1: "Write tests"'));
  check('the review start note is for a reviewer', buildSwarmStandbyStartNote({ agentLabel: 'Reviewer 1', forReview: true, taskTitle: 'Write tests' }).includes('has moved to review'));
  const plugin = opencodePluginScript();
  check('the OpenCode plugin is inert without SWARM_AGENT_NAME, writes the session id, and carries its marker',
    plugin.includes('SWARM_AGENT_NAME') && plugin.includes('.session.json') && plugin.includes(OPENCODE_PLUGIN_MARKER) && plugin.includes('session.idle'));
}

{
  const root = mkdtempSync(join(tmpdir(), 'spale-brief-'));
  const paths = swarmPaths(root, sid);
  try {
    mkdirSync(paths.bin, { recursive: true });
    writeFileSync(join(paths.bin, 'sp-mail.cjs'), mailScript());
    writeFileSync(join(paths.bin, 'sp-swarm.cjs'), swarmScript());
    const roster = [
      { label: 'Coordinator 1', role: 'coordinator' as const }, { label: 'Builder 1', role: 'builder' as const },
      { label: 'Scout 1', role: 'scout' as const }, { label: 'Reviewer 1', role: 'reviewer' as const },
      { label: 'Reviewer 2', role: 'reviewer' as const }, { label: 'Verifier 1', role: 'verifier' as const },
    ];
    const pairRoster = [{ label: 'Builder 1', role: 'builder' as const }, { label: 'Reviewer 1', role: 'reviewer' as const }];
    const writeRoster = (list: Array<{ label: string; role: SwarmRole }>) =>
      writeFileSync(paths.agentsFile, JSON.stringify(list.map((a) => ({ ...a, status: 'ready' }))));
    writeRoster(roster);
    spawnSync(process.execPath, [join(paths.bin, 'sp-swarm.cjs'), 'goal', 'create', '--id', 'goal-primary', '--title', 'Ship it'], { encoding: 'utf8' });
    const base = { rootPath: root, swarmScopeId: sid };
    const labelFor = (role: SwarmRole) => roster.find((a) => a.role === role)?.label ?? 'Writer';
    const launch = (role: SwarmRole, extra: Record<string, unknown> = {}) =>
      buildSwarmBoardPromptPrefix({ ...base, role, agentLabel: labelFor(role), goal: 'Ship it', allAgents: roster, ...extra });
    const resume = (role: SwarmRole) => buildSwarmResumePrompt({ ...base, role, agentLabel: labelFor(role), fromLabel: '@operator' });
    const task = (role: SwarmRole) => buildSwarmTaskPrompt({ ...base, role, agentLabel: labelFor(role), taskId: 'task-1', taskTitle: 'Fix it' });
    const pairLaunch = (role: SwarmRole, label: string) =>
      buildSwarmBoardPromptPrefix({ ...base, role, agentLabel: label, goal: 'Ship it', shape: 'pair', allAgents: pairRoster });

    const tool = (agent: string, name: 'sp-mail' | 'sp-swarm', args: string[]) => {
      const env: NodeJS.ProcessEnv = { ...process.env, SWARM_AGENT_NAME: agent, SPALE_RESOURCE_NONCE: 'abcdefghijklmnop' };
      delete env.SWARM_AGENT_TOKEN;
      return spawnSync(process.execPath, [join(paths.bin, `${name}.cjs`), ...args], { env, encoding: 'utf8' });
    };
    const commandsIn = (text: string) => [...text.matchAll(/`(sp-(?:mail|swarm) [^`]+)`/g)].map((m) => m[1]);
    const pick = (text: string, shape: RegExp) => commandsIn(text).find((c) => shape.test(c)) ?? '';
    const argvOf = (command: string) => (command.match(/"[^"]*"|\S+/g) ?? []).map((word) => word.replace(/^"|"$/g, ''));
    const runBrief = (agent: string, command: string, slots: Record<string, string> = {}) => {
      const filled = command.replace(/<[^<>]+>/g, (slot) => slots[slot] ?? 'x');
      const [name, ...args] = argvOf(filled);
      return tool(agent, name as 'sp-mail' | 'sp-swarm', args);
    };
    const newTask = (title: string, extra: string[] = []) =>
      /Created task (\S+):/.exec(tool('Coordinator 1', 'sp-swarm', ['task', 'create', '--title', title, '--owner', 'Builder 1', ...extra]).stdout)?.[1] ?? '';
    const planOf = () => JSON.parse(tool('Coordinator 1', 'sp-swarm', ['task', 'list', '--json']).stdout) as SwarmTask[];
    const fieldsOf = (id: string) => planOf().find((t) => t.id === id);
    const listing = (agent = 'Coordinator 1') => tool(agent, 'sp-swarm', ['task', 'list']).stdout;
    const inboxOf = (label: string) => {
      const folder = join(paths.inbox, label);
      return existsSync(folder) ? readdirSync(folder).filter((f) => f.endsWith('.json')) : [];
    };

    const draftsLine = /^Drafts: (.+)$/m.exec(launch('builder'))?.[1] ?? '';
    mkdirSync(draftsLine, { recursive: true });
    const bodyFile = join(draftsLine, 'Builder 1-note.md');
    writeFileSync(bodyFile, '**Probe**\nA second line.\n');

    const nudges = [
      buildSwarmResumeCatchUpNudge({ ...base, agentLabel: 'Builder 1', role: 'builder' }),
      buildSwarmTaskCatchUpNudge({ ...base, agentLabel: 'Builder 1', role: 'builder', taskId: 'task-1' }),
    ];
    const launches = [...SWARM_ROLES.map((role) => launch(role)), launch('custom', { roleBrief: 'Keeps the docs in step.' }), pairLaunch('builder', 'Builder 1'), pairLaunch('reviewer', 'Reviewer 1')];
    const fresh = SWARM_ROLES.flatMap((role) => [resume(role), task(role)]);
    const briefs = [...launches, ...fresh];

    const slots = (id: string) => ({ '<task-id>': id, '<file>': bodyFile, '<checkpoint-file>': bodyFile, '<name>': 'Builder 1', '<owner>': 'Builder 1', '<lead>': 'Coordinator 1', '<status>': 'building', '<dependency-id>': id });
    const named = [...new Set([...briefs, ...nudges, RESOURCE_HANDOFF_PROMPT, buildSwarmStandbyStartNote({ agentLabel: 'Builder 1', taskId: 'task-1' })].flatMap(commandsIn))]
      .filter((command) => command !== 'sp-swarm task review' && !command.startsWith('sp-swarm role '));
    const refused = named.filter((command) => {
      const id = newTask('Probe', ['--status', 'review']);
      tool('Reviewer 1', 'sp-swarm', ['task', 'review', '--id', id, '--reviewer', 'Reviewer 1', '--state', 'active']);
      const status = command.startsWith('sp-swarm goal') ? 'active' : 'building';
      return runBrief('Builder 1', command, { ...slots(id), '<status>': status }).status !== 0;
    });
    check('every command the briefs name is one the real helpers accept', named.length > 20 && refused.length === 0, refused.slice(0, 3).join(' | '));

    const dependency = newTask('Lay the base');
    const waiting = newTask('Build on it', ['--depends', dependency]);
    const builderBrief = launch('builder');
    const coordinatorBrief = launch('coordinator');
    runBrief('Builder 1', pick(builderBrief, /--status blocked --note "waiting on/), { '<task-id>': waiting, '<dependency-id>': dependency });
    check('a worker can park a task on its dependency', fieldsOf(waiting)?.status === 'blocked' && !!fieldsOf(waiting)?.blockedReason?.startsWith('waiting on'));
    tool('Builder 1', 'sp-swarm', ['task', 'update', '--id', dependency, '--status', 'done']);
    const statusOf = new Map(planOf().map((t) => [t.id, t.status]));
    const releasable = planOf().filter((t) => t.status === 'blocked' && t.blockedReason?.startsWith('waiting on') && t.dependsOn.every((d) => statusOf.get(d) === 'done'));
    check('the fields the Coordinator is told to read do pick out the waiting task',
      releasable.some((t) => t.id === waiting) && /`blockedReason` starts `waiting on`/.test(coordinatorBrief) && /`dependsOn` entries are all `done`/.test(coordinatorBrief));
    runBrief('Coordinator 1', pick(coordinatorBrief, /--status assigned --note "released/), { '<task-id>': waiting });
    const released = fieldsOf(waiting);
    check('the release puts the task back with its owner, in a status that wakes an owner',
      released?.status === 'assigned' && !released.blockedReason && released.ownerAgentLabel === 'Builder 1');
    check('an idle owner is nudged by that status',
      assignmentReaction({ owner: { status: 'idle', hasSession: true, busy: false }, alreadyRespawnedForTask: false, canWake: true }) === 'nudge');
    check('but a finished owner already respawned for the task is not, so the Coordinator must mail it too',
      assignmentReaction({ owner: { status: 'done', hasSession: false, busy: false }, alreadyRespawnedForTask: true, canWake: true }) === 'skip'
      && /then a by-name mail to its owner/.test(coordinatorBrief));
    check('and neither is an owner out of automatic wakes',
      assignmentReaction({ owner: { status: 'idle', hasSession: true, busy: false }, alreadyRespawnedForTask: false, canWake: false }) === 'skip');
    check('that mail is one the Coordinator is allowed to send', /three cases only[^.]*a blocked task has just been released/.test(coordinatorBrief));
    const selfRelease = newTask('Self release');
    runBrief('Builder 1', pick(builderBrief, /--status blocked --note "waiting on/), { '<task-id>': selfRelease, '<dependency-id>': dependency });
    check('a worker can also release its own task at any wake', /goes back with `--status building`/.test(builderBrief)
      && tool('Builder 1', 'sp-swarm', ['task', 'update', '--id', selfRelease, '--status', 'building']).status === 0 && fieldsOf(selfRelease)?.status === 'building');
    check('a pair has the same way back and no third agent in it',
      /goes back with `--status building`/.test(pairLaunch('builder', 'Builder 1')) && !/coordinator/i.test(pairLaunch('builder', 'Builder 1')));

    const leadFrom = (self: string) => {
      const listed = JSON.parse(tool(self, 'sp-mail', ['agents']).stdout) as Array<{ label: string; role: string }>;
      return (listed.find((a) => a.role === 'coordinator') ?? listed.find((a) => a.label !== self))?.label ?? '';
    };
    const doneCommand = pick(task('builder'), /--type worker_done/);
    const before = inboxOf('Coordinator 1').length;
    const sent = runBrief('Builder 1', doneCommand, { '<lead>': leadFrom('Builder 1'), '<file>': bodyFile });
    const arrived = inboxOf('Coordinator 1');
    check('following the fresh brief lands worker_done with the Coordinator',
      sent.status === 0 && arrived.length === before + 1
      && arrived.some((f) => JSON.parse(readFileSync(join(paths.inbox, 'Coordinator 1', f), 'utf8')).type === 'worker_done'));
    check('leaving the address out is refused, which is why the brief cannot',
      tool('Builder 1', 'sp-mail', ['send', '--type', 'worker_done', '--body-file', bodyFile]).status !== 0);
    check('a guessed name is accepted and reaches nobody, which is why the brief forbids guessing',
      tool('Builder 1', 'sp-mail', ['send', '--to', 'Coordinator', '--type', 'worker_done', '--body-file', bodyFile]).status === 0
      && !roster.some((a) => a.label === 'Coordinator') && /never guess/.test(task('builder')));
    check('every worker role and the task nudge carry the addressed command',
      (['builder', 'scout', 'reviewer', 'verifier', 'custom'] as const).every((role) => pick(task(role), /--to "<lead>" --type worker_done/) !== '')
      && pick(nudges[1], /--to "<lead>" --type worker_done/) !== '' && /`sp-mail agents`/.test(nudges[1]));
    check('a launch brief addresses the real Coordinator by label', pick(builderBrief, /--type worker_done/).includes('--to "Coordinator 1"'));
    check('a launch brief with no Coordinator still gives an address that exists',
      pick(buildSwarmBoardPromptPrefix({ ...base, role: 'builder', agentLabel: 'Builder 1', goal: 'x', allAgents: [{ label: 'Builder 1', role: 'builder' }] }), /--type worker_done/).includes('--to "@operator"'));
    writeRoster(pairRoster);
    const pairDone = inboxOf('Reviewer 1').length;
    check('in a pair the same lookup reaches the other agent',
      runBrief('Builder 1', doneCommand, { '<lead>': leadFrom('Builder 1'), '<file>': bodyFile }).status === 0 && inboxOf('Reviewer 1').length === pairDone + 1);
    writeRoster(roster);

    const reviewerBrief = launch('reviewer');
    const claimed = newTask('Claim me', ['--status', 'review']);
    const lineFor = (id: string) => listing().split('\n').find((line) => line.includes(id)) ?? '';
    check('the free marker the Reviewer is told to look for is the one the helper prints',
      lineFor(claimed).includes('[awaiting reviewer]') && reviewerBrief.includes('`[awaiting reviewer]`'));
    const claimCommand = pick(reviewerBrief, /--state active/);
    runBrief('Reviewer 1', claimCommand, { '<task-id>': claimed });
    const heldBy = /\[review active @(.+?)\]/.exec(lineFor(claimed));
    check('the taken marker is the one the helper prints', heldBy?.[1] === 'Reviewer 1' && reviewerBrief.includes('`[review active @<name>]`'));
    runBrief('Reviewer 2', claimCommand.replace('Reviewer 1', 'Reviewer 2'), { '<task-id>': claimed });
    check('a second claim overwrites the first, so the listing after claiming is what catches it',
      /\[review active @Reviewer 2\]/.test(lineFor(claimed)) && /List again after claiming, and if another name now shows, drop the task/.test(reviewerBrief));
    check('a Reviewer is told to leave a task held by another name', /under another name is taken, so leave it even if it woke you/.test(reviewerBrief));
    check('with several Reviewers the Coordinator can route one',
      runBrief('Coordinator 1', pick(coordinatorBrief, /--reviewer "<name>"/), { '<task-id>': newTask('Route me'), '<name>': 'Reviewer 1' }).status === 0);

    const verifierBrief = launch('verifier');
    const inReview = newTask('To run', ['--status', 'review']);
    const alreadyDone = newTask('Finished', ['--status', 'done']);
    const seen = runBrief('Verifier 1', pick(verifierBrief, /^sp-swarm task list$/));
    check('the Verifier reads the whole plan, where its work shows', seen.stdout.includes(inReview) && seen.stdout.includes(alreadyDone));
    check('an owner filter would have shown it nothing', JSON.parse(tool('Verifier 1', 'sp-swarm', ['task', 'list', '--owner', 'Verifier 1', '--json']).stdout).length === 0);
    check('no path sends the Verifier to the owner filter',
      [verifierBrief, resume('verifier'), task('verifier'), buildSwarmResumeCatchUpNudge({ ...base, agentLabel: 'Verifier 1', role: 'verifier' })].every((t) => !t.includes('--owner "Verifier 1"')));
    check('review and done are both named as its work', /Every task in `review` or `done`/.test(verifierBrief)
      && buildSwarmStandbyStartNote({ agentLabel: 'Verifier 1', forReview: true }).includes('`done` task'));
    check('later rounds are mailed to the Reviewers and the Verifier by their real labels',
      /mail `Reviewer 1` and `Reviewer 2` and `Verifier 1` by name/.test(coordinatorBrief));
    check('the Verifier cannot overwrite a Reviewer claim', !commandsIn(verifierBrief).some((c) => c.startsWith('sp-swarm task review --')));

    const noReviewer = buildSwarmBoardPromptPrefix({ ...base, role: 'coordinator', agentLabel: 'Coordinator 1', goal: 'x', allAgents: roster.filter((a) => a.role !== 'reviewer') });
    const closing = newTask('Close me', ['--status', 'review']);
    runBrief('Coordinator 1', pick(noReviewer, /--status done --note "<why it passes>"/), { '<task-id>': closing });
    check('the Coordinator can move a task from review to done', fieldsOf(closing)?.status === 'done' && !!fieldsOf(closing)?.completedAt);

    check('the drafts folder sits beside the board, under the ignored .spale folder',
      draftsLine === joinPath(paths.swarm, 'drafts') && draftsLine.startsWith(paths.spale));
    check('the rule that forbids .spale and the transport rule agree on that folder',
      launches.every((t) => /Under `\.spalecontest\/` you edit only your section of the board, through normal file edits, and your own files in the drafts folder/.test(t))
      && MAIL_BODY_TRANSPORT_LINE.includes('`drafts` folder beside `SWARM_BOARD.md`') && RESOURCE_HANDOFF_PROMPT.includes('`drafts` folder beside `SWARM_BOARD.md`'));
    const body = '**Probe**\nA second line.\n';
    const carried = tool('Builder 1', 'sp-mail', ['send', '--to', 'Scout 1', '--body-file', bodyFile]);
    const lastMail = inboxOf('Scout 1').sort().pop() ?? '';
    check('a body kept there travels whole', carried.status === 0 && JSON.parse(readFileSync(join(paths.inbox, 'Scout 1', lastMail), 'utf8')).body === body);
    check('a checkpoint kept there is accepted by yield', tool('Builder 1', 'sp-mail', ['yield', '--body-file', bodyFile]).status === 0);

    const workOf = (text: string) => text.slice(text.indexOf('## Your work as the'), text.indexOf('## When something gets in the way'));
    for (const role of SWARM_ROLES) {
      const work = workOf(launch(role));
      const wanted = commandsIn(work).map((c) => c.replace('"Coordinator 1"', '"<lead>"'));
      const steps = [...(work.match(/\*\*[A-Z][^*]*\.\*\*/g) ?? []), ...(work.match(/^### .+$/gm) ?? [])].filter((step) => !step.includes('Start order'));
      check(`a ${role} brought back by mail or by a task holds every step and command of its workflow`,
        steps.length >= 4 && [resume(role), task(role)].every((t) => steps.every((step) => workOf(t).includes(step)) && wanted.every((c) => commandsIn(t).includes(c))));
    }
    check('a Reviewer brought back by mail can claim, approve and return', [/--state active/, /--state approved/, /--state returned/].every((s) => pick(resume('reviewer'), s) !== ''));
    check('a pair member brought back can follow the pair workflow', [resume('builder'), task('builder')].every((t) => /## If you are in a pair/.test(t) && /--status review --note/.test(t))
      && /--status building --note "changes requested/.test(resume('reviewer')));
    check('no brief promises a new process more than it gets', briefs.every((t) => !/gets a full brief/.test(t)) && /A new process gets a shorter brief that carries your workflow/.test(launch('builder')));

    const appearInOrder = (text: string, marks: string[]) => marks.every((m) => text.includes(m)) && marks.every((m, i) => i === 0 || text.indexOf(marks[i - 1]) < text.indexOf(m));
    const phases = ['**Mission:**', '## Each time you wake', '## Your work as the', '## When something gets in the way', '## Ending a turn', '## Reaching the others', '## Plan commands'];
    check('every launch brief runs arrive, wake, work, obstacle, end, then reference', SWARM_ROLES.every((role) => appearInOrder(launch(role), phases)));
    check('a pair brief runs in the same order', [pairLaunch('builder', 'Builder 1'), pairLaunch('reviewer', 'Reviewer 1')].every((t) => appearInOrder(t, phases)));
    check('a fresh brief runs now, work, obstacle', fresh.every((t) => appearInOrder(t, ['## Right now', '## Your work as the', '## When something gets in the way'])));
    check('Operator mail is handled before the plan and the work',
      appearInOrder(launch('builder'), ['**Mail.**', OPERATOR_REPLY_RULE, '**The plan.**', '## Your work as the']));
    const occurrences = (text: string) => text.split(OPERATOR_PERMISSION_GUIDANCE).length - 1;
    check('the permission paragraph prints exactly once in every brief and nudge', [...briefs, ...nudges].every((t) => occurrences(t) === 1));
    check('and inside the mail section of every brief', briefs.every((t) => t.includes(SWARM_REPLY_STYLE)));

    const boards = [generateSwarmBoard({ projectName: 'p', goal: 'g', agents: roster }), generateSwarmBoard({ projectName: 'p', goal: 'g', agents: pairRoster, shape: 'pair' })];
    check('a new board carries no em dash', boards.every((b) => !b.includes('—')));
    check('the column the skills send agents to exists on the board', boards.every((b) => b.includes('Owned Files')) && SWARM_SKILL_BY_ID['incremental-commits'].body.includes('Owned Files column'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

void checkClaudeHooks().then(() => checkWitnessProbe()).then(async () => { for (const p of asyncProofs) await p(); }).then(() => {
  console.log(failed === 0 ? '\nAll swarm checks passed.' : `\n${failed} swarm check(s) FAILED.`);
  process.exit(failed === 0 ? 0 : 1);
});
