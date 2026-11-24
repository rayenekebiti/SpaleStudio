import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

type M = typeof import('../src/renderer/components/dashboard/dashboard-model');

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = 1_700_000_000_000;

async function main() {
  const m: M = await import('../src/renderer/components/dashboard/dashboard-model');
  const {
    AGENT_STATE_WORD, BOARD_ROWS, BOARD_STATUS_WORD, DASHBOARD_WINDOW_MS, MEMORY_ROWS,
    SPACE_ACTIVE_MS, agentsWord, agoWords, boardRows, dashboardModel, openDashboardModel, dashboardPanels, dashboardGroupState,
    durationWords, isStatusChatter, lastInformativeLine, openTasksWord, recentMemories,
    savedTilesLine, spaceLine, swarmAgentState, terminalAgentState, usageStrip,
  } = m;

  let failures = 0;
  function check(name: string, ok: boolean, detail?: unknown): void {
    if (ok) { console.log(`PASS  ${name}`); return; }
    failures++;
    console.log(`FAIL  ${name}${detail === undefined ? '' : `\n      got: ${JSON.stringify(detail)}`}`);
  }


  type Agent = Parameters<typeof swarmAgentState>[0] & Record<string, unknown>;
  const agent = (over: Partial<Agent> & { id: string }): any => ({
    label: over.id,
    role: 'builder',
    agentType: 'claude',
    status: 'running',
    ...over,
  });
  const swarm = (over: { workspaceId: string } & Record<string, unknown>): any => ({
    name: 'Mission',
    agents: [],
    tasks: [],
    messages: [],
    ...over,
  });
  const ws = (id: string, over: Record<string, unknown> = {}): any => ({
    id, name: id, lastActiveMs: NOW, agentTiles: null, ...over,
  });
  const input = (over: Record<string, unknown> = {}): any => ({
    now: NOW,
    currentWorkspaceId: 'w1',
    workspaces: [],
    sessions: [],
    sessionStatus: {},
    swarms: [],
    ...over,
  });

  {
    const row = (id:string, kind:'space'|'swarm', extra:Record<string,unknown>={}):any => ({
      key:kind+':'+id, kind, name:kind==='space'?'Space '+id:'SpaleSwarm',
      contents:[kind==='space'?'terminals':'swarm'], renamed:false,
      ...(kind==='space'?{workspaceId:id}:{swarmWorkspaceId:id}), ...extra,
    });
    const running = (id:string):any => ({id, type:'agent', agentType:'claude', title:id, workspaceId:id});
    const data = input({
      workspaces:[ws('w1',{agentTiles:3}),ws('w2',{agentTiles:2}),ws('closed',{agentTiles:4})],
      sessions:[running('w1'),running('w2'),running('closed'),{...running('s1'),workspaceId:'w1',background:true}],
      liveSessionIds:new Set(['w1','w2','closed','s1']),
      openedSwarmWorkspaceId:'w1',
      swarms:[swarm({workspaceId:'w1',name:'Mission one',agents:[
        agent({id:'done',status:'done',role:'builder'}),
        agent({id:'scout',sessionId:'s1',role:'scout'}),
        agent({id:'coordinator',sessionId:'s1',role:'coordinator'}),
        agent({id:'failed',status:'error',role:'reviewer'}),
      ]}),swarm({workspaceId:'closed',agents:[agent({id:'orphan',sessionId:'closed'})]})],
    });
    const snapshot = JSON.stringify(data);
    const empty = dashboardPanels(openDashboardModel(data,[]));
    check('zero sidebar workspaces suppress live orphaned swarms AND spaces',
      empty.swarm.agents===0 && empty.space.agents===0 && empty.space.saved.length===0,empty);
    check('the ownership filter never mutates session or swarm records',JSON.stringify(data)===snapshot);
    const onlySpace=dashboardPanels(openDashboardModel(data,[row('w1','space')]));
    check('a Space owner cannot inherit a saved swarm with the same workspace id',
      onlySpace.swarm.agents===0 && onlySpace.space.agents===1,onlySpace);
    const onlySwarm=dashboardPanels(openDashboardModel(data,[row('w1','swarm')]));
    check('a Swarm owner cannot inherit plain terminals with the same workspace id',
      onlySwarm.swarm.agents===4 && onlySwarm.space.agents===0,onlySwarm);
    check('attention and running agents precede finished agents, with stable role order',
      onlySwarm.swarm.groups[0].boxes.map(b=>b.id).join(',')==='failed,coordinator,scout,done');
    check('the mission title is not repeated below a generic SpaleSwarm label',
      onlySwarm.swarm.groups[0].name==='Mission one' && !onlySwarm.swarm.groups[0].workspace);
    const parked=dashboardPanels(openDashboardModel({...data,sessions:data.sessions.map((s:any)=>
      s.id==='w2'?{...s,background:true,workspaceParked:true}:s)},[row('w2','space'),row('w1','space')]));
    check('parked but open workspaces stay visible in sidebar order',
      parked.space.groups.map(g=>g.key).join(',')==='w2,w1',parked);
    const renamed=dashboardPanels(openDashboardModel(data,[row('w1','space',{name:'Frontend',renamed:true}),row('w1','swarm',{name:'Review team',renamed:true})]));
    check('Space and Swarm retain independent names when they share an id',
      renamed.space.groups[0].name==='Frontend' && renamed.swarm.groups[0].workspace==='Review team',renamed);
    const chooser=row('unused','swarm',{swarmWorkspaceId:undefined});
    const legacy=dashboardPanels(openDashboardModel(data,[chooser]));
    check('a legacy row owns only the explicitly opened swarm',
      legacy.swarm.agents===4 && legacy.swarm.groups.length===1,legacy);
    const wizard=dashboardPanels(openDashboardModel({...data,openedSwarmWorkspaceId:null},[chooser]));
    check('an unopened Swarm chooser never shows historical agents',wizard.swarm.agents===0,wizard);
    const claimed=dashboardPanels(openDashboardModel({...data,openedSwarmWorkspaceId:'closed'},[chooser,row('closed','swarm')]));
    check('a legacy chooser never falls back to a second historical roster',
      claimed.swarm.groups.length===1 && claimed.swarm.groups[0].key==='closed',claimed);
    const draft=dashboardPanels(openDashboardModel(data,[row('w1','space',{spaceDraftId:'draft'})]));
    check('a new Space draft cannot inherit old live terminals',draft.space.agents===0,draft);
    const saved=dashboardPanels(openDashboardModel({...data,sessions:[],swarms:[]},[row('w1','space')]));
    check('saved tile counts alone do not invent Dashboard agents',saved.space.agents===0 && saved.space.saved.length===0,saved);
    check('removing the last owner empties the model without waiting for native cleanup',
      openDashboardModel(data,[]).empty);
  }

  {
    check('a span under a minute is never "0m"',
      durationWords(20_000) === 'less than a minute', durationWords(20_000));
    check('minutes read as minutes', durationWords(12 * 60_000) === '12m', durationWords(12 * 60_000));
    check('an hour and change carries both halves',
      durationWords(HOUR + 12 * 60_000) === '1h 12m', durationWords(HOUR + 12 * 60_000));
    check('a round hour drops the empty minutes', durationWords(2 * HOUR) === '2h', durationWords(2 * HOUR));
    check('days read as days', durationWords(2 * DAY + 4 * HOUR) === '2d 4h', durationWords(2 * DAY + 4 * HOUR));
    check('a negative span is nothing, not a number', durationWords(-5) === '', durationWords(-5));
  }

  {
    check('under two seconds is "just now"', agoWords(500) === 'just now', agoWords(500));
    check('seconds are counted, because the page ticks every second',
      agoWords(12_000) === '12s ago', agoWords(12_000));
    check('minutes hand over to the duration words',
      agoWords(90_000) === '1m ago', agoWords(90_000));
    check('a negative age is nothing, not a claim', agoWords(-5) === '', agoWords(-5));
  }

  {
    const words = Object.values(AGENT_STATE_WORD);
    check('every state is a word a person would say',
      words.every((w) => /^[A-Z][a-z]+$/.test(w)), words);
    check('and there is no shouting in any of them',
      words.every((w) => w !== w.toUpperCase()), words);
  }

  {
    const live = new Set(['s-open']);
    check('an agent whose session is open and running reads Running',
      swarmAgentState({ status: 'running', sessionId: 's-open' }, live) === 'running');
    check('the SAME record, once its session is gone, reads Stopped',
      swarmAgentState({ status: 'running', sessionId: 's-dead' }, live) === 'stopped',
      swarmAgentState({ status: 'running', sessionId: 's-dead' }, live));
    check('an idle agent with a live session is Waiting, not Stopped',
      swarmAgentState({ status: 'idle', sessionId: 's-open' }, live) === 'waiting');
    check('one coming up is Starting before the terminal list knows it',
      swarmAgentState({ status: 'spawning', sessionId: 's-new' }, live) === 'starting');
    check('error outranks everything',
      swarmAgentState({ status: 'error', sessionId: 's-open' }, live) === 'failed');
    check('and so does done',
      swarmAgentState({ status: 'done', sessionId: 's-open' }, live) === 'done');
    check('passing no set trusts the record, which is what the mapping test wants',
      swarmAgentState({ status: 'running', sessionId: 's-dead' }, null) === 'running');
  }

  {
    const suspended = agent({ id: 'held', status: 'done', sessionSuspended: { status: 'running', at: NOW } });
    const state = input({ openedSwarmWorkspaceId: 'w1', liveSessionIds: new Set(),
      swarms: [swarm({ workspaceId: 'w1', agents: [suspended] })] });
    const closed = dashboardPanels(openDashboardModel(state, []));
    check('closed owners hide suspended agents even when selection is stale', closed.swarm.groups.length === 0);
    const owner: any = { key: 'swarm:w1', contents: ['swarm'], name: 'Swarm', swarmWorkspaceId: 'w1' };
    const paused = dashboardPanels(openDashboardModel({ ...state, openedSwarmWorkspaceId: null }, [owner]));
    check('an open owner keeps paused agents visible while a different tab is selected', paused.swarm.groups[0]?.boxes[0]?.state === 'paused');
    const stale = dashboardPanels(dashboardModel(input({liveSessionIds: new Set(), swarms: [swarm({workspaceId: 'w1', agents: [agent({id: 'stale', status: 'spawning'})]})]})));
    check('saved startup alone cannot keep a closed swarm visible', stale.swarm.groups.length === 0);
  }

  {
    const live = new Set(['s-open']);
    const suspended = { status: 'running' as const, at: NOW - 1000 };
    check('an explicitly suspended closed session is Paused despite persisted running',
      swarmAgentState({ status: 'running', sessionSuspended: suspended }, live) === 'paused');
    check('a suspended session settled to done by close is still Paused',
      swarmAgentState({ status: 'done', sessionSuspended: suspended }, live) === 'paused');
    check('an actual failure outranks a saved suspension marker',
      swarmAgentState({ status: 'error', sessionSuspended: suspended }, live) === 'failed');
    check('an in-flight spawn is Starting despite its temporary history suspension marker',
      swarmAgentState({ status: 'spawning', sessionSuspended: suspended }, live) === 'starting');
    check('a spawning session already admitted natively is still Starting with a suspension marker',
      swarmAgentState({ status: 'spawning', sessionId: 's-open', sessionSuspended: suspended }, live) === 'starting');
    check('queued admission is Queued despite the temporary history suspension marker',
      swarmAgentState({ status: 'spawning', scheduling: 'queued', sessionSuspended: suspended }, live) === 'queued');
    check('a resumed live running session outranks a stale suspension marker',
      swarmAgentState({ status: 'running', sessionId: 's-open', sessionSuspended: suspended }, live) === 'running');
    check('a parked worker with a resident terminal is Paused, not merely idle',
      swarmAgentState({ status: 'idle', sessionId: 's-open', scheduling: 'parked' }, live) === 'paused');
    check('a parked worker without a resident terminal still represents paused work',
      swarmAgentState({ status: 'idle', scheduling: 'parked' }, live) === 'paused');
    check('a live provider limit stops an old running word claiming work',
      swarmAgentState({ status: 'running', sessionId: 's-open', providerState: 'rate-limited' }, live) === 'waiting');
    check('a live provider question waits for the operator',
      swarmAgentState({ status: 'running', sessionId: 's-open', providerState: 'awaiting-input' }, live) === 'waiting');
    check('a stale provider question does not claim a terminal is still waiting',
      swarmAgentState({ status: 'running', sessionId: 's-dead', providerState: 'awaiting-input' }, live) === 'stopped');
    check('a finished agent is not resurrected by old provider information',
      swarmAgentState({ status: 'done', sessionId: 's-open', providerState: 'rate-limited' }, live) === 'done');
  }

  {
    type GroupCase = {
      name: string;
      states: Parameters<typeof dashboardGroupState>[0];
      mission?: Parameters<typeof dashboardGroupState>[1];
      expected: ReturnType<typeof dashboardGroupState>;
    };
    const cases: GroupCase[] = [
      { name: 'empty group has no inferred activity', states: [], expected: 'stopped' },
      { name: 'actual work remains visible beside stopped and completed agents', states: ['running', 'done', 'stopped'], expected: 'running' },
      { name: 'one failed agent cannot hide another agent doing work', states: ['failed', 'running'], expected: 'running' },
      { name: 'one paused agent cannot label the whole working group paused', states: ['paused', 'running'], expected: 'running' },
      { name: 'a restored mission error cannot override current work', states: ['running'], mission: 'error', expected: 'running' },
      { name: 'starting is distinct from confirmed running', states: ['starting', 'waiting'], expected: 'starting' },
      { name: 'startup remains visible beside old failures', states: ['failed', 'starting'], expected: 'starting' },
      { name: 'an idle group with a failed agent needs attention', states: ['failed', 'waiting'], expected: 'failed' },
      { name: 'a mission error is visible even when every process has stopped', states: ['stopped'], mission: 'error', expected: 'failed' },
      { name: 'paused work is distinct from waiting for user input', states: ['paused', 'waiting'], expected: 'paused' },
      { name: 'paused work remains distinct when other agents are done', states: ['done', 'paused'], expected: 'paused' },
      { name: 'resource admission is waiting rather than running', states: ['queued', 'done'], expected: 'waiting' },
      { name: 'a live idle CLI is waiting rather than completed', states: ['waiting', 'done'], expected: 'waiting' },
      { name: 'manual stop does not pretend the mission was completed', states: ['done', 'done'], mission: 'idle', expected: 'stopped' },
      { name: 'legacy agent done records do not invent mission completion', states: ['done'], expected: 'stopped' },
      { name: 'explicit mission completion is preserved for quiet agents', states: ['done', 'stopped'], mission: 'completed', expected: 'completed' },
      { name: 'new current work outranks a stale completed mission word', states: ['running'], mission: 'completed', expected: 'running' },
      { name: 'a saved active mission with only dead sessions is stopped', states: ['stopped'], mission: 'active', expected: 'stopped' },
    ];
    for (const c of cases) {
      const actual = dashboardGroupState(c.states, c.mission);
      check(c.name, actual === c.expected, { actual, expected: c.expected });
    }
  }

  {
    const owner: any = { key: 'swarm:w1', kind: 'swarm', contents: ['swarm'], name: 'SpaleSwarm', renamed: false, swarmWorkspaceId: 'w1' };
    const projected = (status: string, agents: any[], live: string[] = []) => dashboardPanels(openDashboardModel(input({
      openedSwarmWorkspaceId: 'w1', liveSessionIds: new Set(live),
      swarms: [swarm({ workspaceId: 'w1', status, agents })],
    }), [owner])).swarm.groups[0];
    const paused = projected('idle', [agent({ id: 'a', status: 'done', sessionSuspended: { status: 'running', at: NOW } })]);
    check('the owned Swarm panel receives Paused from its suspended roster',
      paused?.state === 'paused' && paused.boxes[0].state === 'paused', paused);
    const completed = projected('completed', [agent({ id: 'a', status: 'done' })]);
    check('mission completion survives the Dashboard section and panel projection',
      completed?.state === 'completed', completed);
    const manuallyStopped = projected('idle', [agent({ id: 'a', status: 'done' })]);
    check('the identical done roster with no completed mission remains stopped',
      manuallyStopped?.state === 'stopped', manuallyStopped);
    const stale = projected('active', [agent({ id: 'a', sessionId: 's-dead' })]);
    check('an open saved swarm with stale sessions cannot paint a Running group dot',
      stale?.state === 'stopped' && stale.boxes[0].state === 'stopped', stale);
    const held = projected('active', [agent({ id: 'a', sessionId: 's-open', providerState: 'awaiting-input' })], ['s-open']);
    check('a provider question reaches the group as Waiting through the real projection',
      held?.state === 'waiting' && held.boxes[0].state === 'waiting', held);
    const work = projected('active', [
      agent({ id: 'held', status: 'idle', scheduling: 'parked', sessionId: 'held-session' }),
      agent({ id: 'working', sessionId: 's-open' }),
    ], ['held-session', 's-open']);
    check('a mixed paused and working roster paints a Running group dot',
      work?.state === 'running', work);
    const spaces = dashboardPanels(openDashboardModel(input({
      sessions: [
        { id: 'working', type: 'agent', workspaceId: 'w1', cliId: 'claude' },
        { id: 'waiting', type: 'agent', workspaceId: 'w1', cliId: 'codex' },
      ], sessionStatus: { working: 'thinking' },
    }), [{ key: 'space:w1', kind: 'space', contents: ['terminals'], workspaceId: 'w1', name: 'Workspace', renamed: false }]));
    check('Space uses the same group status and cannot hide active work behind idle peers',
      spaces.space.groups[0]?.state === 'running', spaces);
  }

  {
    check('bytes arriving inside the window read Running',
      terminalAgentState(undefined, { lastOutputAt: NOW - 3_000, now: NOW }) === 'running',
      terminalAgentState(undefined, { lastOutputAt: NOW - 3_000, now: NOW }));
    check('silence past the window decays it to Waiting',
      terminalAgentState(undefined, { lastOutputAt: NOW - SPACE_ACTIVE_MS - 1, now: NOW }) === 'waiting',
      terminalAgentState(undefined, { lastOutputAt: NOW - SPACE_ACTIVE_MS - 1, now: NOW }));
    check('no output ever heard means Waiting, not a guess',
      terminalAgentState(undefined, { now: NOW }) === 'waiting');
    check('a byte that lands between two clock ticks is already Running',
      terminalAgentState(undefined, { lastOutputAt: NOW + 500, now: NOW }) === 'running',
      terminalAgentState(undefined, { lastOutputAt: NOW + 500, now: NOW }));
    check('a seeded line with no timestamp never claims Running',
      terminalAgentState(undefined, { lastOutputAt: undefined, now: NOW }) === 'waiting');
    check('an unanswered question outranks fresh output — the agent is blocked',
      terminalAgentState(undefined, { lastOutputAt: NOW - 1_000, asking: true, now: NOW }) === 'waiting',
      terminalAgentState(undefined, { lastOutputAt: NOW - 1_000, asking: true, now: NOW }));
    check('but a told error outranks even the question',
      terminalAgentState('error', { asking: true, now: NOW }) === 'failed');
    check('the chat panel word still wins while it is speaking',
      terminalAgentState('streaming', { now: NOW }) === 'running');
    check('and Stopped from the store still reads Stopped',
      terminalAgentState('stopped', { now: NOW }) === 'stopped');
  }

  {
    check('the ask outranks the last printed line',
      spaceLine('Needs permission to run npm test', 'ran 3 tests').line === 'Needs permission to run npm test',
      spaceLine('Needs permission to run npm test', 'ran 3 tests'));
    check('and says where it came from, so the page can ink it as a signal',
      spaceLine('Needs permission to run npm test', 'ran 3 tests').kind === 'ask');
    check('with no question, the output line stands',
      spaceLine(undefined, 'ran 3 tests').line === 'ran 3 tests'
      && spaceLine(undefined, 'ran 3 tests').kind === 'output');
    check('a blank ask is no ask',
      spaceLine('   ', 'ran 3 tests').kind === 'output');
    check('nothing known draws nothing — no placeholder sentence',
      spaceLine(undefined, undefined).line === undefined
      && spaceLine(undefined, undefined).kind === 'none');
    const long = 'x'.repeat(400);
    check('a runaway line is cut to one readable one',
      (spaceLine(undefined, long).line ?? '').length <= 121, spaceLine(undefined, long).line?.length);
  }

  {
    check('Claude’s footer is furniture, spaces or none',
      isStatusChatter('Esctocancel·Tabtoamend') && isStatusChatter('Esc to cancel · Tab to amend'), null);
    check('and so is the manual-mode strip',
      isStatusChatter('⏸ manual mode on · ? for shortcuts · ← 2 agents'), null);
    check('a box border is a border', isStatusChatter('╭─────╮'), null);
    check('a truncated border is still a border',
      isStatusChatter('─'.repeat(87) + '...'), null);
    check('a spinner verb is the CLI breathing, not activity',
      isStatusChatter('✢…*gUnfurling…✶') && isStatusChatter('✻ Percolating…'), null);
    check('a whole burst of frames welded onto one line is still breathing',
      isStatusChatter('1Harmonizing…67Harmonizing…75✻Brewed for 2s · done 6:28 AM'), null);
    check('and the scraps left of an interleaved frame are not a sentence',
      isStatusChatter('g✻n✶i…') && isStatusChatter('fn✻ii') && isStatusChatter('ty*✢if·Gi'), null);
    check('the completion stamp is furniture, however corrupted its spelling',
      isStatusChatter('76✶80✻Cogitated fo 2s · done 6:30 AM'), null);
    check('but what the agent actually said survives every one of these rules',
      !isStatusChatter('⏺ LIVE BOX OK') && !isStatusChatter('❯ Say only: LIVE BOX OK'), null);
    check('a real line is not furniture',
      !isStatusChatter('Editing dashboard-model.ts') && !isStatusChatter('All checks passed.'), null);
    const tail = 'Wrote 3 files and ran the checks.\n╭────╮\n│ > │\n╰────╯\nEsc to cancel · Tab to amend';
    check('the walk skips the footer and the box and finds the real line',
      lastInformativeLine(tail) === 'Wrote 3 files and ran the checks.', lastInformativeLine(tail));
    check('and skips a full-width rule however long it is',
      lastInformativeLine('the real answer\n' + '─'.repeat(120)) === 'the real answer',
      lastInformativeLine('the real answer\n' + '─'.repeat(120)));
    check('a tail that is ALL furniture yields nothing, not the least-bad scrap',
      lastInformativeLine('╭─╮\nEsc to cancel') === undefined,
      lastInformativeLine('╭─╮\nEsc to cancel'));
  }

  {
    const out = dashboardModel(input({
      currentWorkspaceId: 'w1',
      workspaces: [ws('w1'), ws('w2'), ws('w3', { agentTiles: 0 })],
    }));
    check('a workspace with no agents, no swarm and no saved tiles is absent',
      out.sections.length === 0, out.sections.map((s) => s.key));
    check('and the page says so rather than drawing an empty column', out.empty === true);
    check('a saved count of zero is not a section either',
      !out.sections.some((s) => s.key === 'w3'), out.sections.map((s) => s.key));
  }

  {
    const out = dashboardModel(input({
      currentWorkspaceId: 'w1',
      workspaces: [ws('w1'), ws('w2', { agentTiles: 3 }), ws('w3', { agentTiles: 1 })],
    }));
    check('saved tiles make sections',
      out.sections.map((s) => s.key).sort().join(',') === 'w2,w3', out.sections.map((s) => s.key));
    check('and with nothing live the page still says nothing is running',
      out.empty === true, { empty: out.empty, sections: out.sections.length });
    check('the sections carry no agents and no swarm to contradict it',
      out.sections.every((s) => s.space.length === 0 && !s.swarm), null);

    const oneAgent = dashboardModel(input({
      currentWorkspaceId: 'w1',
      workspaces: [ws('w1'), ws('w2', { agentTiles: 3 })],
      sessions: [{ id: 't1', type: 'agent', cliId: 'claude' }],
      liveSessionIds: new Set(['t1']),
    }));
    check('one live agent terminal is enough to stop saying it',
      oneAgent.empty === false, oneAgent.empty);

    const oneSwarm = dashboardModel(input({
      currentWorkspaceId: 'w1',
      workspaces: [ws('w1'), ws('w2', { agentTiles: 3 })],
      liveSessionIds: new Set(['s1']),
      swarms: [swarm({ workspaceId: 'w2', agents: [agent({ id: 'a1', status: 'running', sessionId: 's1' })] })],
    }));
    check('and so is one swarm agent that still has a terminal',
      oneSwarm.empty === false, oneSwarm.empty);
  }

  {
    const stale = dashboardModel(input({
      currentWorkspaceId: 'w1',
      workspaces: [
        ws('w1'),
        ws('w2', { agentTiles: 3, lastActiveMs: NOW - DASHBOARD_WINDOW_MS - HOUR }),
        ws('w3', { agentTiles: 3, lastActiveMs: 0 }),
      ],
    }));
    check('a workspace last opened outside the window keeps its tiles to itself',
      !stale.sections.some((s) => s.key === 'w2'), stale.sections.map((s) => s.key));
    check('and one whose last-opened date is not known is not guessed at either',
      !stale.sections.some((s) => s.key === 'w3'), stale.sections.map((s) => s.key));

    const edge = dashboardModel(input({
      currentWorkspaceId: 'w1',
      workspaces: [ws('w1'), ws('w2', { agentTiles: 3, lastActiveMs: NOW - DASHBOARD_WINDOW_MS + 1 })],
    }));
    check('one opened just inside it still says what it holds',
      edge.sections.find((s) => s.key === 'w2')?.saved?.line === savedTilesLine(3),
      edge.sections.map((s) => s.key));

    const running = dashboardModel(input({
      currentWorkspaceId: 'w1',
      workspaces: [ws('w1'), ws('w2', { agentTiles: 3, lastActiveMs: NOW - DASHBOARD_WINDOW_MS - 40 * DAY })],
      liveSessionIds: new Set(['s1']),
      swarms: [swarm({ workspaceId: 'w2', agents: [agent({ id: 'a1', status: 'running', sessionId: 's1' })] })],
    }));
    check('but a swarm still running in a long-untouched workspace is never bounded away',
      !!running.sections.find((s) => s.key === 'w2')?.swarm, running.sections.map((s) => s.key));
  }

  {
    check('one tile is counted in the singular',
      savedTilesLine(1) === '1 agent tile saved — open this workspace to see them.', savedTilesLine(1));
    check('and more than one is not',
      savedTilesLine(3) === '3 agent tiles saved — open this workspace to see them.', savedTilesLine(3));

    const out = dashboardModel(input({
      currentWorkspaceId: 'w1',
      workspaces: [ws('w1', { agentTiles: 4 }), ws('w2', { agentTiles: 3 })],
      sessions: [{ id: 't1', type: 'agent', cliId: 'claude' }],
      sessionStatus: { t1: 'streaming' },
      liveSessionIds: new Set(['t1']),
    }));
    const on = out.sections.find((s) => s.key === 'w1');
    const off = out.sections.find((s) => s.key === 'w2');
    check('the workspace on screen shows its live agents, not a saved count',
      !!on && on.space.length === 1 && on.saved === undefined, on && { space: on.space.length, saved: on.saved });
    check('every other workspace says what it holds and how to see it',
      off?.saved?.line === savedTilesLine(3), off?.saved);
    check('and it draws no agent entries of its own, because it cannot know them',
      off?.space.length === 0, off?.space);

    const unknown = dashboardModel(input({
      currentWorkspaceId: 'w1',
      workspaces: [ws('w1'), ws('w2', { agentTiles: null })],
      sessions: [{ id: 't1', type: 'agent', cliId: 'claude' }],
    }));
    check('a count that never arrived draws no line at all — not the word zero',
      !unknown.sections.some((s) => s.key === 'w2'), unknown.sections.map((s) => s.key));
  }

  {
    const out = dashboardModel(input({
      currentWorkspaceId: 'w2',
      workspaces: [
        ws('w1', { agentTiles: 1, lastActiveMs: NOW - 2 * HOUR }),
        ws('w2', { agentTiles: 9, lastActiveMs: NOW - 3 * HOUR, accent: '#3b82f6' }),
        ws('w3', { agentTiles: 1, lastActiveMs: NOW - HOUR }),
      ],
      sessions: [{ id: 't1', type: 'agent', cliId: 'claude' }],
      liveSessionIds: new Set(['t1']),
    }));
    check('the workspace on screen comes first however stale it is',
      out.sections[0]?.key === 'w2', out.sections.map((s) => s.key));
    check('and the rest follow by recent activity, newest first',
      out.sections.slice(1).map((s) => s.key).join(',') === 'w3,w1',
      out.sections.map((s) => s.key));
    check('a workspace box wears the accent its sidebar row wears',
      out.sections[0]?.accent === '#3b82f6', out.sections[0]?.accent);
    check('and one with no row colour claims none, so the page can fall back',
      out.sections[1]?.accent === undefined, out.sections[1]?.accent);
  }

  {
    const live = new Set(['s1']);
    const out = dashboardModel(input({
      currentWorkspaceId: 'w1',
      openedSwarmWorkspaceId: 'w1',
      workspaces: [ws('w1')],
      liveSessionIds: live,
      swarms: [
        swarm({
          workspaceId: 'w1',
          name: 'Sidebar',
          agents: [agent({ id: 'a1', status: 'running', sessionId: 's1', currentTaskId: 'T2', startedAt: NOW - 12 * 60_000, activityText: '  reading\n dashboard-model.ts ' })],
          tasks: [{ id: 'T1', title: 'Wrong one', status: 'open' }, { id: 'T2', title: 'Wire the usage strip', status: 'open' }],
        }),
        swarm({
          workspaceId: 'w9',
          agents: [agent({ id: 'b1', status: 'running', sessionId: 's1', currentTaskId: 'T2' })],
          tasks: [{ id: 'T2', title: 'A DIFFERENT swarm task', status: 'open' }],
        }),
      ],
    }));
    const box = out.sections.find((s) => s.key === 'w1')?.swarm?.boxes[0];
    check('an agent carries the title of the task it says it is on',
      box?.task === 'Wire the usage strip', box?.task);
    const other = out.sections.find((s) => s.key === 'w9')?.swarm?.boxes[0];
    check('resolved against ITS OWN swarm, never a pooled map',
      box?.task === 'Wire the usage strip' && other?.task === 'A DIFFERENT swarm task',
      [box?.task, other?.task]);
    check('its last printed line arrives as one line',
      box?.activity === 'reading dashboard-model.ts', box?.activity);
    check('and how long it has been at it, in words', box?.elapsed === '12m', box?.elapsed);
    check('the box belonging to the OPEN swarm can be clicked into', box?.selectable === true);
    check('the swarm group is named for the swarm',
      out.sections.find((s) => s.key === 'w1')?.swarm?.name === 'Sidebar');
  }

  {
    const done = swarm({
      workspaceId: 'w2',
      agents: [agent({ id: 'a1', status: 'done', finishedAt: NOW - 4 * 60_000 })],
    });
    const closed = dashboardModel(input({
      currentWorkspaceId: 'w1',
      openedSwarmWorkspaceId: null,
      workspaces: [ws('w1'), ws('w2')],
      swarms: [done],
    }));
    check('a hydrated swarm nobody has open, with nothing running, is not drawn',
      closed.sections.length === 0, closed.sections.map((s) => s.key));

    const opened = dashboardModel(input({
      currentWorkspaceId: 'w1',
      openedSwarmWorkspaceId: 'w2',
      workspaces: [ws('w1'), ws('w2')],
      swarms: [done],
    }));
    const b = opened.sections.find((s) => s.key === 'w2')?.swarm?.boxes[0];
    check('the swarm you have OPEN is drawn even when it has finished',
      !!b, opened.sections.map((s) => s.key));
    check('and it says how long ago it stopped', b?.elapsed === '4m ago', b?.elapsed);
    check('a stale roster is never called Running', b?.state === 'done', b?.state);
  }

  {
    const out = dashboardModel(input({
      currentWorkspaceId: 'w1',
      workspaces: [ws('w1')],
      activeSessionId: 't2',
      sessions: [
        { id: 't1', type: 'shell', cwd: 'D:\\repo' },
        { id: 't2', type: 'agent', cliId: 'claude', name: 'Jax', cwd: 'D:\\repo\\spalestudio' },
        { id: 't3', type: 'agent', cliId: 'codex', background: true },
        { id: 't4', type: 'agent', cliId: 'gemini' },
        { id: 't5', type: 'agent', cliId: 'opencode' },
      ],
      sessionStatus: {},
      spaceLive: {
        t2: { text: 'Editing dashboard-model.ts', at: NOW - 2_000 },
        t4: { text: 'All checks passed.' },
      },
      asks: { t5: 'Needs permission to run npm test' },
      liveSessionIds: new Set(['t1', 't2', 't3', 't4', 't5']),
    }));
    const space = out.sections[0]?.space ?? [];
    check('a plain shell is not an agent and is not listed',
      space.every((r) => r.sessionId !== 't1'), space.map((r) => r.sessionId));
    check('a background build is not on screen and is not listed',
      space.every((r) => r.sessionId !== 't3'), space.map((r) => r.sessionId));
    check('every on-screen agent tile is an entry', space.length === 3, space.length);

    const jax = space.find((r) => r.sessionId === 't2');
    check('an agent whose terminal printed two seconds ago is Running',
      jax?.state === 'running', jax?.state);
    check('with the line it printed as its big line',
      jax?.line === 'Editing dashboard-model.ts' && jax?.lineKind === 'output', jax);
    check('and how long ago, at seconds resolution', jax?.since === '2s ago', jax?.since);
    check('with its folder, not its whole path', jax?.detail === 'spalestudio', jax?.detail);
    check('the one on screen is marked as such', jax?.active === true);
    check('the mark can be drawn, because the entry keeps the catalogue id',
      jax?.cliId === 'claude', jax?.cliId);
    check('and the tile keeps its own name', jax?.label === 'Jax', jax?.label);

    const seeded = space.find((r) => r.sessionId === 't4');
    check('a seeded line is shown — the page does not open blank',
      seeded?.line === 'All checks passed.', seeded?.line);
    check('but a seeded line never claims Running, and wears no age',
      seeded?.state === 'waiting' && seeded?.since === undefined,
      { state: seeded?.state, since: seeded?.since });

    const asking = space.find((r) => r.sessionId === 't5');
    check('an agent sitting on a question says the question, as the ask',
      asking?.line === 'Needs permission to run npm test' && asking?.lineKind === 'ask', asking);
    check('and is Waiting — blocked on you is not working',
      asking?.state === 'waiting', asking?.state);

    const told = dashboardModel(input({
      currentWorkspaceId: 'w1',
      workspaces: [ws('w1')],
      sessions: [{ id: 't2', type: 'agent', cliId: 'claude' }],
      sessionStatus: { t2: 'thinking' },
      liveSessionIds: new Set(['t2']),
    }));
    check('a thinking agent is Running even before any byte lands',
      told.sections[0]?.space[0]?.state === 'running', told.sections[0]?.space[0]?.state);
  }

  {
    const nothing = usageStrip({ now: NOW, sinceMs: NOW - DASHBOARD_WINDOW_MS, bySource: null, swarms: [] });
    check('a shell that could not answer produces no figures at all',
      nothing.figures.length === 0, nothing.figures);
    check('and certainly not zeros standing in for them',
      !nothing.figures.some((f) => f.value === '0'), nothing.figures);
    check('the footnote is still printed, because it is still true',
      nothing.footnote.length > 40);

    const zeroes = usageStrip({ now: NOW, sinceMs: NOW - DASHBOARD_WINDOW_MS, bySource: {}, swarms: [] });
    check('an answer of "none" IS drawn — nothing sent is a fact',
      zeroes.figures.map((f) => f.id).join(',') === 'prompts,commands',
      zeroes.figures.map((f) => `${f.id}=${f.value}`));

    const s = swarm({
      workspaceId: 'w1',
      agents: [
        agent({ id: 'a1', status: 'running', sessionId: 's1', startedAt: NOW - DASHBOARD_WINDOW_MS - 5 * HOUR }),
        agent({ id: 'a2', status: 'running', sessionId: 's-dead', startedAt: NOW - 3 * HOUR }),
      ],
      tasks: [
        { id: 'T1', title: 'x', status: 'done', completedAt: NOW - HOUR },
        { id: 'T2', title: 'y', status: 'done', completedAt: NOW - DASHBOARD_WINDOW_MS - HOUR },
        { id: 'T3', title: 'z', status: 'open' },
      ],
      messages: [{ timestamp: NOW - HOUR }, { timestamp: NOW - DASHBOARD_WINDOW_MS - HOUR }],
    });
    const full = usageStrip({
      now: NOW, sinceMs: NOW - DASHBOARD_WINDOW_MS,
      bySource: { agent: 128, terminal: 41, other: 9 }, swarms: [s],
      liveSessionIds: new Set(['s1']),
    });
    const by = new Map(full.figures.map((f) => [f.id, f.value] as const));
    check('prompts come from the history table', by.get('prompts') === '128', by.get('prompts'));
    check('commands come from beside them', by.get('commands') === '41', by.get('commands'));
    check('only tasks finished inside the window are counted', by.get('swarm-tasks') === '1', by.get('swarm-tasks'));
    check('agent time is clipped to the window at the far end, and a session that died without recording its end is left out',
      by.get('agent-time') === '7d', by.get('agent-time'));

    const noSwarm = usageStrip({ now: NOW, sinceMs: NOW - DASHBOARD_WINDOW_MS, bySource: { agent: 3 }, swarms: [] });
    check('with no swarms at all, the swarm figures are omitted rather than zeroed',
      !noSwarm.figures.some((f) => f.id.startsWith('swarm-') || f.id === 'agent-time'),
      noSwarm.figures.map((f) => f.id));

    const everything = [nothing, zeroes, full, noSwarm];
    check('no figure anywhere counts tokens',
      everything.every((x) => x.figures.every((f) => !/token/i.test(f.label) && !/token/i.test(f.id))),
      everything.flatMap((x) => x.figures.map((f) => f.label)));
    check('the footnote names the window it covers', /seven days/i.test(nothing.footnote));
    check('and it is one line, not a disclaimer',
      nothing.footnote.length <= 80 && (nothing.footnote.match(/\./g) ?? []).length === 1,
      nothing.footnote);

    check('no figure counts messages between agents, at any ceiling',
      everything.every((x) => x.figures.every((f) => !/message/i.test(f.label) && !/message/i.test(f.id))),
      everything.flatMap((x) => x.figures.map((f) => f.label)));

    const promptLabel = full.figures.find((f) => f.id === 'prompts')?.label ?? '';
    check('the prompt figure is named for what it actually counts',
      /you typed/i.test(promptLabel), promptLabel);
    check('it never claims to be every prompt an agent was sent',
      !/^Prompts sent/i.test(promptLabel), promptLabel);

    const timeLabel = full.figures.find((f) => f.id === 'agent-time')?.label ?? '';
    check('the time figure says it is time the agents were up',
      /were up/i.test(timeLabel) && !/^Agent time$/.test(timeLabel), timeLabel);

    check('the footnote no longer claims an unopened swarm is left out of the numbers',
      !/nobody has opened/i.test(nothing.footnote), nothing.footnote);
    check('no label is a sentence',
      everything.every((x) => x.figures.every((f) => f.label.length <= 24)),
      everything.flatMap((x) => x.figures.map((f) => f.label)));
  }

  {
    const one = dashboardModel(input({
      currentWorkspaceId: 'w1',
      workspaces: [ws('w1', { name: 'Studio' }), ws('w2', { name: 'Site', agentTiles: 3 })],
      sessions: [{ id: 't1', type: 'agent', cliId: 'claude', name: 'Claude' }],
      sessionStatus: { t1: 'working' },
      swarms: [swarm({ workspaceId: 'w1', name: 'Mission', agents: [agent({ id: 'a1', sessionId: 's1' })] })],
      liveSessionIds: new Set(['s1']),
    }));
    const p = dashboardPanels(one);
    check('the swarm panel holds the swarm, under its own name',
      p.swarm.groups.length === 1 && p.swarm.groups[0]?.name === 'Mission' && p.swarm.agents === 1,
      p.swarm.groups.map((g) => g.name));
    check('and names the workspace beside it only when that is a different word',
      p.swarm.groups[0]?.workspace === 'Studio', p.swarm.groups[0]?.workspace);
    check('the space panel holds the terminals, grouped by the workspace they are in',
      p.space.groups.length === 1 && p.space.groups[0]?.name === 'Studio' && p.space.agents === 1,
      p.space.groups.map((g) => g.name));
    check('and the workspaces this window cannot see into are its foot, not rows',
      p.space.saved.length === 1 && p.space.saved[0]?.line === savedTilesLine(3), p.space.saved);

    const same = dashboardPanels(dashboardModel(input({
      currentWorkspaceId: 'w1',
      workspaces: [ws('w1', { name: 'Mission' })],
      swarms: [swarm({ workspaceId: 'w1', name: 'Mission', agents: [agent({ id: 'a1', sessionId: 's1' })] })],
      liveSessionIds: new Set(['s1']),
    })));
    check('a swarm named after its workspace does not say it twice',
      same.swarm.groups[0]?.workspace === undefined, same.swarm.groups[0]);

    const none = dashboardPanels(dashboardModel(input({ workspaces: [ws('w1')] })));
    check('nothing running is no groups at all, and the panels say so in their own bodies',
      none.swarm.groups.length === 0 && none.space.groups.length === 0
      && none.swarm.agents === 0 && none.space.agents === 0, none);

    check('the count beside a panel name is words, and none for none',
      agentsWord(0) === '' && agentsWord(1) === '1 agent' && agentsWord(4) === '4 agents',
      [agentsWord(0), agentsWord(1), agentsWord(4)]);
  }

  {
    const projects = [{ id: 'p1', name: 'Studio', taskCount: 6 }, { id: 'p2', name: 'Site', taskCount: 2 }];
    const task = (over: { id: string } & Record<string, unknown>): any => ({
      projectId: 'p1', title: over.id, status: 'todo', updatedAt: new Date(NOW).toISOString(), ...over,
    });
    const rows = boardRows(projects, [
      task({ id: 'later', status: 'todo', updatedAt: new Date(NOW).toISOString() }),
      task({ id: 'done', status: 'done' }),
      task({ id: 'cancelled', status: 'cancelled' }),
      task({ id: 'review', status: 'review' }),
      task({ id: 'doing-old', status: 'doing', updatedAt: new Date(NOW - 5 * HOUR).toISOString() }),
      task({ id: 'doing-new', status: 'doing', updatedAt: new Date(NOW - HOUR).toISOString() }),
      task({ id: 'orphan', status: 'doing', projectId: 'gone' }),
    ]);
    check('what is moving is drawn first, newest of it first',
      rows.map((r) => r.id).join(',') === 'doing-new,doing-old,review,later', rows.map((r) => r.id));
    check('a finished or cancelled task is a record, and this page is not the record',
      !rows.some((r) => r.id === 'done' || r.id === 'cancelled'), rows.map((r) => r.id));
    check('a task whose board this read never saw is dropped, not drawn nameless',
      !rows.some((r) => r.id === 'orphan'), rows.map((r) => r.id));
    check('every row names the board it is filed under',
      rows.every((r) => r.project === 'Studio'), rows.map((r) => r.project));
    check('and says which column it is in, in the board’s own words',
      rows[0]?.statusWord === 'In progress' && rows[2]?.statusWord === 'In review'
      && rows[3]?.statusWord === 'To do', rows.map((r) => r.statusWord));
    check('only what is moving carries a colour',
      rows.filter((r) => r.moving).map((r) => r.id).join(',') === 'doing-new,doing-old,review',
      rows.map((r) => `${r.id}=${r.moving}`));

    const many = boardRows(projects,
      Array.from({ length: 30 }, (_, i) => task({ id: `t${i}`, status: 'doing' })));
    check('the list is bounded, and the header count is not taken from it',
      many.length === BOARD_ROWS, many.length);
    check('an unanswered read draws nothing rather than an empty board',
      boardRows(null, null).length === 0 && boardRows(projects, null).length === 0, null);
    check('the open count is words, and none for none',
      openTasksWord(0) === '' && openTasksWord(1) === '1 open' && openTasksWord(9) === '9 open',
      [openTasksWord(0), openTasksWord(1), openTasksWord(9)]);

    const board = readFileSync(
      resolve(__dirname, '..', 'src', 'renderer', 'components', 'panels', 'BoardPanel.tsx'), 'utf8',
    );
    const labelOf = (id: string) =>
      new RegExp(`\\{ id: '${id}', label: '([^']+)'`).exec(board)?.[1];
    check('the column words are the board’s own, not a second set',
      labelOf('doing') === BOARD_STATUS_WORD.doing
      && labelOf('review') === BOARD_STATUS_WORD.review
      && labelOf('todo') === BOARD_STATUS_WORD.todo,
      { board: [labelOf('todo'), labelOf('doing'), labelOf('review')], model: BOARD_STATUS_WORD });
    check('and a board row can open the board it belongs to, through the panel’s own door',
      /takePendingBoard(Request|Project)\((?:instanceId)?\)/.test(board)
      && /OPEN_BOARD_PROJECT_EVENT/.test(board), null);
  }

  {
    const note = (over: { id: string } & Record<string, unknown>): any => ({
      hub: 'C:/vault', title: over.id, preview: 'a line of prose', updatedAtMs: NOW, ...over,
    });
    const rows = recentMemories([
      note({ id: 'old', updatedAtMs: NOW - 40 * DAY }),
      note({ id: 'new', updatedAtMs: NOW - 12 * 60_000 }),
      note({ id: 'mid', updatedAtMs: NOW - 3 * HOUR }),
    ], { 'C:/vault': 'Vault' }, NOW);
    check('the newest memory is first',
      rows.map((r) => r.id).join(',') === 'new,mid,old', rows.map((r) => r.id));
    check('each row says how long ago it was written',
      rows[0]?.when === '12m ago' && rows[2]?.when === '40d ago', rows.map((r) => r.when));
    check('a memory older than the figures\u2019 window is still the newest one, and is drawn',
      rows.some((r) => r.id === 'old'), rows.map((r) => r.id));
    check('the hub is named the way the person named it',
      rows[0]?.hubName === 'Vault', rows[0]?.hubName);

    const untitled = recentMemories([note({ id: 'x', title: '  ' })], {}, NOW);
    check('a memory with no title is dropped — the title is what opens it',
      untitled.length === 0, untitled);

    const future = recentMemories([note({ id: 'x', updatedAtMs: NOW + HOUR })], {}, NOW);
    check('a file dated in the future says nothing rather than "-1h ago"',
      future[0]?.when === undefined, future[0]);

    const many = recentMemories(
      Array.from({ length: 40 }, (_, i) => note({ id: `n${i}`, updatedAtMs: NOW - i * 60_000 })),
      {}, NOW,
    );
    check('the shelf is bounded, so it is a shelf and not a vault',
      many.length === MEMORY_ROWS, many.length);

    check('a shell that could not answer draws no shelf, rather than an empty one',
      recentMemories(null, {}, NOW).length === 0
      && recentMemories(undefined, {}, NOW).length === 0, null);
  }

  {
    const r = await import('../src/renderer/components/dashboard/dashboard-roster');
    const { dashboardRoster, filterRoster, groupWords, quietLine, rosterHeadline, rosterSummary } = r;
    const box = (id: string, state: string, over: Record<string, unknown> = {}): any => ({
      id, workspaceId: 'w1', label: id, role: 'builder', cli: 'Codex', state, stateWord: state, selectable: true, ...over,
    });
    const row = (id: string, state: string, over: Record<string, unknown> = {}): any => ({
      sessionId: id, label: id, cliId: 'claude', cli: 'Claude', state, stateWord: state, lineKind: 'none', active: false, ...over,
    });
    const panels: any = {
      swarm: { agents: 3, groups: [{ key: 'w1', name: 'Mission', workspace: 'Frontend', state: 'running',
        boxes: [box('done', 'done'), box('busy', 'running', { task: 'Review the fix', activity: 'reading' }), box('broken', 'failed')] }] },
      space: { agents: 4, saved: [], groups: [
        { key: 'w1', name: 'Frontend', state: 'running', rows: [
          row('idle', 'waiting', { line: 'Ready', lineKind: 'output' }),
          row('asker', 'waiting', { line: 'Needs permission to run npm test', lineKind: 'ask' }),
          row('typing', 'running', { line: 'Compiling', lineKind: 'output', detail: 'app', since: '2s ago' }),
        ] },
        { key: 'w2', name: 'API', state: 'waiting', rows: [row('lonely', 'waiting')] },
      ] },
    };
    const groups = dashboardRoster(panels);
    check('a swarm and the Spaces are groups of one list, a swarm before the Space it is filed under',
      groups.map((g) => g.key).join(',') === 'swarm:w1,space:w1,space:w2', groups.map((g) => g.key));
    check('inside a group the agent asking comes first, then failed, working, waiting, done',
      groups[1].rows.map((x) => x.id).join(',') === 'asker,typing,idle'
      && groups[0].rows.map((x) => x.id).join(',') === 'broken,busy,done',
      groups.map((g) => g.rows.map((x) => x.id)));
    check('an agent sitting on a question needs you, and says so instead of "Waiting"',
      groups[1].rows[0].needsYou && groups[1].rows[0].tone === 'ask' && groups[1].rows[0].stateWord === 'Needs you',
      groups[1].rows[0]);
    check('a swarm agent that is only waiting for a task does not need anybody',
      groups[0].rows.every((x) => x.needsYou === (x.id === 'broken')), groups[0].rows.map((x) => [x.id, x.needsYou]));
    check('a swarm agent with no task says what it is doing in the board’s own words',
      groups[0].rows.find((x) => x.id === 'done')?.line === 'Completed' && quietLine('waiting') === 'Waiting for the next task'
      && groups[0].rows.find((x) => x.id === 'busy')?.lineKind === 'task', null);
    check('a terminal that has printed nothing has no line, rather than a placeholder',
      groups[2].rows[0].line === undefined && groups[2].rows[0].lineKind === 'none', groups[2].rows[0]);

    const sum = rosterSummary(groups);
    check('the four counts add up to every agent on the page',
      sum.total === 7 && sum.needs + sum.working + sum.waiting + sum.finished === sum.total
      && sum.needs === 2 && sum.working === 2 && sum.waiting === 2 && sum.finished === 1, sum);
    check('the headline leads with whoever is waiting on a person',
      rosterHeadline(sum) === '2 agents need you'
      && rosterHeadline({ total: 3, needs: 0, working: 1, waiting: 2, finished: 0 }) === '1 agent working'
      && rosterHeadline({ total: 0, needs: 0, working: 0, waiting: 0, finished: 0 }) === 'Nothing is running',
      rosterHeadline(sum));
    check('a filter keeps the rows in that state and drops a group left with none',
      filterRoster(groups, 'working', '').map((g) => `${g.key}:${g.rows.length}`).join(',') === 'swarm:w1:1,space:w1:1'
      && filterRoster(groups, 'needs', '').flatMap((g) => g.rows.map((x) => x.id)).join(',') === 'broken,asker', null);
    check('typed words narrow by name, by line and by the group’s own name',
      filterRoster(groups, 'all', 'api').map((g) => g.key).join(',') === 'space:w2'
      && filterRoster(groups, 'all', 'npm PERMISSION').flatMap((g) => g.rows.map((x) => x.id)).join(',') === 'asker'
      && filterRoster(groups, 'all', '  ').length === groups.length, null);
    check('a group’s line counts its agents, and names only what there is some of',
      groupWords(groups[1].rows) === '3 agents · 1 working · 1 needs you'
      && groupWords(groups[2].rows) === '1 agent', [groupWords(groups[1].rows), groupWords(groups[2].rows)]);
    check('the projection does not touch what it was given',
      panels.space.groups[0].rows.map((x: any) => x.sessionId).join(',') === 'idle,asker,typing', null);
  }

  {
    const dir = resolve(__dirname, '..', 'src', 'renderer', 'components', 'dashboard');
    const pane = readFileSync(join(dir, 'DashboardPane.tsx'), 'utf8');
    const rosterView = readFileSync(join(dir, 'DashboardAgents.tsx'), 'utf8');
    const rail = readFileSync(join(dir, 'DashboardPanels.tsx'), 'utf8');
    const roster = readFileSync(join(dir, 'dashboard-roster.ts'), 'utf8');
    const css = ['dashboard.css', 'dashboard-agents.css', 'dashboard-panels.css']
      .map((f) => readFileSync(join(dir, f), 'utf8')).join('\n');
    const feed = readFileSync(join(dir, 'space-live.ts'), 'utf8');
    const all = pane + rosterView + rail + css;

    check('the hero says how the fleet stands, in words',
      /rosterHeadline\(summary\)/.test(pane) && /<h1 className=\{`dsh-headline/.test(rail), null);
    check('there is no shouting anywhere on it',
      !/text-transform:\s*uppercase/.test(all), all.match(/text-transform:[^;]+/g));
    check('and no emoji', !/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(all), null);
    check('the figures are tabular, so a column of them lines up',
      /font-variant-numeric:\s*tabular-nums/.test(css), null);
    check('motion is transform and opacity only',
      !/transition:[^;]*\b(width|height|top|left|margin|padding)\b/.test(css),
      css.match(/transition:[^;]+/g)?.filter((t) => /\b(width|height|top|left|margin|padding)\b/.test(t)));
    check('and it is switched off for anybody who asked for that',
      /prefers-reduced-motion/.test(css) && /animation:\s*none/.test(css), null);

    check('the pane keeps a one-second clock, not a thirty-second one',
      /const CLOCK_MS = 1_000;/.test(pane), pane.match(/const CLOCK_MS = [^;]+/)?.[0]);
    check('the pane seeds and acquires the PTY tap before its first visible frame',
      /useLayoutEffect\(\(\) => acquireSpaceLive\(\), \[\]\);/.test(pane), null);
    check('and SUBSCRIBES to what the tap hears — it never reads it once',
      /useSpaceLiveStore\(\(s\) => s\.bySession\)/.test(pane)
      && /useSpaceLiveStore\(\(s\) => s\.asks\)/.test(pane), null);
    check('the tap listens through the one shared PTY subscription',
      /from '\.\.\/\.\.\/lib\/swarm\/terminal-feed'/.test(feed), null);
    check('judges lines with the same extractor the swarm tiles use',
      /extractActivityText/.test(readFileSync(join(dir, 'dashboard-model.ts'), 'utf8'))
      && /lastInformativeLine/.test(feed), null);
    check('seeds from the kept tails so the page does not open blank',
      /recentOutput/.test(feed), null);
    check('ignores keystroke echoes, so typing is not "Running"',
      /ECHO_BYTES/.test(feed) && /data\.length <= ECHO_BYTES/.test(feed), null);
    check('and lets go of everything on release',
      /consumers--/.test(feed) && /useSpaceLiveStore\.setState\(\{ bySession: \{\}, asks: \{\} \}\)/.test(feed), null);
    check('the asks are read off the notification store, not parsed twice',
      /useNotificationStore/.test(feed) && !/permissionPatternFor/.test(feed), null);
    check('and off the LIVE toasts only — history is the past, and the past does not ask',
      /const \{ notifications \} = useNotificationStore\.getState\(\);/.test(feed)
      && !/\bhistory\b/.test(feed.replace(/^\s*\*.*$/gm, '').replace(/\/\/.*$/gm, '')), null);

    check('a lamp breathes only while its agent is running',
      (css.match(/animation: dsh-breathe/g) ?? []).length === 1
      && /\.dsh-lamp\[data-tone='running'\] \{ animation: dsh-breathe/.test(css), css.match(/[^\n]*animation: dsh-breathe[^\n]*/g));
    check('colour is state: every lamp, edge and word reads the one tone',
      /\.dsh-root \[data-tone='ask'\] \{ --dsh-tone: var\(--warning\);/.test(css)
      && /data-tone=\{row\.tone\}/.test(rosterView), null);
    check('an idle swarm agent says so in words, the sketch’s own words',
      /Waiting for the next task/.test(roster), null);
    check('the agents are one wall, drawn from the projection and not from a second model',
      /dashboardPanels\(model\)/.test(pane) && /dashboardRoster\(panels\)/.test(pane)
      && /<DashboardAgents\s+groups=\{shown\}/.test(pane), null);
    check('a Space agent and a Swarm agent are drawn by the same card',
      (rosterView.match(/<CardBody row=\{row\} \/>/g) ?? []).length === 2
      && !/SwarmAgentBox|SpaceAgentRow/.test(pane + rosterView), null);
    check('a card’s screen is the last lines its terminal printed, kept by the tap',
      /informativeLines\(/.test(feed) && /row\.feed/.test(rosterView) && /dsh-agent-feed/.test(rosterView), null);
    check('and the earlier drawings are gone rather than left unrendered',
      ['DashboardGroup.tsx', 'DashboardAgentGroup.tsx', 'DashboardAgentHeading.tsx', 'SwarmAgentBox.tsx', 'SpaceAgentRow.tsx', 'UsageStrip.tsx', 'DashboardRoster.tsx', 'DashboardRail.tsx']
        .every((f) => !existsSync(join(dir, f))), null);
    check('an agent that cannot be gone to is an entry, not a button',
      /if \(!row\.selectable\) \{\s*return <div className=\{className\}/.test(rosterView), null);
    check('a filter opens a folded group rather than hiding what it found',
      /narrowed=\{narrowed\}/.test(pane) && /forceOpen=\{narrowed\}/.test(rosterView)
      && /const open = expanded \|\| forceOpen;/.test(rosterView), null);
    check('the board is read at the slow cadence too, and bounded per board',
      /api\.boardProjectsGet\?\.\(/.test(pane) && /const BOARD_PROJECTS = 8;/.test(pane)
      && /\.slice\(0, BOARD_PROJECTS\)/.test(pane), null);
    check('and its count is the board’s own total, not the rows drawn',
      /api\.boardSummary\?\.\(/.test(pane) && /openTasksWord\(boardOpen/.test(pane), null);
    check('a memory row opens that memory in SpaleMemory',
      /openMemoryNote\(/.test(pane)
      && /from '\.\.\/\.\.\/lib\/memory\/open-note'/.test(pane), null);
    check('and the shelf is read at the slow cadence, not on every heartbeat',
      /api\.memoryNotesGet\?\.\(/.test(pane) && /const REFRESH_MS = 60_000;/.test(pane), null);
    check('an unanswered read draws no card, rather than an empty one',
      /tasks=\{boardTasks !== null \? tasks : null\}/.test(pane)
      && /memories=\{memory !== null \? memoryRows : null\}/.test(pane)
      && /if \(tasks === null\) return null;/.test(rail) && /if \(memories === null\) return null;/.test(rail), null);
    check('an account nobody runs, with nothing to report, draws nothing at all',
      /if \(!ok && used === 0\) return null;/.test(rail), null);
    check('the figures are a list of label and value',
      /<dl className="dsh-figures"/.test(rail) && /<dd className="dsh-figure-value/.test(rail), null);
    check('the page can start something, through the surfaces’ own door',
      /from '\.\.\/\.\.\/lib\/surfaces'/.test(rail) && /openSurface\(kind, \{ newWorkspace: true \}\)/.test(rail), null);
    check('plan limits are read through the same store the Swarm header uses',
      /useUsageLimits\(entry\.cli/.test(rail) && /limitEntries\(/.test(rail)
      && /from '\.\.\/\.\.\/stores\/usage-limits-store'/.test(rail), null);
    check('an agent that finished is not counted against a plan',
      /if \(row\.tone === 'done' \|\| row\.tone === 'stopped'\) continue;/.test(pane), null);
    check('clicking a swarm row goes through the swarm select event',
      /showSwarmAgent/.test(pane) && /showSwarmAgent/.test(readFileSync(resolve(dir, '..', 'layout', 'open-items.ts'), 'utf8')), null);
    check('and the event it dispatches is the one the swarm view listens for',
      /SWARM_SELECT_AGENT_EVENT/.test(readFileSync(resolve(dir, '..', 'layout', 'open-items.ts'), 'utf8')), null);
    check('clicking an agent entry puts that terminal on screen',
      /showTerminal/.test(pane), null);
    check('and jumping anywhere closes the overlay first, so the click lands somewhere visible',
      (pane.match(/useDestinationStore\.getState\(\)\.close\(\);/g) ?? []).length >= 3, null);
    check('the swarm on screen is read through the panel view, not from the last-opened id',
      /useSwarmStore\(\(s\) => s\.view\)/.test(pane)
      && /=== 'swarm' && swarmPanelOpen \? swarmOpenedId : null/.test(pane), null);
    check('and the panel being open is the dock’s fact, the same one the sidebar uses',
      /toolPresent\('swarm'\)/.test(pane)
      && /useDockStore\(\(s\) => s\._version\)/.test(pane)
      && /useFloatingStore\(\(s\) => s\.floatingPanels\)/.test(pane), null);
    check('closed saved records cannot create a dashboard workspace',
      /openDashboardModel/.test(pane) && /useOpenWorkspacesStore\(s => s.entries\)/.test(pane)
      && !/panels\.space\.saved\.map/.test(pane), null);
    check('the two shell reads are optional, so an older shell simply says nothing',
      /usageSummary\?:/.test(readFileSync(join(dir, 'dashboard-bridge.ts'), 'utf8'))
      && /workspaceAgentCounts\?:/.test(readFileSync(join(dir, 'dashboard-bridge.ts'), 'utf8')), null);
    check('and every call site checks before calling',
      /api\.usageSummary\?\.\(/.test(pane) && /api\.workspaceAgentCounts\?\.\(/.test(pane), null);
    check('the placeholder rooms are gone entirely',
      !existsSync(resolve(dir, '..', 'panels', 'DestinationPanes.tsx')), null);
    check('and the dock draws the real pane',
      /case 'spale-dashboard':\s*\n\s*return <DashboardPane \/>;/
        .test(readFileSync(resolve(dir, '..', 'dock', 'panel-factory.tsx'), 'utf8')), null);
  }

  {
    const shellRoot = [resolve(__dirname, '..', 'src-tauri')]
      .find((p) => existsSync(join(p, 'src', 'data.rs')));
    if (!shellRoot) {
      console.log('SKIP  src-tauri/ is missing; the Rust half was not checked');
    } else {
      const data = readFileSync(join(shellRoot, 'src', 'data.rs'), 'utf8');
      const wsrs = readFileSync(join(shellRoot, 'src', 'workspace.rs'), 'utf8');
      const main = readFileSync(join(shellRoot, 'src', 'main.rs'), 'utf8');

      check('the usage read exists', /pub fn usage_summary\(since_ms: i64\)/.test(data));
      check('it is scoped like every other read in that file',
        /pub fn usage_summary[\s\S]{0,600}UID_SCOPE/.test(data), null);
      check('it groups in SQL rather than counting rows in Rust',
        /pub fn usage_summary[\s\S]{0,600}GROUP BY source/.test(data), null);
      check('and it takes its window as a bound parameter, never pasted into the SQL',
        /pub fn usage_summary[\s\S]{0,600}Sql::Integer\(since_ms\)/.test(data), null);
      check('it reads and never writes',
        !/pub fn usage_summary[\s\S]{0,600}(INSERT|UPDATE|DELETE)/.test(data), null);

      check('the agent-tile count exists', /pub fn agent_counts\(project_id: Option<&str>\)/.test(wsrs));
      check('and it counts inside SQLite, not by reading the blobs out',
        /fn agent_counts_select\(\)[\s\S]{0,900}json_each/.test(wsrs), null);
      check('a corrupt or absent blob counts as nothing rather than failing the query',
        /fn agent_counts_select\(\)[\s\S]{0,900}json_valid/.test(wsrs), null);
      check('and a test stands on that, rather than on a hope about CASE',
        /fn agent_tiles_are_counted_in_sqlite_and_a_corrupt_blob_counts_as_none/.test(wsrs), null);

      check('the bridge answers to the names the renderer calls',
        /"usageSummary" => data::usage_summary\(N\(0\)\)/.test(main)
        && /"workspaceAgentCounts" => workspace::agent_counts\(/.test(main),
        null);
    }
  }

  console.log(failures === 0 ? '\nAll dashboard checks passed.' : `\n${failures} check(s) failed.`);
  process.exit(failures === 0 ? 0 : 1);
}

void main();
