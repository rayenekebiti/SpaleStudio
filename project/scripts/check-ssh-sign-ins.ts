process.env.TZ = 'UTC';

async function main() {
const { signInRows, letInOneByOne, whenShort, dayShort } = await import('../src/renderer/lib/ssh-sign-ins');
type Status = Parameters<typeof signInRows>[0];

let failures = 0;
function check(name: string, ok: boolean, detail?: unknown): void {
  if (ok) { console.log(`PASS  ${name}`); return; }
  failures++;
  console.log(`FAIL  ${name}${detail === undefined ? '' : `\n      got: ${JSON.stringify(detail)}`}`);
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const now = new Date('2026-11-22T10:30:00Z');

{
  check('today', whenShort('2026-11-22T08:48:57Z', now) === 'today, 08:48', whenShort('2026-11-22T08:48:57Z', now));
  check('yesterday', whenShort('2026-11-21T21:05:00Z', now) === 'yesterday, 21:05', whenShort('2026-11-21T21:05:00Z', now));
  check('an earlier day of this year', whenShort('2026-11-18T14:12:38Z', now) === '18 Nov, 14:12', whenShort('2026-11-18T14:12:38Z', now));
  check('another year is said', whenShort('2025-12-31T23:59:00Z', now) === '31 Dec 2025, 23:59', whenShort('2025-12-31T23:59:00Z', now));
  check('a day alone', dayShort('2026-11-15T10:05:22Z', now) === '15 Nov' && dayShort('2025-01-02T00:00:00Z', now) === '2 Jan 2025');
  check('what is not a moment says nothing', whenShort('soon', now) === '' && dayShort('', now) === '');
}

{
  const rules = [
    { remote: '100.64.10.30/32,100.64.10.16-100.64.10.16, fd7a:115c:a1e0::10:30/128' },
    { remote: '100.64.0.0/10,fd7a:115c:a1e0::/48,192.168.50.0/255.255.255.0' },
    { remote: '*' }, { remote: 'Any' }, { remote: 'LocalSubnet' }, { remote: '10.0.0.1-10.0.0.9' },
    { remote: '100.64.10.30/255.255.255.255' },
  ];
  check('single addresses, however the firewall wrote them, once each', same(letInOneByOne(rules), ['100.64.10.30', '100.64.10.16', 'fd7a:115c:a1e0::10:30']), letInOneByOne(rules));
}

const device = (name: string, ips: string[], os = 'windows') => ({ name, dns: '', ips, os, online: true });
const desk = device('desk', ['100.64.10.30', 'fd7a:115c:a1e0::10:30']);
const desk1 = device('desk-1', ['100.64.10.56', 'fd7a:115c:a1e0::10:56']);
const laptop = device('laptop', ['100.64.10.16', 'fd7a:115c:a1e0::10:16']);
const starDesk = device('desk', ['192.168.50.2']);
const devices = [
  { peer: desk, network: 'Tailscale' }, { peer: desk1, network: 'Tailscale' }, { peer: laptop, network: 'Tailscale' },
  { peer: starDesk, network: 'StarVPN' },
];
const status = (from: NonNullable<NonNullable<Status['signIns']>['from']>, remote = '100.64.10.30,100.64.10.56,100.64.10.16,fd7a:115c:a1e0::10:30,fd7a:115c:a1e0::10:56,fd7a:115c:a1e0::10:16'): Status => ({
  server: { installed: true, running: true, automatic: true },
  rules: [{ name: 'OpenSSH SSH Server (sshd)', remote }],
  config: { readable: true, passwords: false, match: [] },
  tailscale: { installed: true, running: true, self: device('example', ['100.64.10.34', 'fd7a:115c:a1e0::10:34']), peers: [desk, desk1, laptop] },
  starvpn: { installed: true, running: true, alias: 'StarVPN', address: '192.168.50.3', network: '192.168.50.0/24', name: 'Example', peers: [starDesk] },
  account: { name: 'alex', profile: 'C:\\Users\\alex', admin: true },
  signIns: { readable: true, since: '2026-11-15T10:05:22Z', from },
});

{
  const rows = signInRows(status([
    { address: '100.64.10.30', user: 'alex', accepted: 1, refused: 1, lastAccepted: '2026-11-22T08:59:55Z', lastRefused: '2026-11-22T08:48:57Z' },
    { address: '100.64.10.16', user: 'alex', accepted: 152, refused: 0, lastAccepted: '2026-11-18T14:12:06Z' },
    { address: '127.0.0.1', user: 'alex', accepted: 0, refused: 1, lastRefused: '2026-11-15T12:29:50Z', unlisted: true },
    { address: '100.64.10.34', user: 'alex', accepted: 0, refused: 2, lastRefused: '2026-11-15T10:05:36Z', unlisted: true },
  ]), devices, now);
  check('newest first, then the devices that are let in and have not come', same(rows.map((row) => `${row.name}|${row.address}|${row.network}`), [
    'desk|100.64.10.30|Tailscale', 'laptop|100.64.10.16|Tailscale', 'This computer|127.0.0.1|', 'This computer|100.64.10.34|', 'desk-1|100.64.10.56|Tailscale',
  ]), rows.map((row) => `${row.name}|${row.address}|${row.network}`));
  check('a device that got in after a try that did not', same([rows[0].tone, rows[0].said, rows[0].detail, rows[0].why],
    ['good', 'Signed in 1 time', 'last today, 08:59. 1 try did not get in, last today, 08:48', '']), rows[0]);
  check('a device that gets in', same([rows[1].tone, rows[1].said, rows[1].detail], ['good', 'Signed in 152 times', 'last 18 Nov, 14:12']), rows[1]);
  check('the server’s own list kept it out', same([rows[3].tone, rows[3].said, rows[3].detail, rows[3].why],
    ['warn', 'Did not get in', '2 tries, last 15 Nov, 10:05', 'The SSH server’s own list in sshd_config does not have this address.']), rows[3]);
  check('let in, never came: once for both its addresses', same([rows[4].tone, rows[4].said, rows[4].detail], ['off', 'Has not signed in yet', '']) && rows.length === 5, rows[4]);
}

{
  const rows = signInRows(status([
    { address: 'fd7a:115c:a1e0::10:30', user: 'alex', accepted: 0, refused: 2, lastRefused: '2026-11-22T09:00:00Z' },
    { address: '100.64.10.30', user: 'alex', accepted: 3, refused: 1, lastAccepted: '2026-11-21T09:00:00Z', lastRefused: '2026-11-20T09:00:00Z', unlisted: true },
    { address: '192.168.50.2', user: 'sam', accepted: 0, refused: 1, lastRefused: '2026-11-21T08:00:00Z' },
    { address: '203.0.113.7', user: 'admin', accepted: 0, refused: 40, lastRefused: '2026-11-19T03:00:00Z' },
  ], '100.64.0.0/10'), devices, now);
  check('one device over its two addresses is one row, and its newest try decides', same([rows[0].name, rows[0].address, rows[0].tone, rows[0].said, rows[0].detail, rows[0].why],
    ['desk', '100.64.10.30', 'warn', 'Signed in 3 times', 'last yesterday, 09:00. 3 tries did not get in, last today, 09:00', 'It did not show a key or a password this computer takes.']), rows[0]);
  check('the same computer on another network is its own row', same([rows[1].name, rows[1].address, rows[1].network, rows[1].said], ['desk', '192.168.50.2', 'StarVPN', 'Did not get in']), rows[1]);
  check('an address nobody knows is shown as itself', same([rows[2].name, rows[2].address, rows[2].network, rows[2].detail], ['203.0.113.7', '203.0.113.7', '', '40 tries, last 19 Nov, 03:00']), rows[2]);
  check('a rule for a whole network names nobody who has not come', rows.length === 3, rows.length);
}

{
  check('nothing in the log and nobody let in one by one', signInRows(status([], '*'), devices, now).length === 0);
  const older = { ...status([]), signIns: undefined };
  check('an older build without the log still lists who is let in', same(signInRows(older, devices, now).map((row) => row.name), ['desk', 'desk-1', 'laptop']));
}

console.log(failures ? `\n${failures} check(s) failed` : '\nall checks passed');
process.exit(failures ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
