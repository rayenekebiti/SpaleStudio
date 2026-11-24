import { readFileSync } from 'node:fs';
import { join } from 'node:path';

async function main() {
  const {
    CLI_NAME_MAX, cliDisplayName, isCliRenamed, liveCliNames, renamePatch,
  } = await import('../src/shared/cli-names');
  const {
    AGENT_BIN, AGENT_CLIS, AGENT_CMD, agentDisplayName, agentSessionTitle,
    getAgentCli, setAgentCliNameOverrides,
  } = await import('../src/shared/agent-clis');
  const { mergeSettings } = await import('../src/shared/settings-migration');
  const { setupCatalog } = await import('../src/shared/setup-plan');

  let failures = 0;
  function check(name: string, ok: boolean, detail?: unknown): void {
    if (ok) { console.log(`PASS  ${name}`); return; }
    failures++;
    console.log(`FAIL  ${name}${detail === undefined ? '' : `\n      got: ${JSON.stringify(detail)}`}`);
  }

  type Settings = { cliNames?: Record<string, string> };
  const write = (current: Settings, patch: Settings): Settings =>
    mergeSettings(current as never, patch as never) as unknown as Settings;
  const disk = (s: Settings): Settings => JSON.parse(JSON.stringify(s));

  {
    const patch = renamePatch('claude', 'Claude (work)');
    check('a rename is one key under cliNames',
      Object.keys(patch).join() === 'cliNames' && Object.keys(patch.cliNames).join() === 'claude', patch);
    const saved = disk(write({}, patch));
    check('and it comes back off disk unchanged', cliDisplayName('claude', saved.cliNames) === 'Claude (work)', saved);
    check('the entry reads as renamed', isCliRenamed('claude', saved.cliNames));

    const both = disk(write(saved, renamePatch('codex', 'Codex (review)')));
    check('naming a second CLI leaves the first alone',
      cliDisplayName('claude', both.cliNames) === 'Claude (work)'
      && cliDisplayName('codex', both.cliNames) === 'Codex (review)', both);

    const stale = disk(write(both, { cliNames: { claude: 'Claude (home)' } }));
    check('and a later rename of the first leaves the second alone',
      cliDisplayName('codex', stale.cliNames) === 'Codex (review)', stale);
  }

  {
    const named = disk(write({}, renamePatch('claude', 'Claude (work)')));
    const cleared = disk(write(named, renamePatch('claude', '')));
    check('clearing the field puts the catalogue name back',
      cliDisplayName('claude', cleared.cliNames) === 'Claude', cleared);
    check('and it is not renamed any more', !isCliRenamed('claude', cleared.cliNames));
    check('the clearing is WRITTEN, not left out',
      cleared.cliNames !== undefined && 'claude' in cleared.cliNames && cleared.cliNames.claude === '', cleared);
    check('spaces alone are not a name either',
      cliDisplayName('claude', disk(write(named, renamePatch('claude', '   '))).cliNames) === 'Claude');
    check('typing the catalogue name back in is a reset, not a rename',
      renamePatch('claude', 'Claude').cliNames.claude === '');
    check('a name is capped rather than refused',
      renamePatch('claude', 'x'.repeat(200)).cliNames.claude.length === CLI_NAME_MAX);
  }

  {
    check('nothing set is the catalogue name', cliDisplayName('opencode', {}) === 'OpenCode');
    check('a null map is the catalogue name', cliDisplayName('opencode', null) === 'OpenCode');
    check('an entry the catalogue does not know falls back to what it was given',
      cliDisplayName('custom:1', {}, 'npm run dev') === 'npm run dev');
    check('and to its own id when it was given nothing', cliDisplayName('custom:1', {}) === 'custom:1');
    check('a named command is called its name, not its command line',
      cliDisplayName('custom:1', { 'custom:1': 'dev server' }, 'npm run dev') === 'dev server');
    check('a command with a name IS renamed, having no catalogue name to match',
      isCliRenamed('custom:1', { 'custom:1': 'dev server' }));
    check('blanks are dropped on the way to the non-reactive readers',
      JSON.stringify(liveCliNames({ claude: 'Work', codex: '', kimi: undefined })) === '{"claude":"Work"}');
  }

  {
    const before = {
      ids: AGENT_CLIS.map((c) => c.id).join(),
      bins: JSON.stringify(AGENT_BIN),
      cmds: JSON.stringify(AGENT_CMD),
      setup: setupCatalog('win32').map((i) => i.id).join(),
    };
    setAgentCliNameOverrides({ claude: 'Claude (work)', codex: 'Codex (review)' });
    check('the catalogue ids are untouched by a rename', AGENT_CLIS.map((c) => c.id).join() === before.ids);
    check('the binary map is untouched', JSON.stringify(AGENT_BIN) === before.bins);
    check('the launch map is untouched', JSON.stringify(AGENT_CMD) === before.cmds);
    check('the setup wizard still knows its items by id', setupCatalog('win32').map((i) => i.id).join() === before.setup);
    check('and getAgentCli still answers on the id', getAgentCli('claude')?.bin === 'claude');

    check('a toast or a session label says the new name', agentDisplayName('claude') === 'Claude (work)');
    check('and a session TITLE is built from it', agentSessionTitle('claude') === 'Claude (work) Agent');
    check('a CLI nobody renamed is still itself', agentDisplayName('opencode') === 'OpenCode');
    check('an unknown id still has an answer', agentDisplayName('nope') === 'Agent' && agentSessionTitle(null) === 'AI Agent');

    setAgentCliNameOverrides({ claude: '   ' });
    check('a blank pushed in is not a name', agentDisplayName('claude') === 'Claude');
    setAgentCliNameOverrides({});
    check('clearing the overrides restores every catalogue name',
      agentDisplayName('claude') === 'Claude' && agentSessionTitle('kimi') === 'Kimi Agent');
  }

  {
    const read = (...parts: string[]) => readFileSync(join(__dirname, '..', ...parts), 'utf8');

    const clis = read('src', 'shared', 'agent-clis.ts');
    check('the catalogue stays dependency-free — the names are pushed in, not read out',
      clis.includes('setAgentCliNameOverrides') && !/^import .*zustand/m.test(clis) && !clis.includes("from '../renderer"));
    check('and every non-reactive reader goes through one function',
      /export function agentDisplayName[\s\S]{0,120}?agentCliName\(id\)/.test(clis)
      && /export function agentSessionTitle[\s\S]{0,160}?agentCliName\(id\)/.test(clis));

    const alloc = read('src', 'renderer', 'components', 'workspace', 'AgentAllocator.tsx');
    check('the SpaleSpace roster shows the name and offers the rename',
      alloc.includes('<CliName id={agent.id}') && alloc.includes('cliDisplayName(agent.id, names)'));
    check('so does a command of the person’s own', alloc.includes('<CliName id={row.id}'));
    check('and the map is read once, not once per row',
      (alloc.match(/useCliNames\(\)/g) ?? []).length === 1, (alloc.match(/useCliNames\(\)/g) ?? []).length);

    const wizard = read('src', 'renderer', 'components', 'workspace', 'WorkspaceSetupWizard.tsx');
    check('the tiles, the stage and the launch sentence all read the same one name',
      wizard.includes('cliDisplayName(cli.id, names)') && !wizard.includes('label: cli.name'));


    const swarm = read('src', 'renderer', 'components', 'swarm', 'AgentSlotRow.tsx');
    check('the swarm roster labels the CLI by its name',
      swarm.includes('cliDisplayName(slot.agentType, names)') && !swarm.includes('{cli?.name ?? slot.agentType}'));
    check('and the CLI menu searches the given name as well as the catalogue one',
      /cliDisplayName\(c\.id, names\)\.toLowerCase\(\)\.includes\(needle\)/.test(swarm));

    const handoff = read('src', 'renderer', 'components', 'terminal', 'menu', 'handoff-engine.ts');
    check('the handoff menu keeps a second name table, and the person’s name beats both',
      handoff.includes('HANDOFF_AGENTS') && /export function agentLabel[\s\S]{0,300}?agentCliName\(norm\)/.test(handoff));
    const menu = read('src', 'renderer', 'components', 'terminal', 'menu', 'TerminalMenu.tsx');
    check('and the menu draws that label rather than the table field',
      menu.includes('agentLabel(a.id)') && !menu.includes('{a.name}</span>'));

    const rename = read('src', 'renderer', 'components', 'agents', 'CliName.tsx');
    check('the rename action is quiet text, not a capsule',
      rename.includes('className="cli-rename"') && rename.includes('Rename') && !rename.includes('pill'));
    check('Enter keeps it and Escape leaves it',
      rename.includes("e.key === 'Enter'") && rename.includes("e.key === 'Escape'"));
    check('and a double-click on the name starts it, the way a file is renamed',
      rename.includes('onDoubleClick={editable'));
    const css = read('src', 'renderer', 'styles', 'components.css');
    check('the action is invisible until its row is hovered or focused',
      /\.cli-rename \{[^}]*opacity: 0;/.test(css) && /\.cli-rename:focus-visible \{[^}]*opacity: 1;/.test(css));
  }

  console.log(failures === 0 ? '\nAll CLI name checks passed.' : `\n${failures} CLI name check(s) FAILED.`);
  process.exit(failures === 0 ? 0 : 1);
}

void main();
