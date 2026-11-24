export interface OpenProgram { pid: number; name: string; title: string; windows: string[]; path: string | null; self: boolean }
export interface InstalledProgram { name: string; path: string }
export interface ScreenMonitor { index: number; primary: boolean; width: number; height: number }
export interface ScreenFrame { jpeg: string; width: number; height: number; monitor: number; monitors: ScreenMonitor[] }

export const DESK_SINCE = '1.8.56';
export const INPUT_SINCE = '1.8.59';
export const DRAG_SINCE = '1.8.61';
const NOT_DONE_THERE = 'This SpaleStudio does not do that.';

const text = (value: unknown, most = 400): string => (typeof value === 'string' ? value.slice(0, most) : '');
const whole = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : 0);

export function isOlderThere(said: string): boolean { return said.trim() === NOT_DONE_THERE; }

export function saidThere(said: string, computer: string): string {
  return isOlderThere(said)
    ? `SpaleStudio on ${computer} is older than ${DESK_SINCE}, so it cannot show its programs or screen yet. Update it there.`
    : said;
}

export function openPrograms(answer: unknown): OpenProgram[] {
  const list = (answer as { programs?: unknown })?.programs;
  if (!Array.isArray(list)) return [];
  return list.map((one): OpenProgram | null => {
    const pid = whole(one?.pid);
    const name = text(one?.name).trim();
    if (pid <= 0 || !name) return null;
    const windows = Array.isArray(one?.windows) ? one.windows.map((title: unknown) => text(title)).filter(Boolean) : [];
    return { pid, name, title: text(one?.title) || windows[0] || '', windows, path: text(one?.path, 2000) || null, self: one?.self === true };
  }).filter((one): one is OpenProgram => !!one)
    .sort((a, b) => Number(a.self) - Number(b.self) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.pid - b.pid);
}

export function programLine(program: OpenProgram): string {
  const title = program.title && program.title.toLowerCase() !== program.name.toLowerCase() ? program.title : '';
  const more = program.windows.length > 1 ? `${program.windows.length} windows` : '';
  return [title, more].filter(Boolean).join(' · ');
}

export function installedShown(answer: unknown, query: string, most = 80): { rows: InstalledProgram[]; more: number } {
  const list = (answer as { programs?: unknown })?.programs;
  const all: InstalledProgram[] = (Array.isArray(list) ? list : [])
    .map((one) => ({ name: text(one?.name).trim(), path: text(one?.path, 2000) }))
    .filter((one) => one.name && one.path);
  const rows = all.slice(0, most);
  const total = query.trim() ? all.length : Math.max(all.length, whole((answer as { total?: unknown })?.total));
  return { rows, more: Math.max(0, total - rows.length) };
}

export function screenFrame(answer: unknown): ScreenFrame | null {
  const one = answer as Record<string, unknown> | null;
  const jpeg = typeof one?.jpeg === 'string' && /^[A-Za-z0-9+/=]+$/.test(one.jpeg) ? one.jpeg : '';
  const width = whole(one?.width);
  const height = whole(one?.height);
  if (!jpeg || width <= 0 || height <= 0) return null;
  const monitors = (Array.isArray(one?.monitors) ? one.monitors : []).map((monitor: Record<string, unknown>): ScreenMonitor => ({
    index: whole(monitor?.index), primary: monitor?.primary === true, width: whole(monitor?.width), height: whole(monitor?.height),
  })).filter((monitor) => monitor.width > 0 && monitor.height > 0);
  return { jpeg, width, height, monitor: whole(one?.monitor), monitors };
}

export function monitorLabel(monitor: ScreenMonitor): string {
  return `Screen ${monitor.index + 1}${monitor.primary ? ' (main)' : ''} · ${monitor.width}×${monitor.height}`;
}


export function screenPoint(
  box: { left: number; top: number; width: number; height: number },
  picture: { width: number; height: number },
  clientX: number, clientY: number, clamp = false,
): { x: number; y: number } | null {
  if (!(box.width > 0 && box.height > 0 && picture.width > 0 && picture.height > 0)) return null;
  const scale = Math.min(box.width / picture.width, box.height / picture.height);
  const [shownWidth, shownHeight] = [picture.width * scale, picture.height * scale];
  const x = (clientX - (box.left + (box.width - shownWidth) / 2)) / shownWidth;
  const y = (clientY - (box.top + (box.height - shownHeight) / 2)) / shownHeight;
  if (![x, y].every(Number.isFinite)) return null;
  const within = (value: number) => Math.min(1, Math.max(0, value));
  if (clamp) return { x: within(x), y: within(y) };
  return x < 0 || x > 1 || y < 0 || y > 1 ? null : { x, y };
}

const KEY_NAMES: Record<string, string> = {
  Enter: 'enter', Tab: 'tab', Escape: 'esc', Backspace: 'backspace', Delete: 'delete', Home: 'home', End: 'end',
  PageUp: 'pageup', PageDown: 'pagedown', ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down', ' ': 'space',
};

export function keyToSend(event: { key: string; ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean; metaKey?: boolean }): { text: string } | { keys: string } | null {
  const key = event.key;
  if (!key) return null;
  const one = [...key].length === 1;
  const altGr = one && !!event.ctrlKey && !!event.altKey;
  const held = !altGr && (!!event.ctrlKey || !!event.altKey || !!event.metaKey);
  if (one && !held && key !== ' ') return { text: key };
  if (key === ' ' && !held && !event.shiftKey) return { text: ' ' };
  const name = KEY_NAMES[key] ?? (/^F([1-9]|1[0-2])$/.test(key) ? key.toLowerCase() : one && /^[a-z0-9]$/i.test(key) ? key.toLowerCase() : '');
  if (!name) return null;
  const with_ = [event.ctrlKey && 'ctrl', event.altKey && 'alt', event.shiftKey && 'shift', event.metaKey && 'win'].filter(Boolean) as string[];
  return { keys: [...with_, name].join('+') };
}

const WHEEL_STEP = 100;
const WHEEL_MOST = 100;

export function wheelNotches(pixels: number): { notches: number; rest: number } {
  if (!Number.isFinite(pixels)) return { notches: 0, rest: 0 };
  const whole = Math.trunc(pixels / WHEEL_STEP);
  return { notches: Math.max(-WHEEL_MOST, Math.min(WHEEL_MOST, -whole)) || 0, rest: pixels - whole * WHEEL_STEP };
}

export function inputSaid(said: string, computer: string): { text: string; older?: boolean; noDrag?: boolean } {
  if (isOlderThere(said)) return { text: `SpaleStudio on ${computer} is older than ${INPUT_SINCE}, so its mouse and keyboard cannot be used from here yet. Update it there.`, older: true };
  if (/^Say the action:/.test(said.trim()) || /^action is /.test(said.trim())) {
    return { text: `SpaleStudio on ${computer} is older than ${DRAG_SINCE}, so it cannot drag yet: a drag ends as a click. Update it there.`, noDrag: true };
  }
  return { text: said };
}
