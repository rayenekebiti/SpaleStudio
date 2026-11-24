async function main() {
const { openPrograms, programLine, installedShown, screenFrame, monitorLabel, saidThere, isOlderThere, DESK_SINCE,
  screenPoint, keyToSend, wheelNotches, inputSaid, INPUT_SINCE, DRAG_SINCE } = await import('../src/renderer/lib/remote-desk-model');

let failures = 0;
function check(name: string, ok: boolean, detail?: unknown): void {
  if (ok) { console.log(`PASS  ${name}`); return; }
  failures++;
  console.log(`FAIL  ${name}${detail === undefined ? '' : `\n      got: ${JSON.stringify(detail)}`}`);
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

{
  const programs = openPrograms({ programs: [
    { pid: 30, name: 'SpaleStudio', title: 'SpaleStudio', windows: ['SpaleStudio'], path: 'C:\\Programs\\SpaleStudio.exe', self: true },
    { pid: 20, name: 'notepad', title: 'notes.txt - Notepad', windows: ['notes.txt - Notepad'], path: 'C:\\Windows\\notepad.exe', self: false },
    { pid: 10, name: 'Code', title: 'main.rs - app', windows: ['main.rs - app', 'README.md - docs', 'Settings'], path: null, self: false },
    { pid: 0, name: 'ghost', title: 'no process id', windows: [] },
    { pid: 40, name: '', title: 'no name' },
    { pid: 50, name: 'brave', windows: ['Inbox', 7, ''] },
    'not a program',
  ] });
  check('by name, SpaleStudio itself last, and what is not a program left out', same(programs.map((p) => p.name), ['brave', 'Code', 'notepad', 'SpaleStudio']), programs.map((p) => p.name));
  check('a missing title is its first window', programs[0].title === 'Inbox' && same(programs[0].windows, ['Inbox']) && programs[0].path === null && programs[0].self === false, programs[0]);
  check('one line says the window and how many more', programLine(programs[1]) === 'main.rs - app · 3 windows', programLine(programs[1]));
  check('a single window is only its title', programLine(programs[2]) === 'notes.txt - Notepad', programLine(programs[2]));
  check('a title that is only the name again says nothing', programLine(programs[3]) === '', programLine(programs[3]));
  check('an answer that is not a list is no programs', openPrograms(null).length === 0 && openPrograms({ programs: 'x' }).length === 0 && openPrograms({}).length === 0);
}

{
  const entries = Array.from({ length: 120 }, (_, i) => ({ name: `App ${i + 1}`, path: `C:\\Start\\App ${i + 1}.lnk` }));
  const all = installedShown({ programs: entries, total: 530 }, '');
  check('with nothing typed: the first ones, and how many of the whole Start menu are not shown', all.rows.length === 80 && all.more === 450, [all.rows.length, all.more]);
  const some = installedShown({ programs: entries.slice(0, 95), total: 530 }, 'app');
  check('with a name typed: how many of the matches are not shown', some.rows.length === 80 && some.more === 15, [some.rows.length, some.more]);
  const few = installedShown({ programs: [{ name: ' Notepad ', path: 'C:\\n.lnk' }, { name: '', path: 'x' }, { name: 'No path' }, 4], total: 4 }, 'note');
  check('an entry without a name or a path is left out', same(few, { rows: [{ name: 'Notepad', path: 'C:\\n.lnk' }], more: 0 }), few);
  check('an answer that is not a list shows nothing', same(installedShown(undefined, ''), { rows: [], more: 0 }));
}

{
  const frame = screenFrame({ kind: 'screen', jpeg: '/9j/4AAQSkZJRg==', width: 1280, height: 720, monitor: 1, monitors: [
    { index: 0, primary: true, width: 2560, height: 1440, x: 0, y: 0 }, { index: 1, primary: false, width: 1920, height: 1080, x: 2560, y: 0 }, { index: 2, width: 0, height: 0 },
  ] });
  check('a picture with the screens that computer has', !!frame && frame.width === 1280 && frame.monitor === 1 && frame.monitors.length === 2, frame);
  check('each screen is said by its number and size', !!frame && monitorLabel(frame.monitors[0]) === 'Screen 1 (main) · 2560×1440' && monitorLabel(frame.monitors[1]) === 'Screen 2 · 1920×1080');
  check('what is not a picture is none', screenFrame({ jpeg: '', width: 10, height: 10 }) === null && screenFrame({ jpeg: 'AAAA', width: 0, height: 10 }) === null
    && screenFrame({ jpeg: '"><script>', width: 10, height: 10 }) === null && screenFrame(null) === null && screenFrame({ kind: 'swarm' }) === null);
}

{
  check('a SpaleStudio that has never heard of it is an older one', isOlderThere('This SpaleStudio does not do that.') && !isOlderThere('Windows could not open it (code 2).'));
  check('and the words say what to do', saidThere('This SpaleStudio does not do that.', 'example-pc') === `SpaleStudio on example-pc is older than ${DESK_SINCE}, so it cannot show its programs or screen yet. Update it there.`);
  check('anything else is said as that computer said it', saidThere('Windows could not open it (code 2).', 'example-pc') === 'Windows could not open it (code 2).');
}

{
  const box = { left: 100, top: 50, width: 800, height: 450 };
  const picture = { width: 1280, height: 720 };
  check('a point of the picture is a fraction of that screen', same(screenPoint(box, picture, 100, 50), { x: 0, y: 0 }) && same(screenPoint(box, picture, 900, 500), { x: 1, y: 1 })
    && same(screenPoint(box, picture, 500, 275), { x: 0.5, y: 0.5 }), screenPoint(box, picture, 500, 275));
  check('a point beside the picture is none', screenPoint(box, picture, 99, 275) === null && screenPoint(box, picture, 500, 501) === null);
  check('unless a drag asks for the nearest on its edge', same(screenPoint(box, picture, 40, 600, true), { x: 0, y: 1 }) && same(screenPoint(box, picture, 2000, 275, true), { x: 1, y: 0.5 }));
  const wide = { left: 0, top: 0, width: 1000, height: 450 };
  const old = { width: 800, height: 600 };
  check('bars beside the picture are not the screen', screenPoint(wide, old, 100, 200) === null && same(screenPoint(wide, old, 200, 0), { x: 0, y: 0 }) && same(screenPoint(wide, old, 500, 225), { x: 0.5, y: 0.5 })
    && same(screenPoint(wide, old, 800, 450), { x: 1, y: 1 }), screenPoint(wide, old, 500, 225));
  check('no picture, no point', screenPoint({ left: 0, top: 0, width: 0, height: 0 }, picture, 1, 1) === null && screenPoint(box, { width: 0, height: 0 }, 200, 200) === null);

  const key = (k: string, held: Partial<{ ctrlKey: boolean; altKey: boolean; shiftKey: boolean; metaKey: boolean }> = {}) => keyToSend({ key: k, ...held });
  check('a letter is typed as it is, with Shift already in it', same(key('a'), { text: 'a' }) && same(key('A', { shiftKey: true }), { text: 'A' }) && same(key('č'), { text: 'č' })
    && same(key('?', { shiftKey: true }), { text: '?' }) && same(key(' '), { text: ' ' }) && same(key('😀'), { text: '😀' }));
  check('AltGr types its character', same(key('@', { ctrlKey: true, altKey: true }), { text: '@' }));
  check('a combination goes by name', same(key('c', { ctrlKey: true }), { keys: 'ctrl+c' }) && same(key('S', { ctrlKey: true, shiftKey: true }), { keys: 'ctrl+shift+s' })
    && same(key('F4', { altKey: true }), { keys: 'alt+f4' }) && same(key('d', { metaKey: true }), { keys: 'win+d' }) && same(key(' ', { ctrlKey: true }), { keys: 'ctrl+space' }),
    key('S', { ctrlKey: true, shiftKey: true }));
  check('the named keys', same(key('Enter'), { keys: 'enter' }) && same(key('Tab', { shiftKey: true }), { keys: 'shift+tab' }) && same(key('Escape'), { keys: 'esc' })
    && same(key('ArrowLeft', { shiftKey: true, ctrlKey: true }), { keys: 'ctrl+shift+left' }) && same(key('Delete'), { keys: 'delete' }) && same(key('PageDown'), { keys: 'pagedown' })
    && same(key('F12'), { keys: 'f12' }) && same(key('Backspace'), { keys: 'backspace' }));
  check('a key that is only held, or has no name there, is none', [key('Shift', { shiftKey: true }), key('Control', { ctrlKey: true }), key('Alt', { altKey: true }), key('Meta', { metaKey: true }),
    key('CapsLock'), key('Dead'), key('F13'), key('/', { ctrlKey: true }), key('')].every((one) => one === null));

  check('the wheel adds up to notches, down here is down there', same(wheelNotches(100), { notches: -1, rest: 0 }) && same(wheelNotches(-250), { notches: 2, rest: -50 })
    && same(wheelNotches(40), { notches: 0, rest: 40 }) && same(wheelNotches(40 + 40 + 40), { notches: -1, rest: 20 }), wheelNotches(-250));
  check('and never more than that computer takes at once', wheelNotches(1_000_000).notches === -100 && wheelNotches(-1_000_000).notches === 100 && same(wheelNotches(NaN), { notches: 0, rest: 0 }));

  const older = inputSaid('This SpaleStudio does not do that.', 'example-pc');
  check('a SpaleStudio that has never heard of the mouse is said so', older.older === true && older.text === `SpaleStudio on example-pc is older than ${INPUT_SINCE}, so its mouse and keyboard cannot be used from here yet. Update it there.`, older);
  const noDrag = inputSaid('Say the action: move, click, double, right, scroll, type, key.', 'example-pc');
  check('one that cannot hold the button says a drag ends as a click', noDrag.noDrag === true && !noDrag.older && noDrag.text.includes(DRAG_SINCE), noDrag);
  check('anything else is said as it was', same(inputSaid('That screen is not here. screen.capture lists them.', 'example-pc'), { text: 'That screen is not here. screen.capture lists them.' }));
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
