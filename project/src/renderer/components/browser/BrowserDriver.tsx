import React, { useEffect, useRef, useState } from 'react';
import { decideSwarmPermission, permissionView, setSwarmPermission } from '../../lib/swarm/permission-policy';
import { OpenMark, openMarkKind } from '../layout/open-marks';
import { useChatStore } from '../../stores/chat-store';
import { useToastStore } from '../../stores/toast-store';
import type { BrowserBridgeState } from '../../../shared/types';


const FACES = ['#6C7BE0', '#2F9E7B', '#E8703A', '#B05CD6', '#C8901A', '#3B8FD0'];
const MOST_FACES = 3;

export function workingWords(names: readonly string[]): [string, string] {
  if (names.length === 1) return [names[0], 'is working'];
  if (names.length === 2) return [`${names[0]} and ${names[1]}`, 'working'];
  if (names.length === 3) return [names.join(', '), 'working'];
  return [`${names.length} agents`, 'working'];
}

export function preparingWords(names: readonly string[]): [string, string] {
  if (names.length === 1) return [names[0], 'is preparing to use your Browser'];
  return [names.length === 2 ? `${names[0]} and ${names[1]}` : names.join(', '), 'are preparing to use your Browser'];
}

const faceColour = (name: string): string => {
  let sum = 0;
  for (const c of name) sum = (sum * 31 + c.charCodeAt(0)) % 8191;
  return FACES[sum % FACES.length];
};

export function toldWords(about: string, words: string, helper = ''): string {
  const lead = helper ? `For ${helper}: ` : '';
  return about ? `${lead}About ${about} in the Browser: ${words}` : `${lead}In the Browser: ${words}`;
}

const Face: React.FC<{ cli: string; colour: string }> = ({ cli, colour }) => (
  <>
    <OpenMark kind={openMarkKind(cli)} size={16} className="sb-face-art" />
    <span className="sb-face-mark" style={{ background: colour }} />
  </>
);

const Status: React.FC<{ text: string; hold?: number; className?: string }> = ({ text, hold = 220, className }) => {
  const [shown, setShown] = useState(text);
  const [gone, setGone] = useState<string | null>(null);
  const [turn, setTurn] = useState(0);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    if (timer.current || text === shown) return;
    setGone(shown);
    setShown(text);
    timer.current = window.setTimeout(() => {
      timer.current = 0;
      setGone(null);
      setTurn((n) => n + 1);
    }, hold);
  }, [text, shown, turn, hold]);
  return (
    <span className={className ? `sb-status ${className}` : 'sb-status'}>
      {gone ? <span key={`was ${gone}`} className="sb-status-out">{gone}</span> : null}
      <span key={shown} className="sb-status-in">{shown}</span>
    </span>
  );
};

const CHAT = 'chat-browser:';

async function tellAgent(id: string, text: string): Promise<boolean> {
  if (id.startsWith(CHAT)) return useChatStore.getState().send(id.slice(CHAT.length), text);
  return (await window.spalestudio.agentBusSend(id, text)).ok;
}

export const BrowserDriver: React.FC<{ workspaceKey: string }> = ({ workspaceKey }) => {
  const [state, setState] = useState<BrowserBridgeState | null>(null);
  const [busy, setBusy] = useState(false);
  const [telling, setTelling] = useState<{ id: string; name: string; job: string; cli: string; about: string } | null>(null);
  const [words, setWords] = useState('');
  const [sent, setSent] = useState<{ name: string; cli: string } | null>(null);
  const [listOpen, setListOpen] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const closeTelling = useRef(() => {});
  closeTelling.current = () => {
    setTelling(null);
    setWords('');
    void window.spalestudio.browserBridgeRelease?.(workspaceKey);
  };
  useEffect(() => {
    if (telling) field.current?.focus();
  }, [telling]);
  const open = !!telling;
  useEffect(() => {
    if (!open) return;
    const elsewhere = (e: PointerEvent) => { if (!form.current?.contains(e.target as Node)) closeTelling.current(); };
    document.addEventListener('pointerdown', elsewhere, true);
    return () => document.removeEventListener('pointerdown', elsewhere, true);
  }, [open]);
  useEffect(() => {
    if (!sent) return;
    const done = setTimeout(() => setSent(null), 2200);
    return () => clearTimeout(done);
  }, [sent]);
  useEffect(() => {
    setTelling(null);
    return window.spalestudio.onBrowserBridgePoint?.((point) => {
      if (point.workspaceId !== workspaceKey) return;
      if (point.closed) closeTelling.current();
      else setTelling({ id: point.id, name: point.name, job: point.job, cli: point.cli, about: point.about });
    });
  }, [workspaceKey]);
  useEffect(() => {
    let live = true;
    setState(null);
    void window.spalestudio.browserBridgeStatus?.().then((list) => {
      if (live) setState(list.find((d) => d.workspaceId === workspaceKey) ?? null);
    });
    const off = window.spalestudio.onBrowserBridge?.((s) => {
      if (s.workspaceId === workspaceKey) setState(s);
    });
    return () => {
      live = false;
      off?.();
    };
  }, [workspaceKey]);
  const asking = state?.asking[0];
  if (asking) {
    const answer = async (allow: boolean, always = false) => {
      setBusy(true);
      try {
        if (always) await setSwarmPermission('workspace.browserControl', 'allow');
        const request = permissionView().snapshot.requests.find((r) => r.id === asking.id);
        await (request ? decideSwarmPermission(request, allow) : window.spalestudio.swarmPermissionsDecide?.(asking.id, allow));
      } catch (e) {
        useToastStore.getState().addToast('error', e instanceof Error ? e.message : 'That answer did not go through. Try again.');
      } finally {
        setBusy(false);
      }
    };
    return (
      <div className="sb-driver-band">
        <div className="sb-driver sb-driver-ask" role="group" aria-label={`${asking.name} wants to use this Browser`} title={`${asking.name} wants to use this Browser`}>
          <span className="sb-driver-faces" aria-hidden="true">
            <i className="sb-driver-face sb-face"><Face cli={asking.cli} colour={faceColour(asking.name)} /></i>
          </span>
          <span className="sb-driver-who" aria-hidden="true">
            <span className="sb-driver-names">{asking.name}</span>
            <span className="sb-driver-verb">wants to use this Browser</span>
            <span className="sb-driver-short">asks</span>
          </span>
          <span className="sb-driver-answers">
            <button type="button" className="sb-driver-stop sb-driver-yes" disabled={busy} onClick={() => void answer(true)}>Allow</button>
            <button type="button" className="sb-driver-stop sb-driver-always" disabled={busy} onClick={() => void answer(true, true)}>Always<span className="sb-driver-long"> allow</span></button>
            <button type="button" className="sb-driver-stop" disabled={busy} onClick={() => void answer(false)}>Not now</button>
          </span>
        </div>
      </div>
    );
  }
  if (telling) {
    const close = () => closeTelling.current();
    const send = async (e: React.FormEvent) => {
      e.preventDefault();
      const said = words.trim();
      if (!said || busy) return;
      setBusy(true);
      try {
        const helper = state?.ids[telling.name] ? '' : telling.job ? `${telling.name} (${telling.job})` : telling.name;
        if (!(await tellAgent(telling.id, toldWords(telling.about, said, helper)))) throw new Error(`${telling.name} is not running any more. Your words are still here.`);
        setSent({ name: telling.name, cli: telling.cli });
        close();
      } catch (error) {
        useToastStore.getState().addToast('error', error instanceof Error ? error.message : 'That did not reach the agent. Your words are still here.');
      } finally {
        setBusy(false);
      }
    };
    return (
      <div className="sb-driver-band">
        <form ref={form} className="sb-driver sb-driver-tell" onSubmit={(e) => void send(e)}>
          <span className="sb-driver-faces" aria-hidden="true">
            <i className="sb-driver-face sb-face"><Face cli={telling.cli} colour={state?.crew.find((row) => row.name === telling.name)?.colour ?? faceColour(telling.name)} /></i>
          </span>
          {telling.about ? <span className="sb-driver-about" title={telling.about}>{telling.about}</span> : null}
          <input
            ref={field}
            className="sb-driver-field"
            value={words}
            maxLength={2000}
            placeholder={`Tell ${telling.name} what to change`}
            aria-label={`Tell ${telling.name} what to change`}
            onChange={(e) => setWords(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); close(); } }}
          />
          <button type="submit" className="sb-driver-stop sb-driver-yes" disabled={busy || !words.trim()}>Send</button>
          <button type="button" className="sb-driver-stop sb-driver-close" onClick={close}>Cancel</button>
        </form>
      </div>
    );
  }
  if (sent) {
    return (
      <div className="sb-driver-band">
        <div className="sb-driver" role="status">
          <span className="sb-driver-faces" aria-hidden="true">
            <i className="sb-driver-face sb-face"><Face cli={sent.cli} colour={faceColour(sent.name)} /></i>
          </span>
          <span className="sb-driver-who"><span className="sb-driver-verb sb-driver-sent">{`Sent to ${sent.name}`}</span></span>
        </div>
      </div>
    );
  }
  const working = state?.agents ?? [];
  const preparing = !working.length;
  const names = preparing ? state?.preparing ?? [] : working;
  if (!names.length) return null;
  const [who, verb] = preparing ? preparingWords(names) : workingWords(names);
  const crew = state?.crew ?? [];
  const colourOf = (name: string) => crew.find((row) => row.name === name)?.colour ?? faceColour(name);
  const cliOf = (name: string) => crew.find((row) => row.name === name)?.cli ?? '';
  const tell = (name: string) => {
    const row = crew.find((worker) => worker.name === name);
    const id = state?.ids[name] ?? row?.id;
    if (id) setTelling({ id, name, job: row?.job ?? '', cli: row?.cli ?? '', about: '' });
  };
  const listing = crew.length > 1 && !preparing;
  const steady = [...crew].sort((a, b) => a.key - b.key);
  const faces = listing ? steady.map((row) => row.name) : names;
  const latest = crew[0];
  const live = !preparing && latest ? (listing ? `${latest.name}: ${latest.doing}` : latest.doing) : '';
  const line = (
    <span className="sb-driver-who" aria-hidden="true">
      <span className="sb-driver-names">{who}</span>
      <span className="sb-driver-verb">{verb}</span>
      {live ? <Status text={live} hold={listing ? 900 : 300} className="sb-driver-live" /> : null}
      <span className="sb-driver-count">{preparing ? `${names.length} preparing` : `${names.length} working`}</span>
      {preparing ? <span className="sb-driver-short">preparing</span> : null}
    </span>
  );
  return (
    <div className="sb-driver-band">
      {listing && listOpen ? (
        <ul className="sb-crew" aria-label="Everyone at work in this Browser">
          {steady.map((row) => (
            <li key={row.key}>
              <button type="button" className="sb-crew-row" title={row.job ? `Tell ${row.name}: ${row.job}` : `Tell ${row.name}`} onClick={() => tell(row.name)}>
                <span className="sb-crew-face sb-face"><Face cli={row.cli} colour={row.colour} /></span>
                <span className="sb-crew-name">{row.name}</span>
                <Status text={row.doing} hold={500} className="sb-crew-doing" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className={preparing ? 'sb-driver sb-driver-preparing' : 'sb-driver'} role="status" title={`${who} ${verb}`} aria-label={`${who} ${verb}`} data-many={names.length > 1 ? '' : undefined} data-live={live ? '' : undefined}>
        {listing ? (
          <button type="button" className="sb-crew-open" aria-expanded={listOpen} aria-label={listOpen ? 'Hide who is at work' : 'See who is at work'} onClick={() => setListOpen(!listOpen)}>
            <span className="sb-driver-faces">
              {faces.slice(0, MOST_FACES).map((name) => <i key={name} className="sb-driver-face sb-face"><Face cli={cliOf(name)} colour={colourOf(name)} /></i>)}
            </span>
            {line}
          </button>
        ) : (
          <>
            <span className="sb-driver-faces">
              {names.slice(0, MOST_FACES).map((name) => (
                <button key={name} type="button" className="sb-driver-face sb-face" title={`Tell ${name}`} aria-label={`Tell ${name}`} onClick={() => tell(name)}><Face cli={cliOf(name)} colour={colourOf(name)} /></button>
              ))}
            </span>
            {line}
          </>
        )}
        <span className="sb-driver-answers">
          {preparing ? null : <button type="button" className="sb-driver-stop sb-driver-tell-open" onClick={() => tell(names[0])}>Tell</button>}
          <button type="button" className="sb-driver-stop" onClick={() => void window.spalestudio.browserBridgeStop?.(workspaceKey)}>Stop</button>
        </span>
      </div>
    </div>
  );
};
