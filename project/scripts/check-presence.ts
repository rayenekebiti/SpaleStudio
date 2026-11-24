async function main() {
  const {
    HOOK_MATCH_MS, attribute, bareAgentId, hookSignal, isInside, isTurnEndHook,
    normPath, samePath, toolFilePath, treeFileSignal,
  } = await import('../src/renderer/lib/presence/ingest');
  const {
    diffRange, editNeedle, lineAt, locateEdit, minimalReplace,
  } = await import('../src/renderer/lib/presence/cursor');
  const {
    PRESENCE_ACTIVE_MS, PRESENCE_FLAG_MS, PRESENCE_GONE_MS, PRESENCE_RECENT_MS,
    fadeFraction, fadeLeftMs, isLive, tierAt,
  } = await import('../src/renderer/lib/presence/decay');
  const { MUTATING_TOOLS, isOverflow, isSignal } = await import('../src/renderer/lib/presence/types');
  const { PRESENCE_ROLES, accentRole, presenceRole } = await import('../src/renderer/lib/presence/accent');
  const { editorMarkers, markerAnchor, markerKey, sameMarkers } = await import('../src/renderer/lib/presence/editor');
  const {
    PRESENCE_DOT_CAP, agentsUnder, buildPresenceIndex, dotCount, overflowCount,
    rowPresence, rowTier,
  } = await import('../src/renderer/lib/presence/rows');
  type DrawnPresence = import('../src/renderer/lib/presence/types').DrawnPresence;
  type PresenceTile = import('../src/renderer/lib/presence/ingest').PresenceTile;
  type PresenceTask = import('../src/renderer/lib/presence/ingest').PresenceTask;
  type RecentHook = import('../src/renderer/lib/presence/ingest').RecentHook;

  let failures = 0;
  function check(name: string, ok: boolean, detail?: unknown): void {
    if (ok) { console.log(`PASS  ${name}`); return; }
    failures++;
    console.log(`FAIL  ${name}${detail === undefined ? '' : `\n      got: ${JSON.stringify(detail)}`}`);
  }

  {
    const table: Array<[string, string, boolean]> = [
      ['D:\\proj\\a.ts', 'D:/proj/a.ts', true],
      ['D:\\proj\\a.ts', 'd:\\PROJ\\A.TS', true],
      ['D:\\proj\\', 'D:\\proj', true],
      ['D:\\proj\\\\a.ts', 'D:\\proj\\a.ts', true],
      ['D:\\proj\\a.ts', 'D:\\proj\\b.ts', false],
      ['', 'D:\\proj', false],
    ];
    for (const [a, b, want] of table) {
      check(`samePath(${JSON.stringify(a)}, ${JSON.stringify(b)}) = ${want}`, samePath(a, b) === want, [normPath(a), normPath(b)]);
    }

    const inside: Array<[string, string, boolean]> = [
      ['D:\\proj', 'D:\\proj\\src\\a.ts', true],
      ['D:\\proj', 'D:\\proj-old\\a.ts', false],
      ['D:\\proj', 'D:\\proj', false],
      ['D:/proj', 'D:\\PROJ\\a.ts', true],
    ];
    for (const [root, p, want] of inside) {
      check(`isInside(${root}, ${p}) = ${want}`, isInside(root, p) === want);
    }
  }

  {
    check('the stamped id reduces to the bare terminal id', bareAgentId('t7.9f2ab1c') === 't7');
    check('an unstamped id is left alone', bareAgentId('t7') === 't7');
    check('an empty id stays empty', bareAgentId('') === '');
  }

  {
    const NOW = 1_000_000;
    const post = (tool: string, input: Record<string, unknown>) => ({
      hook_event_name: 'PostToolUse', session_id: 'abc', cwd: 'D:\\proj',
      tool_name: tool, tool_input: input,
    });

    const edit = hookSignal('t7.aaa', post('Edit', {
      file_path: 'D:\\proj\\src\\App.tsx', old_string: 'a', new_string: 'b',
    }), NOW);
    check('an Edit becomes an exact, certain marker for the bare id',
      !!edit && edit.agentId === 't7' && edit.kind === 'edit'
      && edit.fidelity === 'exact' && edit.confidence === 'certain' && edit.source === 'hook', edit);
    check('and it carries the text that went in',
      edit?.edit?.tool === 'Edit' && (edit.edit as { inserted: string }).inserted === 'b', edit?.edit);

    const write = hookSignal('t7', post('Write', { file_path: 'D:\\proj\\x.ts', content: 'hi' }), NOW);
    check('a Write is a write', write?.kind === 'write' && write?.edit?.tool === 'Write', write);

    const nb = hookSignal('t7', post('NotebookEdit', { notebook_path: 'D:\\proj\\r.ipynb', new_source: 'print(1)' }), NOW);
    check('a notebook names its file by the other key',
      nb?.path === 'D:\\proj\\r.ipynb' && (nb?.edit as { inserted: string }).inserted === 'print(1)', nb);

    for (const reader of ['Bash', 'Grep', 'Glob', 'Task', 'TodoWrite']) {
      check(`${reader} makes no marker`, hookSignal('t7', post(reader, { file_path: 'D:\\proj\\a.ts' }), NOW) === null);
    }
    check('the four tools are the four the shell matches',
      MUTATING_TOOLS.join('|') === 'Edit|Write|MultiEdit|NotebookEdit', MUTATING_TOOLS);

    for (const name of ['PreToolUse', 'UserPromptSubmit', 'Stop', 'SessionStart']) {
      check(`${name} makes no marker`,
        hookSignal('t7', { hook_event_name: name, tool_name: 'Edit', tool_input: { file_path: 'D:\\proj\\a.ts' } }, NOW) === null);
    }
    check('a tool call with no readable path makes no marker',
      hookSignal('t7', post('Edit', { old_string: 'a', new_string: 'b' }), NOW) === null);
    check('a blank path is not a path', toolFilePath({ tool_input: { file_path: '   ' } }) === null);

    for (const name of ['PreToolUse', 'PostToolUse']) {
      const read = hookSignal('t7', { ...post('Read', { file_path: 'D:/proj/a.ts' }), hook_event_name: name }, NOW);
      check(`${name} Read is actual read presence without an edit`, read?.kind === 'read' && !read.edit);
    }
    check('failed edits do not become successful mutations', hookSignal('t7', { ...post('Edit', { file_path: 'D:/proj/a.ts' }), is_error: true }, NOW) === null);
    const mapped = hookSignal('t7', { ...post('read', { filePath: 'D:/proj/a.ts' }), observation_tool_name: 'Read', observation_tool_input: { file_path: 'D:/proj/a.ts' } }, NOW);
    check('native normalized provider tool preserves read semantics', mapped?.kind === 'read' && mapped.path === 'D:/proj/a.ts');
    check('StopFailure ends the turn', isTurnEndHook({ hook_event_name: 'StopFailure' }));
    check('Stop ends the turn', isTurnEndHook({ hook_event_name: 'Stop' }));
    check('SessionEnd ends the turn', isTurnEndHook({ hook_event_name: 'SessionEnd' }));
    check('a tool call does not', !isTurnEndHook({ hook_event_name: 'PostToolUse' }));
  }

  {
    const AT = 5_000_000;
    const P = 'D:\\proj\\src\\App.tsx';
    const tile = (agentId: string, cwd: string): PresenceTile => ({ agentId, cwd });
    const task = (agentId: string, ownedFiles: string[]): PresenceTask => ({ agentId, ownedFiles });
    const hook = (agentId: string, path: string, at: number): RecentHook => ({ agentId, path, at });
    const ask = (o: Partial<{ hooks: RecentHook[]; tiles: PresenceTile[]; tasks: PresenceTask[]; at: number; path: string }>) =>
      attribute({ path: o.path ?? P, at: o.at ?? AT, hooks: o.hooks ?? [], tiles: o.tiles ?? [], tasks: o.tasks ?? [] });

    check('a hook on the same path names the agent with certainty',
      JSON.stringify(ask({ hooks: [hook('t3', P, AT - 200)] })) === '{"agentId":"t3","confidence":"certain"}');
    check('and it works when the hook arrives AFTER the watcher event',
      ask({ hooks: [hook('t3', P, AT + 900)] }).confidence === 'certain');
    check('a hook just outside the window does not',
      ask({ hooks: [hook('t3', P, AT - HOOK_MATCH_MS - 1)] }).confidence === 'unattributed');
    check('a hook on a DIFFERENT file does not',
      ask({ hooks: [hook('t3', 'D:\\proj\\src\\Other.tsx', AT)] }).confidence === 'unattributed');
    check('two hooks in the window: the nearer in time wins',
      ask({ hooks: [hook('t3', P, AT - 2_000), hook('t9', P, AT + 100)] }).agentId === 't9');
    check('a hook outranks a tile that would have said somebody else',
      ask({ hooks: [hook('t3', P, AT)], tiles: [tile('t1', 'D:\\proj')] }).agentId === 't3');

    check('exactly one agent in the folder is a likely name',
      JSON.stringify(ask({ tiles: [tile('t1', 'D:\\proj')] })) === '{"agentId":"t1","confidence":"likely"}');
    check('an agent in a folder that does not contain the file says nothing',
      ask({ tiles: [tile('t1', 'D:\\other')] }).confidence === 'unattributed');
    check('a sibling folder with a similar name is not the folder',
      ask({ tiles: [tile('t1', 'D:\\proj-old')] }).confidence === 'unattributed');
    check('the same terminal listed twice is still one agent',
      ask({ tiles: [tile('t1', 'D:\\proj'), tile('t1', 'D:\\proj\\src')] }).agentId === 't1');

    check('TWO agents in one folder is unattributed, not a coin toss',
      JSON.stringify(ask({ tiles: [tile('t1', 'D:\\proj'), tile('t2', 'D:\\proj')] }))
      === '{"agentId":null,"confidence":"unattributed"}');
    check('and so is one at the root with another in the subfolder',
      ask({ tiles: [tile('t1', 'D:\\proj'), tile('t2', 'D:\\proj\\src')] }).agentId === null);

    check('the plan names the owner when the folder cannot',
      JSON.stringify(ask({
        tiles: [tile('t1', 'D:\\proj'), tile('t2', 'D:\\proj')],
        tasks: [task('t2', ['src/App.tsx'])],
      })) === '{"agentId":"t2","confidence":"likely"}');
    check('an absolute entry in the plan matches too',
      ask({ tiles: [tile('t1', 'D:\\proj'), tile('t2', 'D:\\proj')], tasks: [task('t2', [P])] }).agentId === 't2');
    check('two tasks claiming the same file for different owners is unattributed',
      ask({ tasks: [task('t1', ['src/App.tsx']), task('t2', ['src/App.tsx'])] }).agentId === null);
    check('two tasks for the SAME owner still name that owner',
      ask({ tasks: [task('t2', ['src/App.tsx']), task('t2', ['src/other.ts'])] }).agentId === 't2');
    check('a plan entry may not match on a bare substring',
      ask({ tasks: [task('t2', ['pp.tsx'])] }).agentId === null);
    check('a plan entry matches on a whole trailing segment only',
      ask({ tasks: [task('t2', ['App.tsx'])] }).agentId === 't2');
    check('an empty plan entry claims nothing',
      ask({ tasks: [task('t2', ['', '   '])] }).agentId === null);

    check('a current full tool path attributes a standalone terminal in a shared folder',
      ask({ tasks: [{ agentId: 't2', ownedFiles: [], mentions: ['D:/proj/src/App.tsx'] }] }).agentId === 't2');
    check('same-named files in different source folders do not collide',
      ask({ tasks: [{ agentId: 't1', ownedFiles: [], mentions: ['D:/proj/test/App.tsx'] },
        { agentId: 't2', ownedFiles: [], mentions: ['D:/proj/src/App.tsx'] }] }).agentId === 't2');
    check('a full tool path in another folder does not claim this file',
      ask({ tasks: [{ agentId: 't1', ownedFiles: [], mentions: ['D:/proj/test/App.tsx'] }] }).agentId === null);

    check('nothing known is unattributed', ask({}).agentId === null);
  }

  {
    const AT = 7_000_000;
    const ctx = { hooks: [] as RecentHook[], tiles: [] as PresenceTile[], tasks: [] as PresenceTask[] };
    const ev = (kind: string, path = 'D:\\proj\\a.ts', extra: Record<string, unknown> = {}) =>
      treeFileSignal({ watchId: 'w1', path, at: AT, kind, ...extra }, ctx);

    const mod = ev('modify');
    check('a modify is a per-save marker, never an exact one',
      isSignal(mod) && mod.fidelity === 'save' && mod.source === 'watch' && mod.kind === 'edit', mod);
    check('a create is a write — the whole file arrived at once', ev('create')?.kind === 'write', ev('create'));
    check('an `other` event is not presence', ev('other') === null);
    for (const gone of ['remove', 'rename']) {
      const g = ev(gone);
      check(`a ${gone} retires the marker`, isSignal(g) && g.kind === 'gone', g);
    }
    check('an empty path is nothing', ev('modify', '') === null);

    const over = treeFileSignal({ watchId: 'w1', path: '', at: AT, kind: 'overflow', dropped: 219 }, ctx);
    check('an overflow comes back as a warning, not as a marker',
      isOverflow(over) && over.dropped === 219 && over.at === AT, over);
    const nodrop = treeFileSignal({ watchId: 'w1', path: '', at: AT, kind: 'overflow' }, ctx);
    check('an overflow with no count is still a warning', isOverflow(nodrop) && nodrop.dropped === 0, nodrop);

    const dup = treeFileSignal(
      { watchId: 'w1', path: 'D:\\proj\\a.ts', at: AT, kind: 'modify' },
      { ...ctx, hooks: [{ agentId: 't3', path: 'D:\\proj\\a.ts', at: AT - 100 }] },
    );
    check('a watcher event the hook already covered is dropped', dup === null, dup);

    const hooked = { ...ctx, hooks: [{ agentId: 't3', path: 'D:\\proj\\a.ts', at: AT - 100 }] };
    check('a rename the hook covered is the agent\'s own save, not a removal',
      treeFileSignal({ watchId: 'w1', path: 'D:\\proj\\a.ts', at: AT, kind: 'rename' }, hooked) === null);
    const late = treeFileSignal(
      { watchId: 'w1', path: 'D:\\proj\\a.ts', at: AT, kind: 'rename' },
      { ...ctx, hooks: [{ agentId: 't3', path: 'D:\\proj\\a.ts', at: AT - HOOK_MATCH_MS - 1 }] },
    );
    check('a rename outside the hook window still retires',
      isSignal(late) && late.kind === 'gone', late);
    const otherFile = treeFileSignal({ watchId: 'w1', path: 'D:\\proj\\b.ts', at: AT, kind: 'rename' }, hooked);
    check('a rename of a file no hook named still retires',
      isSignal(otherFile) && otherFile.kind === 'gone', otherFile);
    const hookedRemove = treeFileSignal({ watchId: 'w1', path: 'D:\\proj\\a.ts', at: AT, kind: 'remove' }, hooked);
    check('a remove retires even inside the hook window — no save shape reports one',
      isSignal(hookedRemove) && hookedRemove.kind === 'gone', hookedRemove);
  }

  {
    const text = 'const a = 1;\nfunction f() {\n  return 1;\n}\nfunction g() {\n  return 1;\n}\n';
    const twice = locateEdit(text, { tool: 'Edit', inserted: '  return 1;' });
    check('repeated replacement text cannot prove a caret position', twice === null);

    const once = locateEdit(text, { tool: 'Edit', inserted: 'function g() {' });
    check('a unique needle is found where it is', !!once && once.from === text.indexOf('function g() {'), once);
    check('a needle that is not in the buffer declines',
      locateEdit(text, { tool: 'Edit', inserted: 'nowhere at all' }) === null);
    check('a deletion has nothing to point at, and says so',
      locateEdit(text, { tool: 'Edit', inserted: '' }) === null);

    const w = locateEdit(text, { tool: 'Write' });
    check('a Write puts the cursor at the end of the file',
      !!w && w.from === text.length && w.to === text.length, w);
    check('and a Write has no needle', editNeedle({ tool: 'Write' }) === null);

    const multi = locateEdit(text, { tool: 'MultiEdit', inserted: ['const a = 1;', 'function g() {'] });
    check('a MultiEdit lands on its last edit', !!multi && multi.from === text.indexOf('function g() {'), multi);
    check('a MultiEdit skips a trailing deletion to the last real insert',
      editNeedle({ tool: 'MultiEdit', inserted: ['const a = 1;', ''] }) === 'const a = 1;');
    check('a MultiEdit of nothing but deletions declines',
      editNeedle({ tool: 'MultiEdit', inserted: ['', ''] }) === null);
    check('an empty MultiEdit declines',
      locateEdit(text, { tool: 'MultiEdit', inserted: [] }) === null);

    const nb = locateEdit('a\nprint(1)\nb\n', { tool: 'NotebookEdit', inserted: 'print(1)' });
    check('a notebook edit finds its cell source', !!nb && nb.from === 2, nb);
  }

  {
    const table: Array<[string, string, string, [number, number] | null]> = [
      ['a no-op changes nobody\'s marker', 'abc', 'abc', null],
      ['an insert in the middle', 'abc', 'abXc', [2, 3]],
      ['a delete in the middle is a zero-width span where it was', 'abXc', 'abc', [2, 2]],
      ['a replace in the middle', 'abXc', 'abYc', [2, 3]],
      ['an append at the very end', 'abc', 'abcd', [3, 4]],
      ['a delete at the very end', 'abcd', 'abc', [3, 3]],
      ['an insert at the very start', 'abc', 'Xabc', [0, 1]],
      ['everything replaced', 'abc', 'xyz', [0, 3]],
      ['an empty file written into', '', 'hello', [0, 5]],
      ['a file emptied', 'hello', '', [0, 0]],
      ['a repeated character, where the two scans could cross', 'aa', 'aaa', [2, 3]],
      ['and the same on the way down', 'aaa', 'aa', [2, 2]],
    ];
    for (const [name, before, after, want] of table) {
      const got = diffRange(before, after);
      const ok = want === null
        ? got === null
        : !!got && got.from === want[0] && got.to === want[1];
      check(name, ok, got);
      if (got) check(`  ${name}: the span is never negative`, got.to >= got.from && got.from >= 0 && got.to <= after.length, got);
    }
  }

  {
    const NOW = 9_000_000;
    const at = (ms: number) => NOW - ms;
    const table: Array<[number, string]> = [
      [0, 'active'],
      [PRESENCE_ACTIVE_MS - 1, 'active'],
      [PRESENCE_ACTIVE_MS, 'recent'],
      [PRESENCE_RECENT_MS - 1, 'recent'],
      [PRESENCE_RECENT_MS, 'fading'],
      [PRESENCE_GONE_MS - 1, 'fading'],
      [PRESENCE_GONE_MS, 'gone'],
      [PRESENCE_GONE_MS * 10, 'gone'],
    ];
    for (const [age, want] of table) {
      check(`${age} ms old is ${want}`, tierAt(at(age), NOW) === want, tierAt(at(age), NOW));
    }
    check('a timestamp from the future is active', tierAt(NOW + 250, NOW) === 'active');
    check('the bands are the plan\'s numbers',
      PRESENCE_ACTIVE_MS === 8_000 && PRESENCE_RECENT_MS === 45_000 && PRESENCE_GONE_MS === 120_000);
    check('gone is not live', !isLive(at(PRESENCE_GONE_MS), NOW) && isLive(at(PRESENCE_GONE_MS - 1), NOW));

    const crossing = at(PRESENCE_ACTIVE_MS + 1);
    check('a marker crossing out of active is a different band a second later',
      tierAt(crossing, NOW) !== tierAt(crossing, NOW - 1_000));
    const settled = at(PRESENCE_ACTIVE_MS + 20_000);
    check('and one in the middle of a band is not', tierAt(settled, NOW) === tierAt(settled, NOW - 1_000));

    check('a name that has just moved is up', fadeLeftMs(at(0), NOW, PRESENCE_FLAG_MS) === PRESENCE_FLAG_MS);
    check('and is down once its span has passed',
      fadeLeftMs(at(PRESENCE_FLAG_MS), NOW, PRESENCE_FLAG_MS) === 0
      && fadeLeftMs(at(PRESENCE_FLAG_MS + 9_000), NOW, PRESENCE_FLAG_MS) === 0);
    check('what is left is what a timer is set to',
      fadeLeftMs(at(PRESENCE_FLAG_MS - 400), NOW, PRESENCE_FLAG_MS) === 400);

    const fades: Array<[number, number]> = [[0, 1], [2_000, 0.5], [4_000, 0], [10_000, 0]];
    for (const [age, want] of fades) {
      check(`a 4 s fade is ${want} at ${age} ms`, Math.abs(fadeFraction(at(age), NOW, 4_000) - want) < 1e-9, fadeFraction(at(age), NOW, 4_000));
    }
    check('a fade never exceeds 1, even with a clock ahead of ours', fadeFraction(NOW + 500, NOW, 4_000) === 1);
    check('a zero span is already over', fadeFraction(NOW, NOW, 0) === 0);
  }


  {
    check('an id always lands on the same role', accentRole('t7') === accentRole('t7'));
    for (const id of ['t1', 't2', 't3', 't4', 't5', 'terminal-abc', '']) {
      check(`${JSON.stringify(id)} lands inside the swarm own four`, PRESENCE_ROLES.includes(accentRole(id)), accentRole(id));
    }
    check('a real role wins over the hash', presenceRole('t7', 'reviewer') === 'reviewer');
    check('custom is given a colour instead of none', presenceRole('t7', 'custom') === accentRole('t7'));
    check('no role at all falls back to the hash', presenceRole('t7', null) === accentRole('t7'));
  }

  {
    const mark = (over: Partial<DrawnPresence> = {}): DrawnPresence => ({
      agentId: 't7', path: 'D:\\proj\\a.ts', at: 1_000, kind: 'edit',
      fidelity: 'exact', source: 'hook', confidence: 'certain',
      label: 'Builder 1', accent: 'var(--role-builder, var(--info))', ...over,
    });

    check('an agent is its own key', markerKey(mark()) === 't7');
    check('a ripple is keyed by file, and can never collide with a terminal id',
      markerKey(mark({ agentId: null })).startsWith('anon:'));

    const text = 'const a = 1;\nconst b = 2;\nconst a = 1;\n';
    const located = markerAnchor(mark({ edit: { tool: 'Edit', inserted: 'const a = 1;' } }), text);
    check('an ambiguous tool report keeps file presence without a guessed caret', located === null, located);

    const clamped = markerAnchor(mark({ anchor: { from: 900, to: 999 } }), text);
    check('an anchor past the end is clamped, not thrown',
      !!clamped && clamped.to === text.length, clamped);

    const before = 'one\ntwo\n';
    const after = 'one\ntwo and a half\n';
    const fell = markerAnchor(
      mark({ source: 'watch', fidelity: 'save', edit: { tool: 'Edit', inserted: 'nowhere in here' } }),
      after, before,
    );
    check('a needle that is not there falls through to the save-level span',
      !!fell && fell.from === 7 && fell.to === 18, fell);
    check('a save that changed nothing places nobody',
      markerAnchor(mark({ source: 'watch' }), after, after) === null);
    check('nothing to go on is null, not offset zero',
      markerAnchor(mark({ source: 'watch' }), after) === null);

    const readWithoutPosition = mark({ kind: 'read', edit: undefined });
    check('a read cannot inherit another writer previous disk-diff position',
      markerAnchor(readWithoutPosition, after, before) === null);
    const [drawnRead] = editorMarkers([readWithoutPosition], after, before, 't7');
    check('a coordinate-free read keeps its file label without a caret or edit span',
      drawnRead.key === 't7' && drawnRead.pos === null && drawnRead.span === null);
    const readAnchor = markerAnchor(mark({ kind: 'read', anchor: { from: 1, to: 3 } }), after, before);
    check('a read retains an explicitly supplied valid anchor', readAnchor?.from === 1 && readAnchor.to === 3);

    const marks: DrawnPresence[] = [
      mark({ agentId: 't9', label: 'Scout 1', edit: { tool: 'Edit', inserted: 'const b = 2;' } }),
      mark({ agentId: 't7', edit: { tool: 'Edit', inserted: 'const a = 1;' } }),
      mark({ agentId: 't3', kind: 'folder', fidelity: 'folder' }),
      mark({ agentId: 't4', kind: 'gone' }),
    ];
    const drawn = editorMarkers(marks, text, undefined, 't7');
    check('a folder mark and a removed file draw no caret in a buffer', drawn.length === 2, drawn.map((d) => d.key));
    check('the order is by key, not by time — the DOM behind a caret is reused by slot',
      drawn[0].key === 't7' && drawn[1].key === 't9');
    check('ambiguous repeated text has no caret', drawn[0].pos === null, drawn[0].pos);
    check('a unique replacement keeps its exact end', drawn[1].pos === text.indexOf('const b = 2;') + 'const b = 2;'.length, drawn[1].pos);
    check('the followed agent is the only one marked focused',
      drawn[0].focused === true && drawn[1].focused === false);

    const same = editorMarkers(marks, text, undefined, 't7');
    check('the same picture compares equal, so no transaction is dispatched', sameMarkers(drawn, same));
    check('a newly resolved write span is delivered even if its caret endpoint stayed put',
      !sameMarkers(drawn, drawn.map((m) => ({ ...m, span: m.pos === null ? { from: 0, to: 1 } : { from: 0, to: m.pos } }))));
    check('a different agent in focus is a different picture',
      !sameMarkers(drawn, editorMarkers(marks, text, undefined, 't9')));
    const moved = same.map((mk) => (mk.key === 't7' ? { ...mk, at: mk.at + 1 } : mk));
    check('the same position at a new moment is still a change — the name flag comes back',
      !sameMarkers(drawn, moved));

    const fresh = editorMarkers(marks, text, undefined, null, 1_000);
    const stale = editorMarkers(marks, text, undefined, null, 1_000 + 60_000);
    check('a caret carries its own band', fresh[0].tier === 'active' && stale[0].tier === 'fading',
      [fresh[0].tier, stale[0].tier]);
    check('and ageing alone is a change the editor is told about', !sameMarkers(fresh, stale));

    const { revealFor } = await import('../src/renderer/lib/presence/editor');
    const t0 = 5_000_000;
    const grew = editorMarkers(
      [mark({ agentId: 't7', source: 'watch', fidelity: 'save', at: t0 })],
      'one\ntwo and a half\n', 'one\ntwo\n', 't7', t0,
    );
    check('a save carries the span it changed', !!grew[0].span && grew[0].span.from === 7 && grew[0].span.to === 18, grew[0].span);
    const seen = new Map<string, number>();
    const pick = revealFor(grew, 19, seen, t0 + 500);
    check('a fresh write is played, from its start to its end, following its writer',
      !!pick && pick.from === 7 && pick.to === 18 && pick.follow === true, pick);
    seen.set('t7', t0);
    check('a write already played is not played again', revealFor(grew, 19, seen, t0 + 600) === null);
    check('an old write is a file opened later, not an arrival', revealFor(grew, 19, new Map(), t0 + 30_000) === null);
    check('the span is clamped to the document it is drawn in', revealFor(grew, 10, new Map(), t0 + 500)?.to === 10);
    const deleted = editorMarkers([mark({ agentId: 't7', source: 'watch', fidelity: 'save', at: t0 })], 'one\n', 'one\ntwo\n', null, t0);
    check('a deletion has no letters to show arriving', deleted[0].span === null && revealFor(deleted, 4, new Map(), t0) === null, deleted[0]);
    const two = [
      ...editorMarkers([mark({ agentId: 't9', source: 'watch', fidelity: 'save', at: t0 + 100 })], 'one\ntwo and a half\n', 'one\ntwo\n', 't7', t0 + 100),
      ...grew,
    ];
    check('the followed writer wins over a newer write by somebody else', revealFor(two, 19, new Map(), t0 + 500)?.key === 't7');
  }

  {
    const table: Array<[string, string, { from: number; to: number; insert: string } | null]> = [
      ['same', 'same', null],
      ['one\ntwo\n', 'one\nTWO\n', { from: 4, to: 7, insert: 'TWO' }],
      ['abc', 'abXc', { from: 2, to: 2, insert: 'X' }],
      ['abXc', 'abc', { from: 2, to: 3, insert: '' }],
      ['', 'hello', { from: 0, to: 0, insert: 'hello' }],
      ['hello', '', { from: 0, to: 5, insert: '' }],
      ['aa', 'aaa', { from: 2, to: 2, insert: 'a' }],
      ['tail', 'tail!', { from: 4, to: 4, insert: '!' }],
    ];
    for (const [before, after, want] of table) {
      const got = minimalReplace(before, after);
      check(
        `${JSON.stringify(before)} -> ${JSON.stringify(after)} is ${JSON.stringify(want)}`,
        JSON.stringify(got) === JSON.stringify(want), got,
      );
      if (got) {
        check(`applying it gives ${JSON.stringify(after)}`,
          before.slice(0, got.from) + got.insert + before.slice(got.to) === after);
      }
    }
    const big = `${'x\n'.repeat(500)}old\n${'y\n'.repeat(500)}`;
    const edited = big.replace('old', 'new');
    const span = minimalReplace(big, edited)!;
    check('a one-word change in a thousand lines is a one-word change',
      span.from === 1_000 && span.to === 1_003 && span.insert === 'new', span);
  }

  {
    const when = (n: number) => 1_000 + n;
    const m = (
      agentId: string | null, path: string, n: number, accent: string,
      kind: 'edit' | 'folder' = 'edit',
    ): DrawnPresence => ({
      agentId, path, at: when(n), kind, fidelity: kind === 'folder' ? 'folder' : 'exact',
      source: 'hook', confidence: agentId ? 'certain' : 'unattributed',
      label: agentId ?? '', accent,
    });
    const BLUE = 'var(--role-builder, var(--info))';
    const GREEN = 'var(--role-scout, var(--success))';

    const index = buildPresenceIndex([
      m('t1', 'D:\\proj\\src\\a.ts', 1, BLUE),
      m('t2', 'D:\\proj\\src\\a.ts', 9, GREEN),
      m('t3', 'D:\\proj\\src\\deep\\b.ts', 2, BLUE),
    ], [], 't3');

    const file = rowPresence(index, 'D:/proj/src/a.ts', false);
    check('two agents in one file are two dots', file.count === 2, file);
    check('two agents on one row wear no single colour', file.tone === null, file.tone);
    const alone = rowPresence(
      buildPresenceIndex([m('t1', 'D:\\proj\\src\\a.ts', 1, BLUE)]), 'D:/proj/src/a.ts', false,
    );
    check('and one agent keeps its own', alone.tone === BLUE, alone.tone);
    const twice = rowPresence(
      buildPresenceIndex([
        m('t1', 'D:\\proj\\src\\a.ts', 1, BLUE), m('t1', 'D:\\proj\\src\\a.ts', 5, BLUE),
      ]),
      'D:/proj/src/a.ts', false,
    );
    check('the same agent twice over is still one agent', twice.tone === BLUE, twice.tone);
    check('a green agent was in the room at all', GREEN !== BLUE);

    const src = rowPresence(index, 'D:\\proj\\src', true);
    check('a folder counts the files directly inside it', src.count === 2, src);
    check('and knows there is more underneath', src.below === true);
    check('a folder several agents are in claims no colour either', src.tone === null, src.tone);

    const root = rowPresence(index, 'D:\\proj', true);
    check('a folder two levels up counts nothing and shows below', root.count === 0 && root.below === true, root);
    check('the followed agent lights its whole ancestry', root.focus === true && src.focus === true);
    check('a file the followed agent is not in stays unlit', file.focus === false);

    const coarse = buildPresenceIndex(
      [m('t5', 'D:\\proj\\vendor', 3, BLUE, 'folder')],
      [{ dir: 'D:\\proj\\build', at: when(4) }],
    );
    const vendor = rowPresence(coarse, 'D:\\proj\\vendor', true);
    check('a folder-level signal is below, never a count', vendor.count === 0 && vendor.below === true, vendor);
    check('and one agent standing in it still names the colour', vendor.tone === BLUE, vendor.tone);
    const build = rowPresence(coarse, 'D:\\proj\\build', true);
    check('an overflowed folder says below with no colour to claim',
      build.below === true && build.count === 0 && build.tone === null, build);
    check('a file nobody has touched knows nothing',
      rowPresence(coarse, 'D:\\proj\\untouched.ts', false).count === 0);

    const counts: Array<[number, number, number]> = [[0, 0, 0], [1, 1, 0], [3, 3, 0], [4, 3, 1], [11, 3, 8]];
    for (const [n, dots, more] of counts) {
      check(`${n} agents draw ${dots} dots and +${more}`, dotCount(n) === dots && overflowCount(n) === more);
    }
    check('the dot ceiling is three', PRESENCE_DOT_CAP === 3);

    const AGE_NOW = 5_000_000;
    const rowAged = (ms: number) => rowPresence(
      buildPresenceIndex([{ ...m('t1', 'D:\\proj\\a.ts', 0, BLUE), at: AGE_NOW - ms }]),
      'D:\\proj\\a.ts', false,
    );
    check('a row written to a second ago is active', rowTier(rowAged(1_000), AGE_NOW) === 'active');
    check('twenty seconds on, it is recent', rowTier(rowAged(20_000), AGE_NOW) === 'recent');
    check('a hundred seconds on, it is fading', rowTier(rowAged(100_000), AGE_NOW) === 'fading');
    check('and a row nobody has touched is not drawn as ancient — it is not drawn',
      rowTier(rowPresence(coarse, 'D:\\proj\\untouched.ts', false), AGE_NOW) === 'gone');
  }

  {
    const who = (agentId: string, path: string, at: number): DrawnPresence => ({
      agentId, path, at, kind: 'edit', fidelity: 'exact', source: 'hook',
      confidence: 'certain', label: agentId, accent: 'var(--info)',
    });
    const room: DrawnPresence[] = [
      who('t3', 'D:\\proj\\src\\c.ts', 3_000),
      who('t1', 'D:\\proj\\a.ts', 1_000),
      who('t2', 'D:\\proj\\b.ts', 2_000),
    ];
    const order = agentsUnder(room, 'D:\\proj').map((x) => x.agentId);
    check('the strip is ordered by agent, not by recency', String(order) === 't1,t2,t3', order);

    const later = room.map((x) => (x.agentId === 't1' ? { ...x, at: 9_000 } : x));
    check('and a new save does not re-seat the buttons',
      String(agentsUnder(later, 'D:\\proj').map((x) => x.agentId)) === 't1,t2,t3');

    check('an agent outside the folder is not in its strip',
      agentsUnder([...room, who('t9', 'D:\\elsewhere\\z.ts', 4_000)], 'D:\\proj').length === 3);
    check('a sibling folder that merely starts the same way is outside',
      agentsUnder([who('t9', 'D:\\proj-old\\z.ts', 1)], 'D:\\proj').length === 0);
    check('an agent standing on the folder itself is in it',
      agentsUnder([who('t9', 'D:/proj', 1)], 'D:\\proj').length === 1);
    check('a ripple has nobody to follow and is left out',
      agentsUnder([{ ...who('t9', 'D:\\proj\\z.ts', 1), agentId: null }], 'D:\\proj').length === 0);
    check('no folder, no strip', agentsUnder(room, null).length === 0);
  }

  console.log(failures === 0 ? '\nAll presence checks passed.' : `\n${failures} check(s) failed.`);
  if (failures > 0) process.exitCode = 1;
}

void main();
