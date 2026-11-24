async function main() {
  const { parseMention, resolveMention, resolveMentionLine, eraseKeys } =
    await import('../src/renderer/lib/agent-mention');

  let failures = 0;
  function check(name: string, ok: boolean, detail?: unknown): void {
    if (ok) { console.log(`PASS  ${name}`); return; }
    failures++;
    console.log(`FAIL  ${name}${detail === undefined ? '' : `\n      got: ${JSON.stringify(detail)}`}`);
  }

  const agents = [
    { id: 't1', name: 'Claude Agent 1', cliId: 'claude' },
    { id: 't2', name: 'Codex Agent 1', cliId: 'codex' },
    { id: 't3', name: 'john', cliId: 'opencode' },
  ];

  {
    check('a mention splits into name and text',
      JSON.stringify(parseMention('@john have a look at auth.ts'))
      === JSON.stringify({ name: 'john', text: 'have a look at auth.ts' }));

    check('leading spaces do not matter', parseMention('   @john hello')?.name === 'john');
    check('a colon after the name is punctuation', parseMention('@john: hello')?.name === 'john');
    check('the message keeps its own punctuation', parseMention('@john fix: the parser')?.text === 'fix: the parser');

    check('a bare name is not a mention', parseMention('@john') === null);
    check('a name with only spaces after it is not a mention', parseMention('@john   ') === null);
    check('an email address is not a mention', parseMention('git config user.email a@b.com') === null);
    check('a line that merely contains @ is not a mention', parseMention('npm i -g @openai/codex') === null);
    check('an npm scope parses as a mention shape',
      parseMention('@openai/codex --help')?.name === 'openai/codex');
    check('an empty line is not a mention', parseMention('') === null);
    check('a lone @ is not a mention', parseMention('@ hello') === null);
  }

  {
    const byName = resolveMention('john', agents);
    check('an exact name resolves', 'id' in byName && byName.id === 't3', byName);

    const byCli = resolveMention('codex', agents);
    check('the CLI name resolves too', 'id' in byCli && byCli.id === 't2', byCli);

    const caseless = resolveMention('JOHN', agents);
    check('case does not matter', 'id' in caseless && caseless.id === 't3');

    const spaced = resolveMention('claudeagent1', agents);
    check('spaces in the tile name are ignored', 'id' in spaced && spaced.id === 't1');

    const prefix = resolveMention('cla', agents);
    check('a unique prefix is enough', 'id' in prefix && prefix.id === 't1', prefix);

    const byId = resolveMention('t2', agents);
    check('the id works, for anyone who read it from the list', 'id' in byId && byId.id === 't2');
  }

  {
    const twoClaudes = [
      { id: 'a', name: 'Claude Agent 1', cliId: 'claude' },
      { id: 'b', name: 'Claude Agent 2', cliId: 'claude' },
    ];
    const ambiguous = resolveMention('claude', twoClaudes);
    check('two agents with the same name is an ambiguity, not a coin flip',
      !('id' in ambiguous) && ambiguous.reason === 'ambiguous', ambiguous);
    check('...and it says which ones', !('id' in ambiguous) && ambiguous.candidates.length === 2);

    const unknown = resolveMention('nobody', agents);
    check('an unknown name is reported', !('id' in unknown) && unknown.reason === 'unknown');
    check('...with the list of who is actually there',
      !('id' in unknown) && unknown.candidates.length === 3);

    const self = resolveMention('john', agents, 't3');
    check('mentioning the terminal you are typing in is refused',
      !('id' in self) && self.reason === 'self', self);

    const fromElsewhere = resolveMention('john', agents, 't1');
    check('...but the same name from another terminal is fine',
      'id' in fromElsewhere && fromElsewhere.id === 't3');

    const none = resolveMention('john', []);
    check('no agents at all is unknown, not a crash', !('id' in none) && none.reason === 'unknown');
  }

  {
    const ok = resolveMentionLine('@john ship it', agents, 't1');
    check('a good line resolves to a target and a message',
      !!ok && ok.ok === true && ok.target.id === 't3' && ok.text === 'ship it', ok);

    const bad = resolveMentionLine('@nobody ship it', agents, 't1');
    check('a bad name comes back as a failure, not null', !!bad && bad.ok === false, bad);

    check('a non-mention comes back as null so the line is left alone',
      resolveMentionLine('ls -la', agents, 't1') === null);
    check('an npm install is left alone',
      resolveMentionLine('npm i -g @anthropic-ai/claude-code', agents, 't1') === null);

    const scoped = resolveMentionLine('@openai/codex --help', agents, 't1');
    check('a scoped npm package at the start is unknown, not a target',
      !!scoped && scoped.ok === false && scoped.reason === 'unknown', scoped);

    const scopedInstall = resolveMentionLine('@angular/cli new app', agents, 't1');
    check('...and so is any other scope', !!scopedInstall && scopedInstall.ok === false
      && scopedInstall.reason === 'unknown', scopedInstall);
  }

  {
    const named = [
      { id: 't1', name: 'Claude Agent 1', cliId: 'claude' },
      { id: 't2', name: 'Claude Agent 2', cliId: 'claude' },
      { id: 't3', name: 'Codex Agent 1', cliId: 'codex' },
    ];

    const full = resolveMentionLine('@claude agent 2 ship it', named, 't1');
    check('a full name with spaces resolves',
      !!full && full.ok === true && full.target.id === 't2', full);
    check('...and the message is what came after the name',
      !!full && full.ok === true && full.text === 'ship it', full);

    const shortest = resolveMentionLine('@claude ship it', named, 't3');
    check('a shorter name that matches two agents is ambiguous',
      !!shortest && shortest.ok === false && shortest.reason === 'ambiguous', shortest);

    check('punctuation inside the name does not matter',
      (() => { const r = resolveMentionLine('@Claude-Agent-2: ship it', named, 't1'); return !!r && r.ok === true && r.target.id === 't2'; })());
    check('run together works too',
      (() => { const r = resolveMentionLine('@claudeagent2 ship it', named, 't1'); return !!r && r.ok === true && r.target.id === 't2'; })());

    const onlySelf = resolveMentionLine('@claude agent 1 hello', named, 't1');
    check('naming the terminal you are in is still refused',
      !!onlySelf && onlySelf.ok === false && onlySelf.reason === 'self', onlySelf);

    const noText = resolveMentionLine('@claude agent 2', named, 't1');
    check('a name with no message after it is not a send',
      noText === null || noText.ok === false, noText);
  }

  {
    check('one backspace per character', eraseKeys('@john hi').length === '@john hi'.length);
    check('backspaces are the character the prompts understand', /^\x7f+$/.test(eraseKeys('abc')));
    check('nothing typed, nothing erased', eraseKeys('') === '');
  }

  {
    const { resolveOperatorAddress, subagentMentionOptions, subagentTarget, subagentRelayBody, useSubagentStore } =
      await import('../src/renderer/stores/subagent-store');

    const roster = [{ id: 'a1', label: 'Coordinator 1' }, { id: 'a2', label: 'Builder 1' }];
    const store = useSubagentStore.getState();
    store.clearForWorkspace(['a1', 'a2']);
    store.start('a2', 'x1', 'code-review');
    store.start('a2', 'x2', 'Explore');
    const byParent = useSubagentStore.getState().byParent;
    const sub = byParent.a2[0];

    const all = resolveOperatorAddress('@all', roster, byParent);
    check('@all reaches the roster',
      !!all && all.kind === 'roster' && all.labels.length === 2, all);
    check('@all reaches ONLY the roster, never a sub-agent',
      !!all && all.kind === 'roster' && !all.labels.some((l) => l === 'code-review' || l === 'Explore'), all);

    const one = resolveOperatorAddress('Builder 1', roster, byParent);
    check('one roster agent still resolves to itself alone',
      !!one && one.kind === 'roster' && one.labels.length === 1 && one.labels[0] === 'Builder 1', one);

    const toSub = resolveOperatorAddress(subagentTarget(sub), roster, byParent);
    check('a sub-agent can be addressed alone',
      !!toSub && toSub.kind === 'subagent' && toSub.sub.label === 'code-review', toSub);
    check('...and it is carried by the agent that owns it',
      !!toSub && toSub.kind === 'subagent' && toSub.parent.label === 'Builder 1', toSub);

    const relayed = subagentRelayBody('code-review', 'look at auth.ts');
    check('the parent is told the message is for its sub-agent, not for itself',
      relayed.startsWith('[For your sub-agent code-review]')
      && relayed.includes('not to you')
      && relayed.endsWith('look at auth.ts'), relayed);

    const listed = subagentMentionOptions(roster, byParent);
    check('the mention list carries each sub-agent under its parent',
      listed.length === 2 && listed.every((o) => o.parentLabel === 'Builder 1'), listed);
    check('a sub-agent is offered by its own name, with the parent alongside',
      listed.some((o) => o.subLabel === 'Explore' && o.label === 'Builder 1 › Explore'), listed);

    store.stop('a2', 'x1');
    const gone = resolveOperatorAddress(subagentTarget(sub), roster, useSubagentStore.getState().byParent);
    check('a sub-agent that has finished can no longer be addressed', gone === null, gone);
    check('an unknown target reaches nobody at all',
      resolveOperatorAddress('sub:nope', roster, byParent) === null
      && resolveOperatorAddress('Ghost 9', roster, byParent) === null);
    store.clearForWorkspace(['a1', 'a2']);
  }

  console.log(failures === 0 ? '\nALL PASS' : `\n${failures} FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

void main();
