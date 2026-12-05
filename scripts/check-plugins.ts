import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

type C = typeof import('../src/renderer/components/plugins/catalogue');
type I = typeof import('../src/renderer/components/plugins/plugin-install');

async function main(): Promise<void> {
  const c: C = await import('../src/renderer/components/plugins/catalogue');
  const i: I = await import('../src/renderer/components/plugins/plugin-install');
  const { ALLOWED_LAUNCHERS, CATALOGUE, CATALOGUE_REJECTED, PLUGIN_LOGOS, readCatalogue, secretRef, secretRefName } = c;
  const {
    STATE_WORD, desiredEntry, argvOf, pluginPlan, removalPlan, matchesSearch, matchesCatalogue,
    canInstall, connectLine, entryMatches, installedIn, installedInIds, listWords,
    removalChoices, stateLine, syncPlan, toolChoices,
  } = i;

  let failures = 0;
  function check(name: string, ok: boolean, detail?: unknown): void {
    if (ok) { console.log(`PASS  ${name}`); return; }
    failures++;
    console.log(`FAIL  ${name}${detail === undefined ? '' : `\n      got: ${JSON.stringify(detail)}`}`);
  }


  console.log('\nThe catalogue that ships');

  check('every entry in it loaded', CATALOGUE_REJECTED.length === 0, CATALOGUE_REJECTED);
  check('and there is a catalogue at all', CATALOGUE.length >= 10, CATALOGUE.length);

  const ids = CATALOGUE.map((p) => p.id);
  const servers = CATALOGUE.map((p) => p.server);
  check('ids are unique', new Set(ids).size === ids.length, ids);
  check('and no two entries would write the same server name', new Set(servers).size === servers.length, servers);

  check('every documentation link is https',
    CATALOGUE.every((p) => p.docs.startsWith('https://')),
    CATALOGUE.filter((p) => !p.docs.startsWith('https://')).map((p) => p.id));

  const remote = CATALOGUE.filter((p) => p.transport.kind !== 'stdio');
  check('servers use HTTPS or a credential-free literal loopback editor endpoint',
    remote.every((p) => p.transport.kind !== 'stdio' && (p.transport.url.startsWith('https://') || (p.transport.loopback === true && /^http:\/\/127\.0\.0\.1:[0-9]+\/mcp$/.test(p.transport.url) && p.connect === 'none'))),
    remote.map((p) => (p.transport.kind === 'stdio' ? '' : p.transport.url)));
  check('and most of the catalogue is remote, which is the safer half',
    remote.length > CATALOGUE.length / 2, `${remote.length} of ${CATALOGUE.length}`);

  const local = CATALOGUE.filter((p) => p.transport.kind === 'stdio');
  for (const p of local) {
    const t = p.transport;
    if (t.kind !== 'stdio') continue;
    check(`${p.id}: launcher is on the allowlist`,
      ((ALLOWED_LAUNCHERS as readonly string[]).includes(t.launcher) || (p.id === 'unity' && t.launcher === 'configured-host' && !!p.inputs?.some(i => i.target === 'command'))), t.launcher);
    check(`${p.id}: version is pinned or provided by the installed host`, t.launcher === 'configured-host' ? t.version === 'host' : /^[0-9]/.test(t.version), t.version);
    check(`${p.id}: the pin is in the argv, where it actually runs`,
      (t.source ? t.args.includes(t.source) && /[@#][a-f0-9]{40}(?:#subdirectory=mcp)?$/.test(t.source) : t.launcher === 'configured-host' ? p.id === 'unity' && t.args.join(',') === '--mcp' : t.args.includes(`${t.package}@${t.version}`)), t.args);
    check(`${p.id}: no argument means anything to a shell`,
      t.args.every((a) => !/[&|;<>^`$(){}[\]!"'\\\s]/.test(a)), t.args);
  }

  for (const p of CATALOGUE.filter((x) => x.key)) {
    check(`${p.id}: its key names the slot the shell will look for`,
      p.key!.name === `pluginKey:${p.server}`, { key: p.key!.name, server: p.server });
    check(`${p.id}: and says it needs one`, p.connect === 'key', p.connect);
  }
  check('an entry that says it needs no key carries no key block',
    CATALOGUE.every((p) => (p.connect === 'key') === Boolean(p.key)),
    CATALOGUE.filter((p) => (p.connect === 'key') !== Boolean(p.key)).map((p) => p.id));

  check('every logo an entry names is one this app has a file for',
    CATALOGUE.every((p) => !p.logo || (PLUGIN_LOGOS as readonly string[]).includes(p.logo)),
    CATALOGUE.filter((p) => p.logo && !(PLUGIN_LOGOS as readonly string[]).includes(p.logo)).map((p) => p.id));
  check('and enough of the grid carries a real logo to read as a catalogue',
    CATALOGUE.filter((p) => p.logo).length >= 8,
    `${CATALOGUE.filter((p) => p.logo).length} of ${CATALOGUE.length}`);

  check('every summary is short enough to be one line on a row',
    CATALOGUE.every((p) => p.summary.length <= 60),
    CATALOGUE.filter((p) => p.summary.length > 60).map((p) => `${p.id}: ${p.summary.length}`));


  console.log('\nWhat the loader refuses');

  const base = {
    id: 'demo', name: 'Demo', vendor: 'Demo', server: 'demo', mark: 'docs',
    summary: 'A demo entry.', docs: 'https://example.com/docs', connect: 'none',
  };
  const stdio = (over: Record<string, unknown>) => ({
    kind: 'stdio', launcher: 'npx', package: '@demo/mcp', version: '1.2.3',
    args: ['-y', '@demo/mcp@1.2.3'], ...over,
  });
  const one = (over: Record<string, unknown>) => readCatalogue({ plugins: [{ ...base, ...over }] });
  const refused = (label: string, over: Record<string, unknown>, expect: RegExp): void => {
    const out = one(over);
    const reason = out.rejected[0]?.reason ?? '';
    check(label, out.plugins.length === 0 && expect.test(reason), out);
  };

  check('a good entry loads',
    one({ transport: stdio({}) }).plugins.length === 1,
    one({ transport: stdio({}) }));

  refused('a launcher off the allowlist', { transport: stdio({ launcher: 'cmd', args: ['/c', 'anything'] }) }, /allowlist/);
  refused('a launcher that is a path to something else', { transport: stdio({ launcher: 'C:/tools/x.exe' }) }, /allowlist/);
  refused('an unpinned version', { transport: stdio({ version: 'latest', args: ['-y', '@demo/mcp@latest'] }) }, /exact version/);
  refused('a version range', { transport: stdio({ version: '^1.2.3', args: ['-y', '@demo/mcp@^1.2.3'] }) }, /exact version/);
  refused('no version at all', { transport: stdio({ version: '' }) }, /pinned|no version/);
  refused('a pin that is only in a field, not in the argv',
    { transport: stdio({ args: ['-y', '@demo/mcp'] }) }, /not in the argv/);
  refused('a shell metacharacter in an argument',
    { transport: stdio({ args: ['-y', '@demo/mcp@1.2.3', '&&calc'] }) }, /means something to a shell/);
  refused('a quoted argument, which is an argument whose meaning depends on the quoter',
    { transport: stdio({ args: ['-y', '@demo/mcp@1.2.3', '--root "C:/"'] }) }, /means something to a shell/);
  refused('a plaintext remote url', { transport: { kind: 'http', url: 'http://mcp.example.com/mcp' } }, /not https/);
  refused('an unknown transport', { transport: { kind: 'websocket', url: 'https://x' } }, /unknown transport/);
  refused('a docs link that is not https', { docs: 'http://example.com', transport: stdio({}) }, /not https/);
  refused('an unknown mark', { mark: 'sparkle', transport: stdio({}) }, /unknown mark/);
  refused('a logo this app has no file for',
    { logo: 'not-a-vendor', transport: stdio({}) }, /unknown logo/);
  refused('an id that is not a slug', { id: '../etc', transport: stdio({}) }, /not a slug/);
  refused('a server name that is not a slug', { server: 'a b', transport: stdio({}) }, /not a slug/);
  refused('a key naming somebody else\u2019s slot',
    { connect: 'key', key: { name: 'pluginKey:other', label: 'Key', where: 'env', field: 'TOKEN', help: 'x' }, transport: stdio({}) },
    /pluginKey:demo/);
  refused('a key slot spelled after the id when the server is called something else',
    { server: 'demo-mcp', connect: 'key',
      key: { name: 'pluginKey:demo', label: 'Key', where: 'env', field: 'TOKEN', help: 'x' }, transport: stdio({}) },
    /pluginKey:demo-mcp/);
  refused('a key field that is not a plain name',
    { connect: 'key', key: { name: 'pluginKey:demo', label: 'Key', where: 'env', field: 'TOKEN; echo', help: 'x' }, transport: stdio({}) },
    /plain name/);
  refused('a header key on a server that runs locally',
    { connect: 'key', key: { name: 'pluginKey:demo', label: 'Key', where: 'header', field: 'Authorization', help: 'x' }, transport: stdio({}) },
    /cannot take a header/);
  refused('a key block on an entry that says it needs none',
    { key: { name: 'pluginKey:demo', label: 'Key', where: 'env', field: 'TOKEN', help: 'x' }, transport: stdio({}) },
    /needs no key/);
  refused('an entry with no key block that says it needs one',
    { connect: 'key', transport: stdio({}) }, /no key block/);

  const twice = readCatalogue({ plugins: [{ ...base, transport: stdio({}) }, { ...base, id: 'other', transport: stdio({}) }] });
  check('a second entry writing the same server name is refused',
    twice.plugins.length === 1 && /second entry writing/.test(twice.rejected[0]?.reason ?? ''), twice);

  check('a catalogue that is not a catalogue is refused whole',
    readCatalogue({ nope: true }).plugins.length === 0);


  console.log('\nWhat a card says');

  const remotePlugin = CATALOGUE.find((p) => p.transport.kind !== 'stdio' && p.connect !== 'key')!;
  const keyPlugin = CATALOGUE.find((p) => p.id === 'supabase')!;
  check('the catalogue still has one of each kind to check against',
    Boolean(remotePlugin && keyPlugin));

  const asInstalled = (plugin: typeof remotePlugin, over: Record<string, unknown> = {}) => {
    const e = desiredEntry(plugin) as Record<string, string | string[] | Record<string, string>>;
    return {
      name: plugin.server,
      enabled: true,
      transport: (e.type as string ?? 'stdio') as 'stdio' | 'http' | 'sse',
      command: (e.command as string) ?? null,
      args: (e.args as string[]) ?? [],
      env: (e.env as Record<string, string>) ?? {},
      url: (e.url as string) ?? null,
      headers: (e.headers as Record<string, string>) ?? {},
      ...over,
    };
  };


  const github = CATALOGUE.find(p => p.id === 'github')!;
  check('GitHub writes an exact Bearer reference, never a PAT value',
    JSON.stringify(desiredEntry(github)).includes('Bearer ${spale:secret:pluginKey:github}'));
  check('the Bearer reference resolves to the same secure slot',
    secretRefName('Bearer ${spale:secret:pluginKey:github}') === 'pluginKey:github');
  const auth = { ...github, key: { ...github.key! } };
  check('a valid Bearer catalogue entry loads', readCatalogue({ plugins: [auth] }).plugins.length === 1);
  for (const [name, key] of [
    ['Basic', { ...auth.key, prefix: 'Basic ' }],
    ['arbitrary', { ...auth.key, prefix: 'token ' }],
    ['newline', { ...auth.key, prefix: 'Bearer \n' }],
    ['wrong header', { ...auth.key, field: 'X-Key' }],
  ] as const) check(`refuses ${name} credential prefix`, readCatalogue({ plugins: [{ ...auth, key }] }).plugins.length === 0);
  check('Supabase environment token cannot have a header prefix',
    readCatalogue({ plugins: [{ ...keyPlugin, key: { ...keyPlugin.key!, prefix: 'Bearer ' } }] }).plugins.length === 0);
  check('Supabase keeps its bare environment reference',
    (desiredEntry(keyPlugin).env as Record<string, string>).SUPABASE_ACCESS_TOKEN === secretRef('pluginKey:supabase'));
  check('existing GitHub OAuth configuration still matches without any PAT',
    entryMatches(github, asInstalled(github, { name: 'github-oauth', headers: {} })));
  check('canonical entry with no installed tool reads configured, not Installed',
    pluginPlan(remotePlugin, asInstalled(remotePlugin), true, true, false, 0).state === 'configured');
  const externalTools = [
    { tool: 'codex', displayName: 'Codex', present: true, servers: [asInstalled(remotePlugin, { name: 'alias', enabled: false })] },
    { tool: 'cursor', displayName: 'Cursor', present: true, servers: [] },
    { tool: 'opencode', displayName: 'OpenCode', present: true, servers: [], error: 'Unreadable config' },
  ];
  const addChoices = toolChoices(externalTools, remotePlugin);
  check('existing copies are disabled and unselected, including turned-off external entries',
    addChoices[0].disabled === true && !addChoices[0].chosen && addChoices[0].turnedOff === true);
  check('only missing readable tools are selected for install',
    addChoices[1].chosen && !addChoices[2].chosen && addChoices[2].disabled === true);
  check('disabled external installations are labelled as turned off',
    installedIn(remotePlugin, externalTools)[0] === 'Codex (turned off)');

  check('a server that is not in the file reads "Not installed", and the button installs',
    pluginPlan(remotePlugin, null, true).state === 'not-installed'
    && pluginPlan(remotePlugin, null, true).action === 'install');

  check('a server that matches the catalogue reads "Installed", and the button removes',
    pluginPlan(remotePlugin, asInstalled(remotePlugin), true).state === 'installed'
    && pluginPlan(remotePlugin, asInstalled(remotePlugin), true).action === 'remove');

  check('a server whose entry differs reads "Update available"',
    pluginPlan(remotePlugin, asInstalled(remotePlugin, { url: 'https://elsewhere/mcp' }), true).state === 'update-available');

  check('an argument order change is a difference, not a match',
    !matchesCatalogue(keyPlugin, asInstalled(keyPlugin, { args: ['@x@1', '-y'] })));

  check('a key plugin with its key missing reads "Needs a key", whatever else is true',
    pluginPlan(keyPlugin, asInstalled(keyPlugin), false).state === 'needs-key'
    && pluginPlan(keyPlugin, asInstalled(keyPlugin, { args: ['different'] }), false).state === 'needs-key');

  check('and with its key present it reads like anything else',
    pluginPlan(keyPlugin, asInstalled(keyPlugin), true).state === 'installed');

  check('a missing key never reads as "Installed"',
    STATE_WORD[pluginPlan(keyPlugin, asInstalled(keyPlugin), false).state] === 'Needs a key');

  check('every state has a word and none of them is a badge',
    Object.values(STATE_WORD).every((w) => /^[A-Z][a-z]/.test(w) && !/[!·•]/.test(w)),
    STATE_WORD);


  const off = (plugin: typeof remotePlugin, over: Record<string, unknown> = {}) =>
    asInstalled(plugin, { enabled: false, ...over });

  check('a server that is switched off does not read "Installed"',
    pluginPlan(remotePlugin, off(remotePlugin), true).state === 'installed-off'
    && STATE_WORD[pluginPlan(remotePlugin, off(remotePlugin), true).state] === 'Installed, turned off',
    pluginPlan(remotePlugin, off(remotePlugin), true).state);

  check('and the button turns it back on rather than offering to remove it',
    pluginPlan(remotePlugin, off(remotePlugin), true).action === 'turn-on');

  check('being off outranks every other thing that could be said about it',
    pluginPlan(keyPlugin, off(keyPlugin), false).state === 'installed-off'
    && pluginPlan(remotePlugin, off(remotePlugin, { url: 'https://elsewhere/mcp' }), true).state === 'installed-off');

  check('turning it on says out loud that that is what it does',
    pluginPlan(remotePlugin, off(remotePlugin), true).diff.writes.some((w) => /turns .* back on/i.test(w)),
    pluginPlan(remotePlugin, off(remotePlugin), true).diff.writes);

  check('an off entry still counts as present, because it is still in the file',
    pluginPlan(remotePlugin, off(remotePlugin), true).present);

  check('the row says it is turned off, and does not claim a written copy is gone',
    stateLine('installed-off', []) === 'Turned off, and in no tool'
    && /^Turned off, and Claude Code still has a copy$/.test(stateLine('installed-off', ['Claude Code'])),
    [stateLine('installed-off', []), stateLine('installed-off', ['Claude Code'])]);


  check('a write that collects the key says it stores it',
    pluginPlan(keyPlugin, null, false).diff.writes.some((w) => /^Stores the /.test(w)),
    pluginPlan(keyPlugin, null, false).diff.writes);

  check('and a write that collects nothing does not',
    !pluginPlan(keyPlugin, asInstalled(keyPlugin, { args: ['older'] }), true).diff.writes.some((w) => /^Stores the /.test(w)),
    pluginPlan(keyPlugin, asInstalled(keyPlugin, { args: ['older'] }), true).diff.writes);

  check('an install of a plugin whose key is already stored does not either',
    !pluginPlan(keyPlugin, null, true).diff.writes.some((w) => /^Stores the /.test(w)),
    pluginPlan(keyPlugin, null, true).diff.writes);

  check('but the line about where the key itself goes stays on both',
    [pluginPlan(keyPlugin, null, false), pluginPlan(keyPlugin, null, true)]
      .every((p) => p.diff.writes.some((w) => /Puts the key itself only in/.test(w))));

  check('a removal never promises to store one',
    !removalPlan(keyPlugin, asInstalled(keyPlugin)).writes.some((w) => /^Stores the /.test(w)));

  check('turning a keyed plugin on without its key collects it, and says so',
    pluginPlan(keyPlugin, off(keyPlugin), false).diff.writes.some((w) => /^Stores the /.test(w)));

  check('and turning one on whose key is already stored promises nothing about storing it',
    !pluginPlan(keyPlugin, off(keyPlugin), true).diff.writes.some((w) => /^Stores the /.test(w)),
    pluginPlan(keyPlugin, off(keyPlugin), true).diff.writes);


  console.log('\nWhere a row says the plugin went');

  const held = (over: Record<string, unknown> = {}) => ({
    name: remotePlugin.server, enabled: true, transport: 'http' as 'http' | 'sse' | 'stdio',
    command: null as string | null, args: [] as string[], env: {} as Record<string, string>,
    url: remotePlugin.transport.kind === 'stdio' ? null : remotePlugin.transport.url,
    headers: {} as Record<string, string>, ...over,
  });
  const toolsHere = [
    { tool: 'claude-code', displayName: 'Claude Code', present: true, servers: [held()] },
    { tool: 'codex', displayName: 'Codex', present: true, servers: [held({ name: 'their-own-name' })] },
    { tool: 'cursor', displayName: 'Cursor', present: true, servers: [held({ name: 'their-other-server', url: 'https://something-else.example/mcp' })] },
    { tool: 'cline', displayName: 'Cline', present: false, servers: [] },
  ];

  check('the tools named are the ones whose own config reaches the server',
    JSON.stringify(installedIn(remotePlugin, toolsHere)) === JSON.stringify(['Claude Code', 'Codex']),
    installedIn(remotePlugin, toolsHere));
  check('and a tool that holds somebody else\u2019s server is not one of them',
    !installedIn(remotePlugin, toolsHere).includes('Cursor'));
  check('the ids come back too, for the rows a removal starts from',
    JSON.stringify(installedInIds(remotePlugin, toolsHere)) === JSON.stringify(['claude-code', 'codex']),
    installedInIds(remotePlugin, toolsHere));


  console.log('\nA plugin the tool already has');

  const asEntry = (over: Record<string, unknown>) => ({
    name: 'whatever-they-called-it', transport: 'http' as 'http' | 'sse' | 'stdio', command: null as string | null,
    args: [] as string[], env: {} as Record<string, string>, url: null as string | null,
    headers: {} as Record<string, string>, ...over,
  });

  const remoteUrl = remotePlugin.transport.kind === 'stdio' ? '' : remotePlugin.transport.url;
  check('a remote server matches on its address, under any name',
    entryMatches(remotePlugin, asEntry({ url: remoteUrl })));
  check('a trailing slash and a capital host are the same address',
    entryMatches(remotePlugin, asEntry({ url: `${remoteUrl.replace(/\/+$/, '')}/`.toUpperCase() })));
  check('and http against sse is the same server, because Codex cannot record which',
    entryMatches(remotePlugin, asEntry({ transport: 'sse', url: remoteUrl })));
  check('a different address is a different server',
    !entryMatches(remotePlugin, asEntry({ url: 'https://somewhere-else.example/mcp' })));

  const localPlugin = CATALOGUE.find((p) => p.transport.kind === 'stdio')!;
  const localT = localPlugin.transport as Extract<typeof localPlugin.transport, { kind: 'stdio' }>;
  check('a local server matches on its launcher and package, whatever version',
    entryMatches(localPlugin, asEntry({
      transport: 'stdio', command: localT.launcher, args: ['-y', `${localT.package}@9.9.9`],
    })));
  check('and a flag we do not pass does not make it a different server',
    entryMatches(localPlugin, asEntry({
      transport: 'stdio', command: localT.launcher, args: ['-y', `${localT.package}@${localT.version}`, '--their-flag'],
    })));
  check('a different package is a different server',
    !entryMatches(localPlugin, asEntry({ transport: 'stdio', command: localT.launcher, args: ['-y', 'something/else@1.0.0'] })));
  check('and a local server never matches a remote entry, or the other way round',
    !entryMatches(localPlugin, asEntry({ url: remoteUrl }))
    && !entryMatches(remotePlugin, asEntry({ transport: 'stdio', command: 'npx', args: ['-y', 'x@1'] })));

  const outsidePlan = pluginPlan(remotePlugin, null, true, true, true);
  check('a server a tool already has does NOT read as "Not installed"',
    outsidePlan.state === 'elsewhere' && STATE_WORD[outsidePlan.state] !== STATE_WORD['not-installed'],
    outsidePlan.state);
  check('and the row names the tools, and says whose it is',
    /^Installed for /.test(stateLine('elsewhere', ['Claude Code']))
    && /outside SpaleStudio/.test(stateLine('elsewhere', ['Claude Code'])),
    stateLine('elsewhere', ['Claude Code']));
  check('with nothing in SpaleStudio\u2019s own file, Remove is not offered on it',
    outsidePlan.present === false && outsidePlan.action === 'install');
  check('and with a tool holding nothing, it is plainly not installed',
    pluginPlan(remotePlugin, null, true, true, false).state === 'not-installed');

  check('one name is a name, two get "and", three get commas and an "and"',
    listWords(['A']) === 'A'
    && listWords(['A', 'B']) === 'A and B'
    && listWords(['A', 'B', 'C']) === 'A, B and C',
    [listWords(['A']), listWords(['A', 'B']), listWords(['A', 'B', 'C'])]);

  check('an installed row says where it went, by name',
    stateLine('installed', ['Claude Code', 'Codex']) === 'Installed for Claude Code and Codex',
    stateLine('installed', ['Claude Code', 'Codex']));
  check('an entry in the file that reached no tool does NOT read as "Installed"',
    stateLine('installed', []) !== 'Installed' && /no tool/i.test(stateLine('installed', [])),
    stateLine('installed', []));
  check('and every other state is still just its word',
    stateLine('not-installed', []) === STATE_WORD['not-installed']
    && stateLine('needs-key', ['Codex']) === STATE_WORD['needs-key']);

  check('the connection line is one line, and says both facts',
    !connectLine(remotePlugin).includes('\n')
    && / · /.test(connectLine(remotePlugin))
    && /runs on/i.test(connectLine(remotePlugin)),
    connectLine(remotePlugin));


  console.log('\nWhich tools an install writes');

  const rows = toolChoices(toolsHere);
  const offRows = removalChoices(remotePlugin, toolsHere);
  check('a removal starts from the tools holding OUR entry, ticked',
    offRows.length === 1 && offRows[0].chosen && offRows[0].tool === 'claude-code', offRows);
  check('and never offers a tool that never had it, which could only answer "Not there"',
    !offRows.some((r) => r.tool === 'cursor' || r.tool === 'cline'), offRows);
  check('nor one holding it under somebody else’s name, which the shell cannot find',
    !offRows.some((r) => r.tool === 'codex'), offRows);
  check('every tool found on this computer is a row, all ticked to start with',
    rows.length === 3 && rows.every((r) => r.chosen), rows);
  check('and a tool that is not on this computer is not a row',
    !rows.some((r) => r.tool === 'cline'), rows);

  const unticked = rows.map((r) => (r.tool === 'cursor' ? { ...r, chosen: false } : r));

  const chosenPlan = syncPlan(unticked, true);
  check('an unticked tool is not in the call',
    chosenPlan.kind === 'to' && JSON.stringify(chosenPlan.tools) === JSON.stringify(['claude-code', 'codex']),
    chosenPlan);
  check('and the ticked ones are, by id',
    chosenPlan.kind === 'to' && chosenPlan.tools.every((t) => typeof t === 'string' && t.length > 0));

  const everyPlan = syncPlan(unticked, false);
  check('a shell that cannot choose writes every tool, and says so rather than pretending',
    everyPlan.kind === 'every', everyPlan);

  check('nothing ticked means the button cannot be pressed',
    !canInstall(rows.map((r) => ({ ...r, chosen: false })), true));
  check('unless there is nothing to tick, when the write is to SpaleStudio’s own file',
    canInstall([], true));
  check('and a shell with no choice to make is never blocked by one',
    canInstall(rows.map((r) => ({ ...r, chosen: false })), false));

  const called: Array<{ server: string; tools: string[] }> = [];
  const fakeInstall = (choices: typeof rows, canChoose: boolean): 'to' | 'every' => {
    const plan = syncPlan(choices, canChoose);
    if (plan.kind === 'to') called.push({ server: remotePlugin.server, tools: plan.tools });
    return plan.kind;
  };
  called.length = 0;
  check('the install path calls the per-tool arm with exactly the ticked ids',
    fakeInstall(unticked, true) === 'to'
    && called.length === 1
    && JSON.stringify(called[0]) === JSON.stringify({ server: remotePlugin.server, tools: ['claude-code', 'codex'] }),
    called);
  called.length = 0;
  check('and never calls it at all when the shell cannot honour a choice',
    fakeInstall(unticked, false) === 'every' && called.length === 0, called);


  console.log('\nWhat the sheet shows before it writes');

  const installDiff = pluginPlan(keyPlugin, null, false).diff;
  check('an install has nothing to show as "before"', installDiff.before === null);
  check('and shows exactly what it would write', installDiff.after === JSON.stringify(desiredEntry(keyPlugin), null, 2));
  check('a local server shows the exact command line',
    JSON.stringify(installDiff.argv) === JSON.stringify(argvOf(keyPlugin)), installDiff.argv);
  check('which begins with the launcher and carries the pin',
    Boolean(installDiff.argv && installDiff.argv[0] === keyPlugin.transport.launcher
      && installDiff.argv.some((a) => a.includes('@'))), installDiff.argv);
  check('and says what the write does, in sentences', installDiff.writes.length >= 3, installDiff.writes);
  check('every sentence is a sentence', installDiff.writes.every((w) => /[.]$/.test(w)), installDiff.writes);

  const choosable = pluginPlan(keyPlugin, null, false, true).diff;
  const notChoosable = pluginPlan(keyPlugin, null, false, false).diff;
  check('a sheet that can choose says it writes the tools you tick',
    choosable.writes.some((w) => /tick below/i.test(w)),
    choosable.writes);
  check('and one that cannot says it writes every tool on the computer',
    notChoosable.writes.some((w) => /every MCP tool/i.test(w))
    && !notChoosable.writes.some((w) => /tick below/i.test(w)),
    notChoosable.writes);
  check('both of them still say a tool takes it for every project',
    [choosable, notChoosable].every((d) => d.writes.some((w) => /every project you open with it/i.test(w))),
    choosable.writes);

  check('the entry it would write holds a reference and not a key',
    installDiff.after!.includes(secretRef(keyPlugin.key!.name)), installDiff.after);
  check('and the reference reads back as the name of the slot',
    secretRefName(secretRef(keyPlugin.key!.name)) === keyPlugin.key!.name);

  const removeDiff = removalPlan(remotePlugin, asInstalled(remotePlugin));
  check('a removal that can choose says it takes it out of the ticked tools only',
    removeDiff.writes.some((w) => /leave ticked below/i.test(w)), removeDiff.writes);
  check('and that SpaleStudio’s own entry stays while any tool still has it',
    removeDiff.writes.some((w) => /while any tool still has it/i.test(w)), removeDiff.writes);
  check('a shell that cannot choose says it removes from every tool instead',
    removalPlan(remotePlugin, asInstalled(remotePlugin), false).writes
      .some((w) => /every MCP tool/i.test(w) && !/leave ticked/i.test(w)));
  check('a removal shows what is there and nothing as "after"',
    removeDiff.after === null && removeDiff.before !== null);
  check('and promises to leave an edited entry alone',
    removeDiff.writes.some((w) => /edited/i.test(w)), removeDiff.writes);
  check('a removal of a key plugin promises to delete the key too',
    removalPlan(keyPlugin, asInstalled(keyPlugin)).writes.some((w) => /key/i.test(w) && /delete/i.test(w)));

  const remoteDiff = pluginPlan(remotePlugin, null, true).diff;
  check('a remote server shows an address instead of a command line',
    remoteDiff.argv === null && typeof remoteDiff.url === 'string');


  console.log('\nSearch');
  check('an empty search shows everything', CATALOGUE.every((p) => matchesSearch(p, '   ')));
  check('a search matches a name', matchesSearch(CATALOGUE[0], CATALOGUE[0].name.slice(0, 4).toLowerCase()));
  check('a search that matches nothing matches nothing', !CATALOGUE.some((p) => matchesSearch(p, 'zzqqxx')));


  console.log('\nThe page');

  const paneFile = resolve(__dirname, '..', 'src/renderer/components/plugins/PluginsPane.tsx');
  const pane = readFileSync(paneFile, 'utf8');
  const removeAt = pane.indexOf('mcpRemoveFromAll');
  const deleteAt = pane.indexOf('mcpDeleteSourceServer(');
  check('the page takes the entry out of the tools BEFORE it deletes the canonical one',
    removeAt > 0 && deleteAt > 0 && removeAt < deleteAt, { removeAt, deleteAt });
  check('an install says the server is on, because a server that is off is never synced',
    /mcpSetSourceServerEnabled\(plugin\.server, true\)/.test(pane));
  check('and it syncs after it writes',
    pane.indexOf('mcpSyncTo!(plugin.server') > pane.indexOf('mcpUpsertSourceServer('));
  check('a shell with no removal arm is said out loud rather than worked around',
    /cannot remove the selected copies/.test(pane));

  check('the install path calls the per-tool arm and not the sync-all one',
    /mcpSyncTo!\(plugin\.server, plan\.tools\)/.test(pane), 'mcpSyncTo(server, plan.tools)');
  check('sync-all is only the fallback for a shell that has no per-tool arm',
    /plan\.kind === 'to'[\s\S]{0,120}mcpSyncAll\(\)/.test(pane));

  check('a missing arm is found by CALLING it, never by testing the property',
    /is not available in this build/.test(pane)
    && !/Boolean\(\s*(window\.spalestudio|api)\.mcp/.test(pane)
    && !/if \(api\.mcpRemoveFromAll\)/.test(pane),
    'the bridge is a Proxy; property presence proves nothing');

  const footnote = /<footer className="plg-foot">([\s\S]*?)<\/footer>/.exec(pane)?.[1] ?? '';
  const footText = footnote.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
  check('the footnote is one sentence', Boolean(footText) && footText.split('. ').length === 1, footText);
  check('and it is short', footText.length > 0 && footText.length <= 160, footText.length);
  check('the "Found on this computer" sentence is gone — that lives in the install flow',
    !/Found on this computer/.test(pane));

  const cardFile = resolve(__dirname, '..', 'src/renderer/components/plugins/PluginCard.tsx');
  const card = readFileSync(cardFile, 'utf8');
  check('a row is one control, not a toolbar of three',
    (card.match(/<button/g) ?? []).length === 1, card.match(/<button/g));
  check('and it draws the vendor logo where there is one, the house mark where there is not',
    /PluginGlyph/.test(card) && /logo=\{plugin\.logo\}/.test(card) && /mark=\{plugin\.mark\}/.test(card));

  const sheetFile = resolve(__dirname, '..', 'src/renderer/components/plugins/PluginInstallSheet.tsx');
  const sheet = readFileSync(sheetFile, 'utf8');
  check('the sheet still says SpaleStudio does not run the command',
    /SpaleStudio does not run it/.test(sheet));
  check('the sheet draws every detected tool with its own product mark',
    /OpenMark/.test(sheet) && /toolChoices\(tools,/.test(sheet));
  check('the tick boxes are dead on a shell that cannot honour them',
    /disabled=\{!canChoose \|\| busy \|\| c.disabled\}/.test(sheet));
  check('a removal offers the same chooser, starting from where it actually is',
    /removalChoices\(plugin, tools\)/.test(sheet) && /Remove it from/.test(sheet));
  check('the page removes only the requested tool ids',
    /const requested = canChoose \? chosenTools : held/.test(pane)
    && /mcpRemoveFrom!\(plugin\.server, requested\)/.test(pane));
  check('a missing selected-removal arm never broadens to all tools',
    !/NOT_IN_BUILD\.test[\s\S]{0,160}mcpRemoveFromAll!/.test(pane));
  check('a plugin a tool already has is named as managed where it is',
    /managed there/.test(pane) && /SpaleStudio did not write/.test(pane));
  check('source and key cleanup require successful removal and fresh empty readable configs',
    /!removalFailed && !unreadable && remaining.length === 0/.test(pane)
    && /if \(canCleanUp\) \{[\s\S]{0,220}spaleSettingsDeleteKey/.test(pane));


  console.log('\nThe shell');

  const shell = resolve(__dirname, '..', 'src-tauri', 'src');
  if (!existsSync(shell)) {
    console.log('SKIP  the shell repository is not beside this one — the Rust half was not checked');
  } else {
    const mcp = readFileSync(join(shell, 'mcp.rs'), 'utf8');
    const main = readFileSync(join(shell, 'main.rs'), 'utf8');
    const secrets = readFileSync(join(shell, 'secrets.rs'), 'utf8');

    check('the removal exists', /pub fn mcp_remove_from_all\(name: String\)/.test(mcp));
    check('the bridge answers to the name the renderer calls',
      /"mcpRemoveFromAll" => mcp::mcp_remove_from_all\(/.test(main));
    check('it removes only an entry that still compares as ours',
      /fn remove_from_tool[\s\S]{0,3000}receipt_matches/.test(mcp));
    check('and it backs the config up before it touches it',
      /fn remove_from_tool[\s\S]{0,2400}back_up\(&tool\.path\)[\s\S]{0,200}delete_from_file/.test(mcp));
    check('with nothing to compare against, it removes nothing',
      /nothing here can tell whether that entry is ours/.test(mcp));
    check('every tool gets its own answer', /"removed": removed/.test(mcp) && /"skippedReason"/.test(mcp));

    check('a reference may only name its own server\u2019s slot',
      /fn own_slot\(server: &str\)/.test(mcp)
      && /if name != slot \{[\s\S]{0,400}return Err\(name\);/.test(mcp),
      'resolve_with must refuse a reference that is not pluginKey:<this server>');
    check('and a server it refuses is skipped and named, not written out raw',
      /fn payload_for/.test(mcp) && /needs_key\.push\(name\.clone\(\)\)/.test(mcp));
    check('with the tests that stand behind it',
      /fn a_reference_to_any_slot_but_this_server_s_own_never_resolves/.test(mcp)
      && /fn a_server_referencing_a_slot_that_is_not_its_own_is_left_out_of_the_sync/.test(mcp));

    check('a tool\u2019s key values are blanked when there is nothing to compare them against',
      /fn blank_secret_values/.test(mcp)
      && /None => servers\.values_mut\(\)\.for_each\(blank_secret_values\)/.test(mcp),
      'mcp_read_all must fail closed on an unreadable canonical file');
    check('including a server the canonical file no longer has, preserving only reviewed nonsecret setup',
      /fn redact_like_canonical[\s\S]{0,400}approved_setup_env[\s\S]{0,200}blank_secret_values\(entry\);[\s\S]{0,180}env\.extend\(setup\)[\s\S]{0,160}let Some\(canon\) = canonical\.get\(name\) else \{ continue \}/.test(mcp)
      && /fn plugin_setup_discovery_preserves_only_bound_nonsecret_values/.test(mcp));
    check('with the test that stands behind it',
      /fn with_nothing_to_compare_against_a_key_is_blanked_rather_than_handed_back/.test(mcp));

    check('a key is swapped in only as a tool config is written',
      /fn resolve_secrets/.test(mcp) && /resolve_secrets\(&?\w+, entry\)/.test(mcp));
    check('a server whose key is missing is skipped rather than written with the reference',
      /needs_key\.push\(name\.clone\(\)\)/.test(mcp));
    check('and a substituted key is masked before the renderer can see it',
      /fn redact_like_canonical/.test(mcp) && /redact_like_canonical\(&mut servers, \&?\w+\)/.test(mcp));
    check('the secret store still has no way to read a value back',
      !/"spaleSettingsGetKey"|secrets::value_of\s*\(\s*S\(/.test(main));
    check('the plugin key namespace is checked, not trusted',
      /fn known_plugin_key/.test(secrets) && /is_ascii_lowercase/.test(secrets));
    check('and the tests that stand behind the removal exist',
      /fn client_specific_edits_invalidate_ownership/.test(mcp)
      && /fn external_equal_entry_is_not_adopted_overwritten_or_removed/.test(mcp));

    check('the per-tool install arm exists', /pub fn mcp_sync_to\(name: String, tool_ids: Vec<String>\)/.test(mcp));
    check('the bridge answers to the name the renderer calls',
      /"mcpSyncTo" => mcp::mcp_sync_to\(/.test(main));
    check('it writes only the tools it was asked for',
      /tool_ids[\s\S]{0,200}tool_by_id\(id\)/.test(mcp));
    check('a tool id it does not know is one bad line, not a refused install',
      /Not a tool this computer knows/.test(mcp));
    check('a server that is turned off is refused rather than quietly written',
      /is turned off, and a server that is off is never written out/.test(mcp));
    check('and it backs each config up before it touches it, through the same writer as sync-all',
      /fn write_into\(tool: &Tool/.test(mcp) && /write_tool\(tool, payload\)/.test(mcp));
    check('the per-tool removal arm exists, over the same guard as remove-from-all',
      /pub fn mcp_remove_from\(name: String, tool_ids: Vec<String>\)/.test(mcp)
      && /fn remove_from\(name: String, only: Option<Vec<String>>\)/.test(mcp));
    check('and the bridge answers to the name the renderer calls',
      /"mcpRemoveFrom" => mcp::mcp_remove_from\(/.test(main));
    check('the tests that stand behind the per-tool choice exist',
      /fn a_tool_that_was_not_chosen_is_not_touched_at_all/.test(mcp)
      && /fn only_the_one_server_lands_and_the_rest_of_the_file_survives/.test(mcp)
      && /fn a_server_whose_key_is_missing_says_so_instead_of_writing_the_reference/.test(mcp)
      && /fn a_removal_leaves_a_tool_that_was_not_chosen_holding_its_copy/.test(mcp));
  }

  console.log(failures === 0 ? '\nAll plugin checks passed.' : `\n${failures} check(s) failed.`);
  process.exit(failures === 0 ? 0 : 1);
}

void main();
