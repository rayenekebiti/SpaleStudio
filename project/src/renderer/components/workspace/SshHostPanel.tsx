import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, Copy, ExternalLink, History, KeyRound, Laptop, ListChecks, Monitor, MonitorPlay, Network, Plus, RefreshCw, Server, ShieldAlert, ShieldCheck, Smartphone, X } from 'lucide-react';
import type { SshHostDevice, SshHostResult, SshHostStatus } from '../../../shared/types';
import { addressNear, cardNetworksHere, CARD_NETWORKS, listed, type CardNetworkHere } from '../../lib/ssh-card-networks';
import { dayShort, signInRows } from '../../lib/ssh-sign-ins';
import './ssh-panels.css';

const TAILNET = ['100.64.0.0/10', 'fd7a:115c:a1e0::/48'];
const TAILNET_MASKED = /^(100\.64\.0\.0\/(10|255\.192\.0\.0)|fd7a:115c:a1e0::\/48)$/i;
const SIGN_INS_SHOWN = 6;

type Tone = 'good' | 'warn' | 'off' | 'bad';

function asBits(range: string): string {
  const [address, mask] = range.split('/');
  if (!mask || !mask.includes('.')) return range;
  const bits = mask.split('.').reduce((sum, part) => sum + (Number(part).toString(2).match(/1/g)?.length ?? 0), 0);
  return `${address}/${bits}`;
}

function whoIsIn(remote: string, peers: SshHostDevice[], cards: CardNetworkHere[] = []): { text: string; tone: Tone } {
  if (remote.trim() === '*' || /^any$/i.test(remote.trim())) return { text: 'every address', tone: 'bad' };
  const names = remote.split(',').map((part) => part.trim().replace(/\/255\.255\.255\.255$|\/32$|\/128$/, '').replace(/^(.+)-\1$/, '$1')).filter(Boolean).map((address) => {
    if (TAILNET_MASKED.test(address)) return 'your whole Tailscale';
    const card = cards.find((one) => one.network && asBits(address) === one.network);
    if (card) return `your whole ${card.name} network`;
    return peers.find((peer) => peer.ips.includes(address))?.name || address;
  });
  return { text: [...new Set(names)].join(', '), tone: 'good' };
}

function copyText(text: string) { window.spalestudio.clipboardWriteText(text); }

function deviceIcon(os: string): React.ReactNode {
  const name = os.toLowerCase();
  if (name.includes('android') || name.includes('ios')) return <Smartphone size={18} strokeWidth={1.7} />;
  if (name.includes('mac')) return <Laptop size={18} strokeWidth={1.7} />;
  if (name.includes('linux')) return <Server size={18} strokeWidth={1.7} />;
  return <Monitor size={18} strokeWidth={1.7} />;
}

export const SshHostPanel: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const [status, setStatus] = useState<SshHostStatus | null>(null);
  const [reading, setReading] = useState(true);
  const [readError, setReadError] = useState('');
  const [scope, setScope] = useState<'networks' | 'devices'>('networks');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [extra, setExtra] = useState<string[]>([]);
  const [typing, setTyping] = useState('');
  const [keys, setKeys] = useState('');
  const [keysOnly, setKeysOnly] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<SshHostResult | null>(null);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState('');
  const [allSignIns, setAllSignIns] = useState(false);
  const [readying, setReadying] = useState(false);

  const read = useCallback(async () => {
    setReading(true);
    setReadError('');
    try {
      const next = await window.spalestudio.sshHostStatus?.();
      if (!next) throw new Error('This build cannot read it yet.');
      setStatus(next);
    } catch (failure) { setReadError(String((failure as Error)?.message ?? failure).replace(/^Error:\s*/, '')); }
    finally { setReading(false); }
  }, []);
  useEffect(() => { void read(); }, [read]);
  useEffect(() => {
    if (!copied) return undefined;
    const timer = setTimeout(() => setCopied(''), 1800);
    return () => clearTimeout(timer);
  }, [copied]);

  const peers = status?.tailscale.peers ?? [];
  const me = status?.tailscale.self;
  const myAddress = me?.ips.find((ip) => ip.includes('.')) ?? me?.ips[0] ?? '';
  const tailOn = !!status?.tailscale.installed && !!status.tailscale.running;
  const cards = cardNetworksHere(status);
  const cardsThere = cards.filter((card) => card.there);
  const cardsOn = cards.filter((card) => card.on && card.network);
  const keyLines = useMemo(() => keys.split(/\r?\n/).map((line) => line.trim()).filter(Boolean), [keys]);
  const devices = [
    ...peers.map((peer) => ({ key: `Tailscale ${peer.name} ${peer.ips.join()}`, peer, network: 'Tailscale' })),
    ...cardsOn.flatMap((card) => (card.peers ?? []).map((peer) => ({ key: `${card.name} ${peer.name} ${peer.ips.join()}`, peer, network: card.name }))),
  ];
  const addresses = scope === 'networks'
    ? [...(tailOn ? TAILNET : []), ...cardsOn.map((card) => card.network)]
    : [...new Set([...devices.filter((device) => picked.has(device.key)).flatMap((device) => device.peer.ips), ...extra])];

  const apply = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    setResult(null);
    try {
      const done = await window.spalestudio.sshHostApply?.({ addresses, keys: keyLines, keysOnly: keysOnly && keyLines.length > 0 });
      if (!done) throw new Error('This build cannot set it up yet.');
      setResult(done);
      if (!done.ok) setError(done.message);
      await read();
    } catch (failure) { setError(String((failure as Error)?.message ?? failure).replace(/^Error:\s*/, '')); }
    finally { setBusy(false); }
  };

  const readySunshine = async () => {
    if (readying) return;
    setReadying(true);
    setError('');
    try {
      const now = await window.spalestudio.sunshineReady?.();
      if (now?.state !== 'ready') setError(now?.state === 'stopped' ? 'Sunshine is not running, so it could not be given a sign-in. Start it and try again.' : 'Sunshine did not take a sign-in from SpaleStudio. Open its own page and make one there.');
      await read();
    } catch (failure) { setError(String((failure as Error)?.message ?? failure).replace(/^Error:\s*/, '')); }
    finally { setReadying(false); }
  };

  if (!status) {
    return (
      <div className="sshp-body">
        {readError
          ? <><p className="sshp-error" role="alert">{readError}</p><div className="sshp-ft"><button type="button" className="stg-btn" onClick={() => void read()}>Try again</button></div></>
          : <p className="sshp-lead sshp-reading"><RefreshCw size={14} className="sshp-spin" aria-hidden="true" />Looking at this computer’s SSH server and networks…</p>}
      </div>
    );
  }

  const server = status.server;
  const serverCard: { value: string; hint: string; tone: Tone } = !server.installed
    ? { value: 'Not installed', hint: 'Setting up installs it. This can take a few minutes.', tone: 'off' }
    : !server.running ? { value: 'Installed, stopped', hint: 'Setting up starts it, and starts it with Windows.', tone: 'warn' }
    : { value: server.automatic ? 'Running, starts with Windows' : 'Running', hint: server.automatic ? 'Ready for connections.' : 'Setting up makes it start with Windows.', tone: server.automatic ? 'good' : 'warn' };
  const tailscale = status.tailscale;
  const networkOn = tailOn || cardsOn.length > 0;
  const tailscaleCard: { value: string; hint: string; tone: Tone } = !tailscale.installed
    ? { value: 'Not installed', hint: 'Install Tailscale, Oray’s 蒲公英 or 星空组网, and sign in with the same account as your other computers.', tone: 'bad' }
    : !tailscale.running ? { value: 'Signed out', hint: 'Open Tailscale and sign in, then read this again.', tone: cardsOn.length ? 'off' : 'warn' }
    : { value: `${me?.name ?? 'This computer'} · ${myAddress}`, hint: `${peers.length} other ${peers.length === 1 ? 'device' : 'devices'} on your Tailscale.`, tone: 'good' };
  const cardOf = (card: CardNetworkHere): { value: string; hint: string; tone: Tone } => (!(card.on && card.network)
    ? { value: 'Signed out', hint: `Open ${card.client} and sign in, then read this again.`, tone: networkOn ? 'off' : 'warn' }
    : card.peers
      ? { value: `${card.me || 'This computer'} · ${card.address}`, hint: `${card.peers.length} other ${card.peers.length === 1 ? 'device' : 'devices'} on your ${card.name} network.`, tone: 'good' }
      : { value: card.address || card.network, hint: `This computer on your ${card.name} network, ${card.network}.`, tone: 'good' });
  const showTailscale = tailscale.installed || cardsThere.length === 0;
  const sunshine = status.sunshine?.installed ? status.sunshine : null;
  const liveOpen = (sunshine?.rules ?? []).map((rule) => whoIsIn(rule.remote, devices.map((device) => device.peer), cardsOn));
  const liveWho = [...new Set(liveOpen.map((entry) => entry.text))].join(', ');
  const sunshineReady: { value: string; hint: string; tone: Tone } = !sunshine?.rules
    ? { value: 'Ready for Moonlight', hint: 'On your other computer: SpaleStudio there, Screen, Live in Moonlight.', tone: 'good' }
    : liveOpen.some((entry) => entry.tone === 'bad')
      ? { value: 'Ready, open to every address', hint: 'Any address can reach Sunshine. Setting up below keeps it to the devices you choose.', tone: 'warn' }
      : liveWho
        ? { value: 'Ready for Moonlight', hint: `Reached ${sunshine?.othersBlocked ? 'only ' : ''}by ${liveWho}. Watch from there: Screen, Live in Moonlight.`, tone: 'good' }
        : { value: 'Ready, closed to everyone', hint: 'Windows lets no address reach Sunshine. Setting up below opens it to the devices you choose.', tone: 'warn' };
  const sunshineCard: { value: string; hint: string; tone: Tone } | null = !sunshine ? null
    : sunshine.state === 'ready' ? sunshineReady
    : sunshine.state === 'new' ? { value: 'No sign-in yet', hint: 'Whoever opens Sunshine’s page first on your network makes its sign-in. Make it ready, and SpaleStudio keeps one for it.', tone: 'bad' }
    : sunshine.state === 'own' ? { value: 'Has its own sign-in', hint: 'A computer is paired by hand in Sunshine’s page: type the PIN Moonlight shows there.', tone: 'off' }
    : { value: 'Installed, not running', hint: 'Start Sunshine so your other computers can watch this screen.', tone: 'warn' };
  const statusCards = 2 + (showTailscale ? 1 : 0) + cardsThere.length + (sunshineCard ? 1 : 0);
  const open = server.installed ? status.rules.map((rule) => ({ rule, ...whoIsIn(rule.remote, devices.map((device) => device.peer), cardsOn) })) : [];
  const anyone = open.some((entry) => entry.tone === 'bad');
  const whoCard: { value: string; hint: string; tone: Tone } = !open.length
    ? { value: 'Nobody yet', hint: 'Port 22 is closed to everyone.', tone: 'off' }
    : anyone ? { value: 'Every address', hint: 'Anyone who can reach this computer can try to sign in. Setting up closes that.', tone: 'bad' }
    : { value: [...new Set(open.map((entry) => entry.text))].join(', '), hint: `Through ${[...new Set(open.map((entry) => `“${entry.rule.name}”`))].join(', ')}.`, tone: 'good' };
  const wideOpen = open.filter((entry) => entry.rule.wide);
  const wideNames = [...new Set(wideOpen.map((entry) => `“${entry.rule.name}”`))];
  const wideWho = listed([...new Set(wideOpen.map((entry) => entry.text))]);
  const allowed = new Map<string, string[]>();
  for (const entry of status.config.allow ?? []) {
    const at = entry.lastIndexOf('@');
    const [user, from] = at < 0 ? [entry, ''] : [entry.slice(0, at), entry.slice(at + 1)];
    const name = from ? devices.find((device) => device.peer.ips.includes(from))?.peer.name || from : 'anywhere';
    const names = allowed.get(user) ?? [];
    if (!names.includes(name)) allowed.set(user, [...names, name]);
  }
  const allowedSaid = [...allowed].map(([user, names]) => `${user} from ${listed(names)}`).join('; ');
  const canApply = networkOn && addresses.length > 0 && !busy;
  const signIns = server.installed ? status.signIns : undefined;
  const signInList = signIns?.readable ? signInRows(status, devices) : [];
  const account = status.account.name;
  const connect = account && tailOn && myAddress ? `ssh ${account}@${myAddress}` : '';
  const connectByName = account && tailOn && me?.name ? `ssh ${account}@${me.name.toLowerCase()}` : '';
  const connectCards = account ? cardsOn.filter((card) => card.address).map((card) => ({ line: `ssh ${account}@${card.address}`, card })) : [];
  const named = (tail: boolean, withCards: CardNetworkHere[]) => listed([...(tail || !withCards.length ? ['my Tailscale'] : []), ...withCards.map((card) => `my ${card.name} network`)]);
  const mine = networkOn ? named(tailOn, cardsOn) : named(tailscale.installed, cardsThere);
  const yours = mine.replace(/\bmy\b/g, 'your');
  const listing = [...(tailOn ? ['Tailscale'] : []), ...cardsOn.filter((card) => card.peers).map((card) => card.name)];
  const unlisted = cardsOn.filter((card) => !card.peers);
  const cardClients = listed(unlisted.map((card) => card.client), 'or');
  const typed = cardsOn.length && !tailOn ? addressNear(cardsOn[0].address) || '172.16.1.20' : '100.64.0.10';
  const couldBeOn = listed(['Tailscale', ...(cardsThere.length ? cardsThere.map((card) => card.name) : CARD_NETWORKS.map((card) => card.name))], 'or');

  return (
    <div className="sshp-body">
      <div className={`sshp-status${statusCards === 4 ? ' is-four' : ''}`}>
        <StatusCard icon={<Server size={17} />} label="SSH server" {...serverCard} />
        {showTailscale && (
          <StatusCard icon={<Network size={17} />} label="Tailscale" {...tailscaleCard}
            action={!tailscale.installed ? <button type="button" className="sshp-link" onClick={() => void window.spalestudio.openExternalUrl('https://tailscale.com/download')}><ExternalLink size={13} aria-hidden="true" />Get Tailscale</button> : undefined} />
        )}
        {cardsThere.map((card) => <StatusCard key={card.id} icon={<Network size={17} />} label={card.name} {...cardOf(card)} />)}
        <StatusCard icon={whoCard.tone === 'bad' ? <ShieldAlert size={17} /> : <ShieldCheck size={17} />} label="Who can connect now" {...whoCard} />
        {sunshineCard && (
          <StatusCard icon={<MonitorPlay size={17} />} label="This screen, live (Sunshine)" {...sunshineCard}
            action={sunshine?.state === 'new' ? (
              <button type="button" className="sshp-link" disabled={readying} onClick={() => void readySunshine()}>
                {readying ? <RefreshCw size={13} className="sshp-spin" aria-hidden="true" /> : <ShieldCheck size={13} aria-hidden="true" />}{readying ? 'Making it ready' : 'Make it ready'}
              </button>
            ) : undefined} />
        )}
      </div>
      {wideOpen.length > 0 && (
        <p className="sshp-note">
          {listed(wideNames)} {wideNames.length === 1 ? 'opens' : 'open'} every port of this computer to {wideWho}, whatever is chosen below.
          {' '}{wideNames.length === 1 ? 'That rule is not SpaleStudio’s and is left as it is' : 'Those rules are not SpaleStudio’s and are left as they are'}; signing in still takes {status.config.passwords ? 'a key or the password' : 'a key'}.
        </p>
      )}
      {(status.config.allow?.length ?? 0) > 0 && (
        <p className="sshp-note">
          The SSH server’s own list in sshd_config lets only these sign in: {allowedSaid}. Setting up here does not change it.
        </p>
      )}
      {status.config.match.length > 0 && (
        <p className="sshp-note">
          The SSH server also keeps its own address list in sshd_config ({status.config.match.join('; ')}).
          A device has to be on that list too; setting up here does not change it.
        </p>
      )}

      {signIns && (
        <section className="sshp-section">
          <h4><History size={14} aria-hidden="true" />Who has signed in{signIns.since ? <span>since {dayShort(signIns.since)}</span> : null}</h4>
          {!signIns.readable
            ? <p className="sshp-hint">Windows does not let SpaleStudio read the SSH server’s log on this computer.</p>
            : signInList.length === 0
              ? <p className="sshp-hint">Nobody has signed in or tried to yet.</p>
              : (
                <div className="sshp-signins">
                  {(allSignIns ? signInList : signInList.slice(0, SIGN_INS_SHOWN)).map((row) => (
                    <div key={row.key} className={`sshp-signin is-${row.tone}`}>
                      <span className="sshp-device-icon" aria-hidden="true">{deviceIcon(row.os)}</span>
                      <span className="sshp-device-txt">
                        <b>{row.name}</b>
                        {(row.name !== row.address || row.network) && (
                          <span>{row.name !== row.address && <code>{row.address}</code>}{row.network && row.name !== row.address ? '· ' : ''}{row.network}</span>
                        )}
                      </span>
                      <span className="sshp-signin-said">
                        <b><i className={`sshp-dot is-${row.tone}`} />{row.said}</b>
                        {row.detail && <span>{row.detail}</span>}
                        {row.why && <span>{row.why}</span>}
                      </span>
                    </div>
                  ))}
                  {signInList.length > SIGN_INS_SHOWN && (
                    <button type="button" className="sshp-link" onClick={() => setAllSignIns((all) => !all)}>
                      {allSignIns ? 'Show fewer' : `Show all ${signInList.length}`}
                    </button>
                  )}
                </div>
              )}
        </section>
      )}

      <section className="sshp-section">
        <h4>Who may connect</h4>
        <div className="sshp-choices" role="radiogroup" aria-label="Who may connect">
          <button type="button" role="radio" aria-checked={scope === 'networks'} className={`sshp-choice${scope === 'networks' ? ' is-on' : ''}`} onClick={() => setScope('networks')}>
            <Network size={18} className="sshp-choice-icon" aria-hidden="true" />
            <b>Every device on {mine}</b>
            <span>Your phone, laptop and other computers signed in to {yours}. Nothing on the internet or your local network.</span>
          </button>
          <button type="button" role="radio" aria-checked={scope === 'devices'} className={`sshp-choice${scope === 'devices' ? ' is-on' : ''}`} onClick={() => setScope('devices')}>
            <ListChecks size={18} className="sshp-choice-icon" aria-hidden="true" />
            <b>Only the devices I pick</b>
            <span>A short list of your own devices, and nothing else, even on {yours}.</span>
          </button>
        </div>
        {scope === 'devices' && (
          <div className="sshp-devices">
            {devices.length === 0 && (listing.length > 0 || unlisted.length === 0) && (
              <p className="sshp-hint sshp-devices-wide">
                {listed(listing.length ? listing : ['Tailscale'])} {listing.length > 1 ? 'show' : 'shows'} no other devices. Add an address below.
              </p>
            )}
            {unlisted.length > 0 && (
              <p className="sshp-hint sshp-devices-wide">
                {listing.length
                  ? `A device on ${listed(unlisted.map((card) => card.name), 'or')} is added below, by the address ${cardClients} shows for it.`
                  : `Add each device by the address ${cardClients} shows for it.`}
              </p>
            )}
            {devices.map(({ key, peer, network }) => {
              const on = picked.has(key);
              const address = peer.ips.find((ip) => ip.includes('.')) ?? peer.ips[0];
              return (
                <label key={key} className={`sshp-device${on ? ' is-on' : ''}${peer.online ? '' : ' is-offline'}`}>
                  <input type="checkbox" className="sshp-device-box" checked={on} onChange={() => setPicked((current) => {
                    const next = new Set(current);
                    if (on) next.delete(key); else next.add(key);
                    return next;
                  })} />
                  <span className="sshp-device-icon" aria-hidden="true">{deviceIcon(peer.os)}</span>
                  <span className="sshp-device-txt">
                    <b>{peer.name || address}</b>
                    <code>{address}</code>
                    <span><i className={`sshp-dot is-${peer.online ? 'good' : 'off'}`} />{peer.online ? 'Online' : 'Offline'}{peer.os ? `, ${peer.os}` : ''}{listing.length > 1 ? ` · ${network}` : ''}</span>
                  </span>
                  <span className="sshp-device-check" aria-hidden="true"><Check size={12} strokeWidth={3} /></span>
                </label>
              );
            })}
            {extra.map((address) => (
              <span key={address} className="sshp-device is-on is-extra">
                <span className="sshp-device-icon" aria-hidden="true"><Monitor size={18} strokeWidth={1.7} /></span>
                <span className="sshp-device-txt"><b>Address</b><code>{address}</code></span>
                <button type="button" className="sshp-x is-small" onClick={() => setExtra((list) => list.filter((a) => a !== address))} aria-label={`Remove ${address}`}><X size={13} /></button>
              </span>
            ))}
            <form className="sshp-add sshp-devices-wide" onSubmit={(e) => { e.preventDefault(); const a = typing.trim(); if (a && !extra.includes(a)) setExtra([...extra, a]); setTyping(''); }}>
              <input className="sshp-input is-mono" value={typing} placeholder={`Another address, such as ${typed}`} spellCheck={false} onChange={(e) => setTyping(e.target.value)} />
              <button type="submit" className="stg-btn" disabled={!typing.trim()}><Plus size={14} aria-hidden="true" />Add</button>
            </form>
          </div>
        )}
      </section>

      <section className="sshp-section">
        <h4><KeyRound size={14} aria-hidden="true" />Keys to let in <span>optional</span></h4>
        <textarea
          className="sshp-input is-mono sshp-keys" rows={2} value={keys} spellCheck={false}
          placeholder="Paste the public key of the computer that will connect: the one line from its id_ed25519.pub. One per line."
          onChange={(e) => setKeys(e.target.value)}
        />
        <label className={`sshp-check${keyLines.length ? '' : ' is-off'}`}>
          <input type="checkbox" checked={keysOnly && keyLines.length > 0} disabled={!keyLines.length} onChange={(e) => setKeysOnly(e.target.checked)} />
          <span><b>Only keys, no passwords</b> Nobody can get in by guessing a password. Turn this on once you have signed in with your key at least once.</span>
        </label>
      </section>

      {error && <p className="sshp-error" role="alert">{error}</p>}

      {result?.ok && (
        <section className="sshp-ready">
          <p className="sshp-done"><ShieldCheck size={16} aria-hidden="true" />This computer is ready.</p>
          {(connect || connectCards.length > 0) && (
            <>
              <span className="sshp-hint">On your other computer, open it with:</span>
              {[connect, connectByName, ...connectCards.map((one) => one.line)].filter(Boolean).map((line) => (
                <span key={line} className="sshp-line">
                  <code>{line}</code>
                  <button type="button" className="stg-btn" onClick={() => { copyText(line); setCopied(line); }}>
                    {copied === line ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}{copied === line ? 'Copied' : 'Copy'}
                  </button>
                </span>
              ))}
              <span className="sshp-hint">
                {connectByName ? 'The name works when MagicDNS is on in Tailscale. ' : ''}
                {connectCards.map((one) => `${one.card.address} is this computer on ${one.card.name}. `).join('')}
                In SpaleStudio on that computer, save this one under <b>On another computer</b>.
              </span>
            </>
          )}
        </section>
      )}
      {result && result.log.length > 0 && (
        <details className="sshp-more" open={!result.ok}>
          <summary>What was done</summary>
          <ul>{result.log.map((line, i) => <li key={i}>{line}</li>)}</ul>
        </details>
      )}

      <div className="sshp-ft">
        <button type="button" className="stg-btn is-primary" disabled={!canApply} onClick={() => void apply()}>
          {busy ? <RefreshCw size={14} className="sshp-spin" aria-hidden="true" /> : <ShieldCheck size={14} aria-hidden="true" />}
          {busy ? 'Setting it up' : result?.ok ? 'Set it up again' : 'Set it up'}
        </button>
        <span className="sshp-hint">
          {!networkOn ? `${couldBeOn} has to be on first.`
            : addresses.length === 0 ? 'Pick at least one device.'
            : busy ? 'Approve the Windows prompt. Installing the server can take a few minutes.'
            : 'Windows asks for permission once.'}
        </span>
        <button type="button" className="stg-btn is-ghost sshp-ft-end" onClick={() => void read()} disabled={reading || busy}>
          <RefreshCw size={14} aria-hidden="true" className={reading ? 'sshp-spin' : undefined} />Read again
        </button>
        <button type="button" className="stg-btn is-ghost" onClick={onClose}>Close</button>
      </div>
    </div>
  );
};

const StatusCard: React.FC<{ icon: React.ReactNode; label: string; value: string; hint: string; tone: Tone; action?: React.ReactNode }> = ({ icon, label, value, hint, tone, action }) => (
  <div className={`sshp-stat is-${tone}`}>
    <span className="sshp-stat-icon" aria-hidden="true">{icon}</span>
    <span className="sshp-stat-txt">
      <span className="sshp-stat-label">{label}</span>
      <b>{value}</b>
      <span className="sshp-hint">{hint}</span>
      {action}
    </span>
  </div>
);
