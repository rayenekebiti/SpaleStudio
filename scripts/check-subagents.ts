#!/usr/bin/env tsx

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { useSubagentStore, SUBAGENT_EXIT_MS } from '../src/renderer/stores/subagent-store';

let failed = 0;
function check(name: string, ok: boolean, detail?: string): void {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail && !ok ? ` — ${detail}` : ''}`);
  if (!ok) failed += 1;
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const store = () => useSubagentStore.getState();
const subsOf = (parent: string) => store().byParent[parent] ?? [];

const ROOT = join(__dirname, '..');

const P = 'agent-1';
store().start(P, 'sub-a', 'Explore');
check('start puts one sub-agent under its parent', subsOf(P).length === 1 && subsOf(P)[0].label === 'Explore');
check('the board id namespaces the CLI id by parent', subsOf(P)[0].id === 'agent-1:sub-a', subsOf(P)[0]?.id);
check('a fresh sub-agent has not ended', subsOf(P)[0].endedAt === undefined && subsOf(P)[0].startedAt > 0);
check('the parent is remembered on the sub-agent', subsOf(P)[0].parentAgentId === P);

store().start(P, 'sub-a', 'Explore');
check('the same start twice is still one tile', subsOf(P).length === 1);

store().start(P, 'sub-b', '');
check('a second sub-agent fans out beside the first', subsOf(P).length === 2);
check('a sub-agent the CLI did not name still says what it is', subsOf(P)[1].label === 'subagent', subsOf(P)[1]?.label);

store().start('agent-2', 'sub-a', 'Plan');
check('the same CLI id under two parents is two tiles', subsOf('agent-2').length === 1 && subsOf('agent-2')[0].id === 'agent-2:sub-a');

void (async () => {
  store().stop(P, 'sub-a');
  const marked = subsOf(P).find((s) => s.id === 'agent-1:sub-a');
  check('stop marks the sub-agent rather than dropping it', !!marked && marked.endedAt !== undefined);
  check('the other sub-agent is untouched', subsOf(P).some((s) => s.id === 'agent-1:sub-b' && s.endedAt === undefined));

  await wait(Math.round(SUBAGENT_EXIT_MS * 0.4));
  check('it is still on the board while the exit animation runs', subsOf(P).some((s) => s.id === 'agent-1:sub-a'));

  await wait(SUBAGENT_EXIT_MS);
  check('it is gone once the animation has had its time', !subsOf(P).some((s) => s.id === 'agent-1:sub-a'));
  check('its sibling survives its removal', subsOf(P).length === 1 && subsOf(P)[0].id === 'agent-1:sub-b');

  const before = JSON.stringify(store().byParent);
  store().stop(P, 'never-started');
  store().stop('no-such-agent', 'sub-a');
  store().stop(P, 'sub-a');
  check('a stop for something that never started changes nothing', JSON.stringify(store().byParent) === before);

  store().stop(P, 'sub-b');
  store().clearForWorkspace([P, 'agent-2']);
  check('clearForWorkspace empties both parents at once', Object.keys(store().byParent).length === 0, JSON.stringify(store().byParent));
  await wait(SUBAGENT_EXIT_MS * 2);
  check('a removal pending at close cannot fire into the board later', Object.keys(store().byParent).length === 0, JSON.stringify(store().byParent));

  store().start(P, 'sub-c', 'Explore');
  store().stop(P, 'sub-c');
  await wait(SUBAGENT_EXIT_MS * 2);
  check('an emptied parent leaves no entry behind', store().byParent[P] === undefined);

  const storeSrc = readFileSync(join(ROOT, 'src', 'renderer', 'stores', 'subagent-store.ts'), 'utf8');
  check('the store never reaches into the persisted swarm snapshot', !storeSrc.includes('swarm-store') && !storeSrc.includes('persist'));

  const controllerSrc = readFileSync(join(ROOT, 'src', 'renderer', 'lib', 'swarm', 'controller.ts'), 'utf8');
  check('the controller listens for the hook names Claude Code sends', controllerSrc.includes("'SubagentStart'") && controllerSrc.includes("'SubagentStop'"));
  check('the controller reads the payload fields Claude Code sends', controllerSrc.includes('event.agent_id') && controllerSrc.includes('event.agent_type'));
  check('a CLI whose session ends takes its sub-agents with it', controllerSrc.includes("name === 'SessionEnd'"));

  const boardSrc = readFileSync(join(ROOT, 'src', 'renderer', 'components', 'swarm', 'SwarmBoard.tsx'), 'utf8');
  check('the satellites are drawn from the transient store', boardSrc.includes('useSubagentStore'));
  check('the satellites take no pointer, so they cannot be selected or stopped', ['swarm-styles.css', 'swarm-launch.css'].map(f => readFileSync(join(ROOT, 'src', 'renderer', 'components', 'swarm', f), 'utf8')).join('').includes('.ssb-sub-slot { position: absolute; z-index: 12; pointer-events: none;'));

  check('the send path resolves the target rather than string-matching it', controllerSrc.includes('resolveOperatorAddress('));
  check('a message for a sub-agent is relayed through its parent, said in words', controllerSrc.includes('subagentRelayBody('));
  const barSrc = readFileSync(join(ROOT, 'src', 'renderer', 'components', 'swarm', 'SwarmCommandBar.tsx'), 'utf8');
  check('the command bar offers the sub-agents under their parent', barSrc.includes('subagentMentionOptions('));
  check('the bar says who will really carry a message to a sub-agent', barSrc.includes('has no inbox of its own'));

  console.log(failed === 0 ? '\nAll sub-agent checks passed.' : `\n${failed} sub-agent check(s) FAILED.`);
  process.exit(failed === 0 ? 0 : 1);
})();
