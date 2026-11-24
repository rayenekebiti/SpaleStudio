import type { SshHostDevice, SshHostStatus, SshSignIn } from '../../shared/types';
import { cardNetworksHere } from './ssh-card-networks';


export interface KnownDevice { peer: SshHostDevice; network: string }

export interface SignInRow {
  key: string;
  name: string;
  address: string;
  network: string;
  os: string;
  tone: 'good' | 'warn' | 'off';
  said: string;
  detail: string;
  why: string;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const two = (n: number) => String(n).padStart(2, '0');

export function dayShort(iso: string, now = new Date()): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  return `${at.getDate()} ${MONTHS[at.getMonth()]}${at.getFullYear() === now.getFullYear() ? '' : ` ${at.getFullYear()}`}`;
}

export function whenShort(iso: string, now = new Date()): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  const clock = `${two(at.getHours())}:${two(at.getMinutes())}`;
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const daysAgo = Math.round((day(now) - day(at)) / 86_400_000);
  if (daysAgo === 0) return `today, ${clock}`;
  if (daysAgo === 1) return `yesterday, ${clock}`;
  return `${dayShort(iso, now)}, ${clock}`;
}

export function letInOneByOne(rules: Array<{ remote: string }>): string[] {
  const all = rules.flatMap((rule) => rule.remote.split(',')).map((part) => part.trim()
    .replace(/\/255\.255\.255\.255$|\/32$|\/128$/, '').replace(/^(.+)-\1$/, '$1'))
    .filter((address) => address && !/[/*-]/.test(address) && !/^any$/i.test(address) && /[.:]/.test(address));
  return [...new Set(all)];
}

const counted = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const newer = (a?: string, b?: string) => (!a ? b : !b ? a : a > b ? a : b);

interface Told { accepted: number; refused: number; lastAccepted?: string; lastRefused?: string; unlisted: boolean; address: string }

export function signInRows(status: SshHostStatus, devices: KnownDevice[], now = new Date()): SignInRow[] {
  const here = new Set(['127.0.0.1', '::1', ...(status.tailscale.self?.ips ?? []), ...cardNetworksHere(status).map((card) => card.address).filter(Boolean)]);
  const deviceOf = (address: string) => devices.find((device) => device.peer.ips.includes(address));
  const keyOf = (address: string) => {
    const device = here.has(address) ? undefined : deviceOf(address);
    return device ? `${device.network} ${device.peer.name} ${device.peer.ips.join()}` : address;
  };
  const told = new Map<string, Told>();
  for (const one of (status.signIns?.from ?? []) as SshSignIn[]) {
    const key = keyOf(one.address);
    const row = told.get(key) ?? { accepted: 0, refused: 0, unlisted: false, address: one.address };
    const refusedLater = !!one.lastRefused && (!row.lastRefused || one.lastRefused > row.lastRefused);
    told.set(key, {
      address: row.address,
      accepted: row.accepted + one.accepted, refused: row.refused + one.refused,
      lastAccepted: newer(row.lastAccepted, one.lastAccepted), lastRefused: newer(row.lastRefused, one.lastRefused),
      unlisted: refusedLater ? !!one.unlisted : row.unlisted,
    });
  }
  const named = (key: string, address: string) => {
    const device = here.has(address) ? undefined : deviceOf(address);
    const shown = device ? device.peer.ips.find((ip) => ip.includes('.')) ?? device.peer.ips[0] ?? address : address;
    return {
      key, address: shown, network: device?.network ?? '', os: device?.peer.os ?? '',
      name: here.has(address) ? 'This computer' : device?.peer.name || address,
    };
  };
  const rows: SignInRow[] = [...told.entries()]
    .sort(([, a], [, b]) => (newer(b.lastAccepted, b.lastRefused) ?? '').localeCompare(newer(a.lastAccepted, a.lastRefused) ?? ''))
    .map(([key, one]) => {
      const refusedLast = !!one.lastRefused && (!one.lastAccepted || one.lastRefused > one.lastAccepted);
      const refused = one.refused ? `${counted(one.refused, 'try', 'tries')} did not get in, last ${whenShort(one.lastRefused ?? '', now)}` : '';
      const why = !refusedLast ? '' : one.unlisted
        ? 'The SSH server’s own list in sshd_config does not have this address.'
        : 'It did not show a key or a password this computer takes.';
      return one.accepted
        ? { ...named(key, one.address), tone: refusedLast ? 'warn' as const : 'good' as const, why,
            said: `Signed in ${counted(one.accepted, 'time', 'times')}`,
            detail: `last ${whenShort(one.lastAccepted ?? '', now)}${refused ? `. ${refused[0].toUpperCase()}${refused.slice(1)}` : ''}` }
        : { ...named(key, one.address), tone: 'warn' as const, why, said: 'Did not get in',
            detail: `${counted(one.refused, 'try', 'tries')}, last ${whenShort(one.lastRefused ?? '', now)}` };
    });
  const seen = new Set(rows.map((row) => row.key));
  for (const address of letInOneByOne(status.rules)) {
    const key = keyOf(address);
    if (seen.has(key) || here.has(address)) continue;
    seen.add(key);
    rows.push({ ...named(key, address), tone: 'off', said: 'Has not signed in yet', detail: '', why: '' });
  }
  return rows;
}
