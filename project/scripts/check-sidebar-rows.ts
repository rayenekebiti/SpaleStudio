import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { OpenEntry } from '../src/renderer/stores/open-workspaces-store';

async function main() {
const {
  focusTarget, focusedRowKey, landingAfterRowGone, rowForTool,
  rowHoldsCurrentGrid, rowIsElsewhere, sidebarRows, toolDestination, toolListedHere,
  workspaceRowKey,
} = await import('../src/renderer/stores/sidebar-rows');

let failures = 0;
function check(name: string, ok: boolean, detail?: unknown): void {
  if (ok) { console.log(`PASS  ${name}`); return; }
  failures++;
  console.log(`FAIL  ${name}${detail === undefined ? '' : `\n      got: ${JSON.stringify(detail)}`}`);
}


const grid =(key: string, workspaceId: string, workspaceName: string, extra: Partial<OpenEntry> = {}): OpenEntry => ({
  key, kind: 'terminals', name: workspaceName, workspaceId, workspaceName, contents: ['terminals'], renamed: false, ...extra,
});
const swarm = (key: string, extra: Partial<OpenEntry> = {}): OpenEntry => ({
  key, kind: 'swarm', name: 'SpaleSwarm', contents: ['swarm'], renamed: false, ...extra,
});

const A = { id: 'ws-a', name: 'SpaleStudio' };
const B = { id: 'ws-b', name: 'youtube shit' };
const keys = (rows: ReturnType<typeof sidebarRows>) => rows.map((r) => r.key);

{
  const rows = sidebarRows([swarm('e-swarm')], [A, B]);
  check('two saved workspaces and an open tool row are three rows', rows.length === 3, keys(rows));
  check('saved workspaces come first, in the project order, then the open rows',
    keys(rows).join(',') === `${workspaceRowKey(A.id)},${workspaceRowKey(B.id)},e-swarm`, keys(rows));
  check('a saved workspace nobody opened is quiet (no entry behind it)',
    rows[0].entryKey === null && rows[1].entryKey === null, rows.slice(0, 2));
  check('a quiet row carries the saved name and the terminals kind',
    rows[0].name === 'SpaleStudio' && rows[0].kind === 'terminals' && rows[0].workspaceId === A.id, rows[0]);
  check('the tool row is its own row, live', rows[2].entryKey === 'e-swarm' && rows[2].kind === 'swarm', rows[2]);

  const none = sidebarRows([], [A, B]);
  check('nothing open still lists every saved workspace', none.length === 2 && none.every((r) => r.entryKey === null), none);
  check('and nothing open with nothing saved is an empty list, not a placeholder row', sidebarRows([], []).length === 0);
}

{
  const opened = sidebarRows([grid('e1', A.id, A.name)], [A, B]);
  check('opening a saved workspace turns its row live', opened[0].entryKey === 'e1' && opened[0].key === workspaceRowKey(A.id), opened[0]);
  check('the row key is the same open or closed', opened[0].key === sidebarRows([], [A, B])[0].key);
  check('the other saved workspace stays quiet beside it', opened[1].entryKey === null && opened[1].workspaceId === B.id, opened[1]);
  check('the live row is not listed a second time', opened.length === 2, keys(opened));

  const closed = sidebarRows([], [A, B]);
  check('closing the row keeps the saved workspace listed', closed.some((r) => r.workspaceId === A.id && r.entryKey === null), keys(closed));

  const deleted = sidebarRows([], [B]);
  check('deleting the saved workspace removes its row', !deleted.some((r) => r.workspaceId === A.id) && deleted.length === 1, keys(deleted));

  const deletedWhileOpen = sidebarRows([grid('e1', A.id, A.name)], [B]);
  check('a live grid whose record is gone is listed by its entry, after the saved ones, until the store closes it',
    keys(deletedWhileOpen).join(',') === `${workspaceRowKey(B.id)},e1` && deletedWhileOpen[1].entryKey === 'e1', keys(deletedWhileOpen));
}

{
  const renamedA = { id: A.id, name: 'Renamed in the manager' };
  const follows = sidebarRows([grid('e1', A.id, A.name)], [renamedA, B]);
  check('an unrenamed live row follows the saved workspace name', follows[0].name === 'Renamed in the manager', follows[0]);

  const typed = sidebarRows([grid('e1', A.id, renamedA.name, { name: 'Mine', renamed: true })], [renamedA, B]);
  check('a row the user renamed keeps its name while the saved name stays put', typed[0].name === 'Mine' && typed[0].renamed, typed[0]);

  const typedThenMoved = sidebarRows([grid('e1', A.id, A.name, { name: 'Mine', renamed: true })], [renamedA, B]);
  check('a renamed row follows a saved name that moved since it last saw it (as the current row does)',
    typedThenMoved[0].name === 'Renamed in the manager', typedThenMoved[0]);

  const blankTyped = sidebarRows([grid('e1', A.id, A.name, { name: '   ', renamed: true })], [A, B]);
  check('a renamed flag with nothing typed falls back to the saved name', blankTyped[0].name === A.name, blankTyped[0]);

  const swarmWithGrid = sidebarRows([swarm('e2', { contents: ['swarm', 'terminals'], workspaceId: A.id, workspaceName: A.name })], [A]);
  check('a swarm row that adopted the grid is the workspace row but keeps the swarm name',
    swarmWithGrid.length === 1 && swarmWithGrid[0].key === workspaceRowKey(A.id) && swarmWithGrid[0].kind === 'swarm' && swarmWithGrid[0].name === 'SpaleSwarm',
    swarmWithGrid[0]);
}

{
  const rows = sidebarRows([swarm('e-swarm'), grid('e1', A.id, A.name), swarm('e-swarm-2')], [B, A]);
  check('saved workspaces keep the project order even when one is open',
    keys(rows).join(',') === `${workspaceRowKey(B.id)},${workspaceRowKey(A.id)},e-swarm,e-swarm-2`, keys(rows));

  const foreign = sidebarRows([grid('e9', 'ws-elsewhere', 'Other project')], [A]);
  check('a live grid from outside the saved list is listed by its entry key, after the saved ones',
    keys(foreign).join(',') === `${workspaceRowKey(A.id)},e9`, keys(foreign));

  const dupSaved = sidebarRows([], [A, A, B]);
  check('a saved id listed twice makes one row', dupSaved.length === 2, keys(dupSaved));
}

{
  const entries = [grid('e1', A.id, A.name), swarm('e-swarm')];
  const rows = sidebarRows(entries, [A, B]);
  const quiet = rows.filter((r) => r.entryKey === null);
  check('a quiet row has no entry, so exportRows (the entries) never carries it',
    quiet.length === 1 && !entries.some((e) => e.key === quiet[0].key || e.workspaceId === quiet[0].workspaceId), quiet);
  check('every live row maps back to exactly one entry',
    rows.filter((r) => r.entryKey).every((r) => entries.filter((e) => e.key === r.entryKey).length === 1), rows);
}

{
  const { swarmClosePrompt, terminalClosePrompt, closeViewLabel } =
    await import('../src/renderer/components/layout/close-view');

  check('a swarm with nothing running closes without a question', swarmClosePrompt(0) === null);
  check('and a negative count is not a question either', swarmClosePrompt(-1) === null);
  const one = swarmClosePrompt(1);
  check('one live agent is one agent, not "1 agents"',
    !!one && one.body.includes('Stop 1 agent and') && one.confirmLabel === 'Stop and close', one);
  const three = swarmClosePrompt(3);
  check('three are three', !!three && three.body.includes('Stop 3 agents and'), three);
  check('and the question says the swarm is kept, because closing is not deleting',
    !!three && three.body.includes('The swarm is kept'), three);

  check('a terminal with nothing in it closes without a question', terminalClosePrompt('bash', false) === null);
  const busy = terminalClosePrompt('npm run dev', true);
  check('one with something running says what closing it ends',
    !!busy && busy.body.includes('npm run dev') && busy.body.includes('ends it'), busy);
  const maybe = terminalClosePrompt('shell', null);
  check('and "cannot tell" asks rather than assumes', !!maybe && maybe.body.includes('may still'), maybe);
  check('a terminal with no name still reads as a sentence',
    terminalClosePrompt('   ', true)?.body.startsWith('Something is still running in This terminal') === true);

  check('the × says what it closes', closeViewLabel('SpaleSwarm') === 'Close SpaleSwarm');
  check('and never says "Close " with nothing after it', closeViewLabel('  ') === 'Close this');

  const sidebar = readFileSync(join(__dirname, '..', 'src', 'renderer', 'components', 'layout', 'Sidebar.tsx'), 'utf8');
  const overlay = readFileSync(join(__dirname, '..', 'src', 'renderer', 'components', 'layout', 'DestinationOverlay.tsx'), 'utf8');
  check('the row close and the line close ask with the same sentence',
    (sidebar.match(/swarmClosePrompt\(/g) ?? []).length >= 2 && !sidebar.includes("'Close swarm',"),
    (sidebar.match(/swarmClosePrompt\(/g) ?? []).length);
  check('a line carries its own × and answers Delete as well',
    sidebar.includes('sb-sub-close') && sidebar.includes("e.key !== 'Delete' && e.key !== 'Backspace'"));
  check('the × is a drawn mark, not a letter and not an icon-set cross',
    sidebar.includes('<CloseMark />') && /const CloseMark[\s\S]{0,400}?viewBox="0 0 24 24"/.test(sidebar));
  check('it sits beside the line, never inside its button',
    sidebar.includes("sb-sub-row${it.browser ? ") && sidebar.includes('{it.browser && <SidebarBrowserTabs browser={it.browser} />}'));

  const items = readFileSync(join(__dirname, '..', 'src', 'renderer', 'components', 'layout', 'open-items.ts'), 'utf8');
  const closable: Array<[string, string]> = [
    ["closes: { what: 'tool', kind: k }", 'a docked tool panel'],
    ["closes: { what: 'terminal', sessionId: s.id, pid: s.pid }", 'a terminal in the grid'],
    ["closes: { what: 'right-panel' as const, scope, view: 'browser' as const }", 'the Browser panel without discarding its tabs'],
  ];
  for (const [what, why] of closable) check(`closable: ${why}`, items.includes(what));
  const threadFrom = items.indexOf('for (const th of input.threads)');
  const threadTo = items.indexOf('for (const window of entry.toolWindows');
  const threadBlock = threadFrom >= 0 && threadTo > threadFrom ? items.slice(threadFrom, threadTo) : '';
  check('not closable: a swarm agent thread', threadBlock.length > 0 && !threadBlock.includes('closes:'), threadBlock.length);

  const store = readFileSync(join(__dirname, '..', 'src', 'renderer', 'stores', 'open-workspaces-store.ts'), 'utf8');
  check('the store still removes a view by kind, which is how it is put back',
    /noteClosed: \(kind(?:, entryKey)?\)/.test(store) && store.includes('morphActive'));
  check('and the sidebar says so itself, for a floated panel with no tab left to remove',
    sidebar.includes('noteClosed(target.kind, entry?.key)'));
  const surfacesPath = join(__dirname, '..', 'src', 'renderer', 'lib', 'surfaces.ts');
  const surfaces = existsSync(surfacesPath) ? readFileSync(surfacesPath, 'utf8') : '';
  check('the surface table exists (lib/surfaces.ts)', surfaces.length > 0, surfacesPath);
  for (const kind of ['board', 'memory']) {
    check(`the surface table can put ${kind} back`, surfaces.includes(`morphActive('${kind}')`));
  }
  check('the surface table can start a swarm',
    surfaces.includes("morphActive('swarm')") || surfaces.includes('createSwarmWorkspace()'));
  check('and no longer offers the emulator as a surface', !surfaces.includes("morphActive('emulator')"));
}

{
  const file = (...p: string[]) => readFileSync(join(__dirname, '..', 'src', ...p), 'utf8');
  const store = file('renderer', 'stores', 'open-workspaces-store.ts');
  const dock = file('renderer', 'stores', 'dock-store.ts');
  const factory = file('renderer', 'components', 'dock', 'panel-factory.tsx');
  const marks = file('renderer', 'components', 'layout', 'home-marks.tsx');
  const sidebar = file('renderer', 'components', 'layout', 'Sidebar.tsx');
  const overlay = file('renderer', 'components', 'layout', 'DestinationOverlay.tsx');
  const navMenu = file('renderer', 'components', 'layout', 'NavigateMenu.tsx');
  const places = file('renderer', 'components', 'layout', 'places.ts');

  interface Destination {
    kind: string;
    label: string;
    tabTitle: string;
    tab: string;
    panel: string;
    toggle: string;
  }
  const DESTINATIONS: Destination[] = [
    { kind: 'dashboard', label: 'Dashboard', tabTitle: 'Dashboard', tab: 'dock_spale_dashboard', panel: 'spale-dashboard', toggle: 'toggleDashboard' },
    { kind: 'routines', label: 'Spale Buds', tabTitle: 'Spale Buds', tab: 'dock_spale_routines', panel: 'spale-routines', toggle: 'toggleRoutines' },
    { kind: 'plugins', label: 'Plugins', tabTitle: 'Plugins', tab: 'dock_spale_plugins', panel: 'spale-plugins', toggle: 'togglePlugins' },
    { kind: 'skills', label: 'Addons', tabTitle: 'Addons', tab: 'dock_spale_skills', panel: 'spale-skills', toggle: 'toggleSkills' },
  ];

  for (const d of DESTINATIONS) {
    check(`${d.kind}: it is an OpenKind`, new RegExp(`'${d.kind}'`).test(store.slice(0, store.indexOf('export interface OpenEntry'))));
    check(`${d.kind}: TOOL_KINDS does NOT list it — no workspace row can hold it`,
      /export const TOOL_KINDS[\s\S]*?\];/.exec(store)?.[0]?.includes(`'${d.kind}'`) === false);
    check(`${d.kind}: DESTINATION_ROW_KINDS names it, so old snapshots are stripped`,
      /export const DESTINATION_ROW_KINDS[\s\S]*?\]\);/.exec(store)?.[0]?.includes(`'${d.kind}'`) === true);
    check(`${d.kind}: TOOL_TAB points at ${d.tab}`, store.includes(`${d.kind}: '${d.tab}'`));
    check(`${d.kind}: KIND_LABEL calls it "${d.label}"`, store.includes(`${d.kind}: '${d.label}'`));
    check(`${d.kind}: fronting a row can open it (the toggle is in the store's own table)`,
      store.includes(`${d.kind}: dock.${d.toggle}`) || store.includes(`${d.kind}: (dock as unknown as { ${d.toggle}?: () => void }).${d.toggle}`));

    check(`${d.kind}: the dock declares and implements ${d.toggle}`,
      dock.includes(`${d.toggle}: () => void;`) && dock.includes(`${d.toggle}: () => {`));
    check(`${d.kind}: its toggle opens ${d.tab} as the ${d.panel} panel, named "${d.tabTitle}"`,
      dock.includes(`addDockTab('${d.tab}', '${d.tabTitle}', '${d.panel}')`));
    check(`${d.kind}: an open one is brought forward rather than closed`,
      new RegExp(`${d.toggle}: \\(\\) => \\{[\\s\\S]{0,400}?activateTab\\('${d.tab}'\\)`).test(dock)
      && !new RegExp(`${d.toggle}: \\(\\) => \\{[\\s\\S]{0,400}?removeTab\\('${d.tab}'\\)`).test(dock));
    check(`${d.kind}: DockPanelType carries '${d.panel}'`,
      /export type DockPanelType =[^;]*;/.exec(dock)?.[0]?.includes(`'${d.panel}'`) === true);

    check(`${d.kind}: the factory has a title and a case for '${d.panel}'`,
      factory.includes(`'${d.panel}': '${d.tabTitle}'`) && factory.includes(`case '${d.panel}':`));

    check(`${d.kind}: home-marks draws it, so the row and any card share one drawing`,
      new RegExp(`^  ${d.kind}: \\(`, 'm').test(marks));
    check(`${d.kind}: MarkKind admits it`, /export type MarkKind =[\s\S]*?;/.exec(marks)?.[0]?.includes(`'${d.kind}'`) === true);

    if (d.kind === 'routines') {
      check(`${d.kind}: the sidebar has ONE way to it, the heading of its own section, and no second row among the destinations`,
        !/\{ kind: 'routines',/.test(sidebar) && /<SidebarBots /.test(sidebar)
        && /const openPage = showNewBud;/.test(file('renderer', 'components', 'bots', 'SidebarBots.tsx'))
        && /const page = \(\): void => useDestinationStore\.getState\(\)\.show\('routines'\);/.test(file('renderer', 'components', 'bots', 'buds-view.ts')));
    } else {
      check(`${d.kind}: the sidebar has a row for it, named by kind`,
        new RegExp(`\\{ kind: '${d.kind}', label: '${d.label}', mark: '${d.kind}' \\}`).test(sidebar));
    }
    check(`${d.kind}: pressing it toggles the overlay, not a dock tab`,
      sidebar.includes('useDestinationStore.getState().show(d.kind as DestinationKind)')
      && !new RegExp(`\\.${d.toggle}\\(\\)`).test(sidebar));
    check(`${d.kind}: the overlay renders it`,
      overlay.includes(`open === '${d.kind}'`) || overlay.includes(`case '${d.kind}': return <`));
    check(`${d.kind}: places.ts can say it is the place on screen`,
      places.includes(`on('${d.tab}')`) && places.includes(`return '${d.kind}'`));

    check(`${d.kind}: the Navigate menu does not offer it a second time`,
      !navMenu.includes(`.${d.toggle}()`) && !navMenu.includes(`'${d.label}'`));
  }

  check('the section heading is still "Workspaces", not a mode switch',
    sidebar.includes('<span className="sb-head-label">Workspaces</span>'));
  const navAt = sidebar.indexOf('<nav className="sb-nav"');
  const headAt = sidebar.indexOf('<span className="sb-head-label">Workspaces</span>');
  check('the destinations sit ABOVE that heading', navAt >= 0 && headAt > navAt, { navAt, headAt });
  check('and are cut off from the workspaces by the sidebar rule',
    /<\/nav>\s*<div className="sb-rule"/.test(sidebar));

  check('Settings opens from the sidebar footer',
    file('renderer', 'components', 'layout', 'SidebarFooter.tsx').includes('openSettings()'));
  check('and no longer from the Navigate menu', !navMenu.includes('openSettings'));

  const destinationRow: OpenEntry = {
    key: 'e-dash', kind: 'dashboard', name: 'Dashboard', contents: ['dashboard'], renamed: false,
  };
  const withDestination = sidebarRows([destinationRow, grid('e1', A.id, A.name)], [A]);
  check('a destination row is listed after the saved workspaces, by its own key',
    keys(withDestination).join(',') === `${workspaceRowKey(A.id)},e-dash`, keys(withDestination));
  check('and it is not a saved workspace',
    withDestination[1].workspaceId === undefined && withDestination[1].entryKey === 'e-dash', withDestination[1]);
}

{
  const wsA: OpenEntry = { key: 'e-grid', kind: 'terminals', name: 'SpaleStudio', workspaceId: A.id, workspaceName: A.name, contents: ['terminals'], renamed: false };
  const toolRow: OpenEntry = { key: 'e-dash', kind: 'dashboard', name: 'Dashboard', contents: ['dashboard', 'memory'], renamed: false };
  const base = { front: null, visibleTools: [], gridOnScreen: false, activeTerminalId: null } as const;

  check('the tool last pointed at is the focused one, even beside another on screen',
    JSON.stringify(focusTarget({ ...base, front: { tool: 'memory' }, visibleTools: ['swarm', 'memory'] })) === '{"what":"tool","kind":"memory"}');
  check('and the terminal last pointed at beats the grid\'s own active one',
    JSON.stringify(focusTarget({ ...base, front: { sessionId: 't2' }, gridOnScreen: true, activeTerminalId: 't1' })) === '{"what":"terminal","sessionId":"t2"}');

  check('a tool that is no longer on screen stops being focused',
    focusTarget({ ...base, front: { tool: 'memory' }, visibleTools: ['swarm'] }).what === 'tool'
    && (focusTarget({ ...base, front: { tool: 'memory' }, visibleTools: ['swarm'] }) as { kind: string }).kind === 'swarm');
  check('a terminal behind a maximised tool stops being focused',
    JSON.stringify(focusTarget({ ...base, front: { sessionId: 't2' }, visibleTools: ['skills'], gridOnScreen: false })) === '{"what":"tool","kind":"skills"}');

  check('a tool with the dock to itself is what is on screen',
    JSON.stringify(focusTarget({ ...base, visibleTools: ['swarm'], gridOnScreen: false, activeTerminalId: 't1' })) === '{"what":"tool","kind":"swarm"}');
  check('but beside the grid, the grid is where the typing goes',
    JSON.stringify(focusTarget({ ...base, visibleTools: ['swarm'], gridOnScreen: true, activeTerminalId: 't1' })) === '{"what":"terminal","sessionId":"t1"}');
  check('an empty grid beside a tool leaves the tool',
    JSON.stringify(focusTarget({ ...base, visibleTools: ['board'], gridOnScreen: true, activeTerminalId: null })) === '{"what":"tool","kind":"board"}');
  check('and an empty dock is focused on nothing', focusTarget(base).what === 'none');
  check('the focus model knows no Home and no Home tab any more',
    !JSON.stringify(focusTarget({ ...base, front: null })).includes('home'));

  const entries = [wsA, toolRow];
  const rows = sidebarRows(entries, [A, B]);
  const focusRow = (t: Parameters<typeof focusedRowKey>[2]) => focusedRowKey(rows, entries, t, A.id);

  check('a focused tool marks the row that HOLDS it, not the active one',
    focusRow({ what: 'tool', kind: 'memory' }) === 'e-dash', focusRow({ what: 'tool', kind: 'memory' }));
  check('a focused terminal marks the row whose grid is on screen',
    focusRow({ what: 'terminal', sessionId: 't1' }) === workspaceRowKey(A.id), focusRow({ what: 'terminal', sessionId: 't1' }));
  check('and nothing focused marks nothing', focusRow({ what: 'none' }) === null);
  check('a tool no open row holds marks nothing', focusRow({ what: 'tool', kind: 'emulator' }) === null);
  check('a terminal marks nothing while another workspace is on screen',
    focusedRowKey(rows, entries, { what: 'terminal', sessionId: 't1' }, B.id) === null);
  check('a quiet row can never carry the mark (it holds nothing)',
    rows.filter((r) => r.entryKey === null).every((r) => r.key !== focusRow({ what: 'terminal', sessionId: 't1' })));

  check('a row with no grid never holds the current one', !rowHoldsCurrentGrid(toolRow, A.id));
  check('a grid with no workspace is current only when nothing is',
    rowHoldsCurrentGrid({ ...wsA, workspaceId: undefined }, null) && !rowHoldsCurrentGrid({ ...wsA, workspaceId: undefined }, A.id));
}

{
  const file = (...p: string[]) => readFileSync(join(__dirname, '..', 'src', ...p), 'utf8');
  const sidebar = file('renderer', 'components', 'layout', 'Sidebar.tsx');
  const items = file('renderer', 'components', 'layout', 'open-items.ts');
  const store = file('renderer', 'stores', 'open-workspaces-store.ts');
  const css = file('renderer', 'styles', 'components.css');

  check('the store owns one awaited switch, and it is the app\'s own openWorkspace',
    /export async function ensureWorkspace\([\s\S]{0,400}?return ws\.openWorkspace\(workspaceId\);/.test(store));

  check('a row answers the mouse and the keyboard through the same handler',
    sidebar.includes('onClick={() => { if (!isRenaming) void openRow(r); }}')
    && /e\.key === 'Enter' \|\| e\.key === ' '\) \{ e\.preventDefault\(\); void openRow\(r\); \}/.test(sidebar));
  check('and openRow waits for the workspace before it fronts the row',
    /const openRow = useCallback\(async \(r: SidebarRow\)[\s\S]{0,900}?await ensureWorkspace\(r\.workspaceId\)\)\) return;\s*\n\s*const ow = useOpenWorkspacesStore\.getState\(\);\s*\n\s*ow\.activate\(r\.entryKey\);/.test(sidebar));
  check('a saved workspace nobody opened is opened rather than fronted',
    /if \(!r\.entryKey\) \{[\s\S]{0,200}?await useEnhancedWorkspaceStore\.getState\(\)\.openWorkspace\(r\.workspaceId\)/.test(sidebar));
  check('and a grid row brings its own tile forward, down the lines\' own path',
     /if \(entry && !entry\.spaceDraftId && \(entry\.frontView === 'workspace' \|\| !entry\.toolWindows\?\.length\) && entry\.kind === 'terminals' && rowHoldsCurrentGrid\(entry, wsId\)\) frontCurrentTile\(\);/.test(sidebar)
    && /const frontCurrentTile = useCallback\(\(\) => \{[\s\S]{0,200}?showTerminal\(id\);/.test(sidebar));

  const lineKinds: Array<[string, RegExp]> = [
    ['a terminal (an agent tile)', /focus: \(\) => \{ void focusTerminal\(entry, s\.id\); \}/],
    ['the Browser with its current tab', /focus: \(\) => \{ void focusBrowserTab\(entry\); \}/],
    ['a swarm agent thread', /focus: \(\) => \{ void focusThread\(entry, swarmWs, th\.id\); \}/],
    ['a docked tool panel', /focus: \(\) => \{ void focusTool\(entry, k\); \}/],
  ];
  for (const [what, re] of lineKinds) check(`a click handler for ${what}`, re.test(items));
  for (const fn of ['focusTerminal', 'focusBrowserTab', 'focusTool']) {
    check(`${fn} fronts its row, and stops if the switch is refused`,
      new RegExp(`export async function ${fn}\\([\\s\\S]{0,900}?if \\(!\\(await frontRow\\(entry\\)\\)\\) return;`).test(items));
  }
  check('frontRow waits for the workspace before it activates the row',
    /async function frontRow\(entry: OpenEntry\): Promise<boolean> \{\s*const projectId=useProjectStore\.getState\(\)\.currentProject\?\.metadata\.id;\s*if \(!\(await ensureWorkspace\(entry\.workspaceId\)\)\) return false;/.test(items));

  check('the mark comes from the pure function, off the dock and the terminal store',
    /focusTarget\(\{\s*front: head, visibleTools, gridOnScreen, activeTerminalId,?\s*\}\)/.test(sidebar)
    && sidebar.includes('dockFront()'));
  check('and the sidebar feeds it nothing about Home',
    !/homeOpen|homeTabOnScreen|dock_welcome|dockHomeOpen/.test(sidebar));
  check('nothing in the sidebar remembers which row is focused',
    !/useState[^\n]*ocus(ed)?Row/.test(sidebar) && !/setFocusedRow/.test(sidebar));
  check('the row and the line both carry the mark',
    sidebar.includes("isFocused ? 'is-focused' : ''") && sidebar.includes("it.focused ? ' is-focused' : ''"));
  check('the destinations at the top light from their overlay',
    sidebar.includes("const on = openDestination === d.kind;")
    && !/\{[^}]*\bcurrentPlace\b[^}]*\} from '\.\/places'/.test(sidebar));
  check('and a screen reader is told which one it is',
    sidebar.includes("aria-current={workspaceVisible && (it.focused || it.active) ? 'true' : undefined}"));

  check('the row mark is the accent bar plus --text-primary plus a --bg-active box',
    /\.sb-row\.is-focused:not\(\.is-active\) \{[^}]*background: var\(--bg-active\);[^}]*color: var\(--text-primary\);/.test(css)
    && /\.sb-row\.is-focused:not\(\.is-active\) \.sb-row-bar \{[^}]*width: 2px;/.test(css));
  check('the line mark is the same three marks at line size',
    /\.sb-sub-item\.is-focused \{[^}]*color: var\(--text-primary\);[^}]*background: color-mix\(in srgb, var\(--text-primary\) \d+%, transparent\);/.test(css)
    && /\.sb-sub-item\.is-focused::before \{[^}]*width: 2px;[^}]*background: var\(--ws-accent\);/.test(css));
  check('and it does not lose the mark to hover',
    /\.sb-sub-item\.is-focused:hover \{ background: color-mix\(in srgb, var\(--text-primary\) \d+%, transparent\); \}/.test(css));
}


{
  const file = (...p: string[]) => readFileSync(join(__dirname, '..', 'src', ...p), 'utf8');
  const items = file('renderer', 'components', 'layout', 'open-items.ts');
  const sidebar = file('renderer', 'components', 'layout', 'Sidebar.tsx');

  check('a tool the dock no longer holds is not listed by a row of this workspace',
    items.includes('!rowIsElsewhere(entry, currentWorkspaceId) && !input.dockedTools.includes(k)'));

  check('the sidebar reads what the dock holds and hands it to the lines',
    sidebar.includes('TOOL_KINDS.filter((k) => toolPresent(k))')
    && sidebar.includes('focusTarget: focus, dockedTools, stages:'));
  check('and toolPresent is the store\u2019s one answer, shared rather than copied',
    /export function toolPresent\(kind: ToolKind\): boolean/.test(
      file('renderer', 'stores', 'open-workspaces-store.ts')));
}


{
  const A = { id: 'ws-a', name: 'SpaleStudio' };
  const B = { id: 'ws-b', name: 'youtube shit' };
  const gridRow = (key: string, wsId?: string, contents: string[] = ['terminals']): OpenEntry => ({
    key, kind: 'terminals', name: wsId ?? 'Workspace', workspaceId: wsId, workspaceName: wsId ? 'saved' : undefined,
    contents: contents as OpenEntry['contents'], renamed: false,
  });
  const plan = (entries: OpenEntry[], wsId: string | null, presentHere: boolean, recency?: string[]) =>
    toolDestination({ entries, currentWorkspaceId: wsId, kind: 'plugins', presentHere, recency });

  check('a tool nobody has open opens here',
    plan([gridRow('e1', A.id)], A.id, false).go === 'open');
  check('and with no rows at all, still here',
    plan([], null, false).go === 'open');

  {
    const here = [gridRow('e1', A.id, ['terminals', 'plugins'])];
    check('a tool whose tab is in this dock is fronted where it is, with no switch',
      plan(here, A.id, true).go === 'here', plan(here, A.id, true));
    check('a row of THIS workspace is gone to even when its tab is not in the layout',
      JSON.stringify(plan(here, A.id, false)) === JSON.stringify({ go: 'row', entryKey: 'e1', workspaceId: A.id }),
      plan(here, A.id, false));
  }

  {
    const rows = [gridRow('e-a', A.id), gridRow('e-b', B.id, ['terminals', 'plugins'])];
    check('pressed from the workspace without it, the press goes to the row that has it',
      JSON.stringify(plan(rows, A.id, false)) === JSON.stringify({ go: 'row', entryKey: 'e-b', workspaceId: B.id }),
      plan(rows, A.id, false));
    check('pressed from the workspace that has it, nothing moves',
      plan(rows, B.id, true).go === 'here', plan(rows, B.id, true));
    const both = [gridRow('e-a', A.id, ['terminals', 'plugins']), gridRow('e-b', B.id, ['terminals', 'plugins'])];
    check('open here AND elsewhere: you stay',
      plan(both, A.id, true).go === 'here' && plan(both, B.id, true).go === 'here');
    check('and with the tab missing from this layout, still this workspace\u2019s own row',
      (plan(both, A.id, false) as { entryKey: string }).entryKey === 'e-a'
      && (plan(both, B.id, false) as { entryKey: string }).entryKey === 'e-b');
  }

  {
    const rows = [gridRow('e-a', A.id, ['terminals', 'plugins']), gridRow('e-b', B.id, ['terminals', 'plugins'])];
    check('the more recently opened workspace is the one you are taken to',
      (plan(rows, 'ws-c', false, [B.id, A.id]) as { entryKey: string }).entryKey === 'e-b',
      plan(rows, 'ws-c', false, [B.id, A.id]));
    check('and it is the recency that decides it, not the row order',
      (plan(rows, 'ws-c', false, [A.id, B.id]) as { entryKey: string }).entryKey === 'e-a',
      plan(rows, 'ws-c', false, [A.id, B.id]));
  }

  {
    const rows = [gridRow('e-ws', A.id), gridRow('e-loose', undefined, ['terminals', 'plugins'])];
    check('an unsaved row that holds the tool is where the press lands',
      JSON.stringify(plan(rows, A.id, false)) === JSON.stringify({ go: 'row', entryKey: 'e-loose', workspaceId: undefined }),
      plan(rows, A.id, false));
    check('and it is never counted as elsewhere, because it has no elsewhere to be',
      !rowIsElsewhere(rows[1], A.id) && !rowIsElsewhere(rows[1], null));
    check('while a row of another workspace is', rowIsElsewhere(rows[0], B.id) && !rowIsElsewhere(rows[0], A.id));
  }

  {
    const elsewhereOnly = [gridRow('e-a', A.id), gridRow('e-b', B.id, ['terminals', 'plugins'])];
    check('a tool listed only by ANOTHER workspace is not listed here',
      !toolListedHere(elsewhereOnly, A.id, 'plugins'), toolListedHere(elsewhereOnly, A.id, 'plugins'));
    check('so a panel opened here gets a row of its own', !toolListedHere(elsewhereOnly, A.id, 'plugins'));
    check('and from that workspace it IS listed, so nothing is listed twice',
      toolListedHere(elsewhereOnly, B.id, 'plugins'));
    const loose = [gridRow('e-loose', undefined, ['terminals', 'plugins'])];
    check('a row with no workspace counts as here, from anywhere',
      toolListedHere(loose, A.id, 'plugins') && toolListedHere(loose, null, 'plugins'));

    check('the focus mark prefers the row in this workspace',
      rowForTool(elsewhereOnly, B.id, 'plugins')?.key === 'e-b'
      && rowForTool([gridRow('e-b', B.id, ['terminals', 'plugins']), gridRow('e-a', A.id, ['terminals', 'plugins'])], A.id, 'plugins')?.key === 'e-a');
    check('and falls back to the only row that has it', rowForTool(elsewhereOnly, A.id, 'plugins')?.key === 'e-b');
    check('and to nothing when no row does', rowForTool(elsewhereOnly, A.id, 'board') === undefined);
  }

  const file = (...p: string[]) => readFileSync(join(__dirname, '..', 'src', ...p), 'utf8');
  const store = file('renderer', 'stores', 'open-workspaces-store.ts');
  const nav = file('renderer', 'components', 'layout', 'NavigateMenu.tsx');

  check('goToTool waits for the workspace before it fronts the tool',
    /goToTool: async \(kind\)[\s\S]{0,3000}?await ensureWorkspace\(going\.workspaceId\)\)\) return;/.test(store));
  check('and then fronts the KIND ASKED FOR, which also opens it when the layout lost it',
    /goToTool: async \(kind\)[\s\S]{0,3600}?front\(kind\);/.test(store));
  check('every open path registers the kind on a row',
    /goToTool: async \(kind\)[\s\S]{0,4000}?get\(\)\.noteOpened\(kind\);/.test(store)
    && /if \(plan\.go === 'open'\) \{ get\(\)\.morphActive\(kind\); return; \}/.test(store));
  check('noteOpened asks whether a row IN THIS WORKSPACE lists it',
    store.includes('if (toolListedHere(entries, wsId, kind)) return;')
    && !store.includes('if (entries.some((e) => e.contents.includes(kind))) return;'));

  for (const kind of ['board', 'memory', 'emulator']) {
    check(`the Navigate menu's ${kind} goes through goToTool too`,
      new RegExp(`run: \\(\\) => \\{ void go2\\('${kind}'\\); \\}`).test(nav));
  }
  check('and it no longer reaches for the dock toggles behind it',
    !nav.includes('toggleBoard()') && !nav.includes('toggleMemory()') && !nav.includes('toggleAndroidPreview()'));
  check('Terminal stays this workspace\u2019s own tiles', nav.includes("run: toTerminal"));
}

{
  check('the last row going lands on the Dashboard',
    landingAfterRowGone([], { wasActive: true, kind: 'terminals' }).go === 'dashboard');
  check('and so does the last tool row',
    landingAfterRowGone([], { wasActive: true, kind: 'swarm' }).go === 'dashboard');
  check('there is no "empty" landing and no "home" landing left',
    !['empty', 'home'].includes(landingAfterRowGone([], { wasActive: true, kind: 'board' }).go));

  const other = grid('e1', A.id, A.name);
  const fwd = landingAfterRowGone([other], { wasActive: true, kind: 'swarm' });
  check('a remaining row comes forward instead', fwd.go === 'row' && fwd.key === 'e1', fwd);
  const newest = landingAfterRowGone([other, swarm('e2')], { wasActive: true, kind: 'board' });
  check('and it is the NEWEST remaining row', newest.go === 'row' && newest.key === 'e2', newest);

  check('closing a row that was not active moves nothing',
    landingAfterRowGone([other], { wasActive: false, kind: 'swarm' }).go === 'stay');

  const store = readFileSync(join(__dirname, '..', 'src', 'renderer', 'stores', 'open-workspaces-store.ts'), 'utf8');
  const dockStore = readFileSync(join(__dirname, '..', 'src', 'renderer', 'stores', 'dock-store.ts'), 'utf8');
  const dest = readFileSync(join(__dirname, '..', 'src', 'renderer', 'stores', 'destination-store.ts'), 'utf8');
  const rules = readFileSync(join(__dirname, '..', 'src', 'renderer', 'stores', 'sidebar-rows.ts'), 'utf8');
  check('afterRowGone lands where landingAfterRowGone says, with no dismissal memory',
    /landingAfterRowGone\(next, closed\)/.test(store) && !store.includes('homeDismissed'));
  check('the "dashboard" landing calls the destination store (land() or show(\'dashboard\'))',
    /land\.go === 'dashboard'\)[\s\S]{0,400}?(\.land\(\)|\.show\('dashboard'\))/.test(store));
  check('close() and noteClosed() both go through afterRowGone, so both land the same way',
    /afterRowGone\(get\(\)\.entries, \{ wasActive: activeKey === key \}/.test(store)
    && /afterRowGone\(r\.entries, \{ wasActive: activeKey === row\.key \}, activeKey\)/.test(store));
  check('the destination store has the landing as a named action',
    /land: \(\) => /.test(dest) && /land[\s\S]{0,160}?'dashboard'/.test(dest));
  check('the pure rule has no home landing and no dismissal helper',
    !rules.includes("go: 'home'") && !rules.includes('homeDismissalAfter'));

  check('the store no longer opens or dismisses Home',
    !/openHome|dismissHome|homeDismissalAfter/.test(store));
  check("'home' is no longer an OpenKind, so parse drops the rows old snapshots carry",
    /export type OpenKind =[^;]*;/.exec(store)?.[0]?.includes("'home'") === false
    && /KIND_LABEL[^=]*=[\s\S]*?\};/.exec(store)?.[0]?.includes('home:') === false);
  check('the dock no longer carries a welcome tab flag or its gate',
    !/ensureWelcomeDashboard|setWelcomeSuppressed|welcomeSuppressed|setHomeOpen|homeOpen/.test(dockStore)
    && /export type DockPanelType =[^;]*;/.exec(dockStore)?.[0]?.includes("'welcome'") === false);
  check('but a restored layout that still holds one is swept clean',
    dockStore.includes('retireWelcomeDockTabs'));
  check('and nothing in the store reaches for dock_welcome', !store.includes('dock_welcome'));
}

  {
    const file = (...p: string[]) => readFileSync(join(__dirname, '..', 'src', ...p), 'utf8');
    const app = file('renderer', 'App.tsx');
    const store = file('renderer', 'stores', 'open-workspaces-store.ts');
    const items = file('renderer', 'components', 'layout', 'open-items.ts');
    check('the workspace applier suspends tracking WITHOUT reconciling the rows afterwards',
      app.includes('setWorkspaceApplier(async (ws, context) => suspendRowTrackingKeepingRows(async () => {'));
    check('and the rebaseline honours that once, then forgets it',
      store.includes('keepRowsAfter = true;') && store.includes('const keep = keepRowsAfter;') && store.includes('keepRowsAfter = false;') && store.includes('if (!keep) ow.reconcileRowsWithDock();'));
    check('a tool on a step is listed by its step, not its name again',
      items.includes("id: 'stage'") && items.includes('input.stages?.[k] ?? KIND_LABEL[k]'));
  }

console.log(failures === 0 ? '\nAll sidebar row checks passed.' : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
}

void main();
