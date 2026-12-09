import React, { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { Key, KeyRound, Lock, X } from 'lucide-react';
import { useSuppressNativeOverlay } from '../browser/browser-store';
import { nativeNotifyUnlessMuted } from '../../stores/notification-store';
import { agentSecretSubscribe, agentSecretView, answerAgentSecret, askerName, clearAgentSecretError, forgetAgentSecret, loadAgentSecrets } from '../../lib/agent-secrets';
import type { AgentSecretAnswer, AgentSecretRequest, AgentSecretSavedKey } from '../../../shared/agent-secret-types';
import './agent-secret-card.css';

const closesAt = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

const KEY_TONE = { '--tone': '#FFB26B' } as React.CSSProperties;

const STEP_HOLD_MS = 800;

const SEVERAL_LINES = 'That has more than one line, so nothing was pasted. This card takes one line.';

const severalLines = (text: string) => /[\r\n]/.test(text.replace(/[\r\n]+$/, ''));

const reveal = (words: HTMLElement | null) => { words?.scrollIntoView({ block: 'nearest' }); };

function TimeLeft({ until }: { until: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, []);
  const seconds = Math.max(0, Math.ceil((until - now) / 1000));
  const closes = `Closes at ${closesAt(until)}`;
  return <span className="agent-secret-left" role="timer" aria-label={closes} title={closes}>{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</span>;
}

function SecretForm({ request, open, saved, busy, error, onGone }: { request: AgentSecretRequest; open: boolean; saved: AgentSecretSavedKey[]; busy: boolean; error: string; onGone: () => void }) {
  const field = useRef<HTMLInputElement>(null);
  const [filled, setFilled] = useState(false);
  const [spaced, setSpaced] = useState(false);
  const [refused, setRefused] = useState('');
  const [keep, setKeep] = useState(false);
  const [picked, setPicked] = useState<AgentSecretSavedKey | null>(null);
  const [forgetting, setForgetting] = useState<AgentSecretSavedKey | null>(null);
  const [armed, setArmed] = useState(false);
  const [sending, setSending] = useState(false);
  const [ended, setEnded] = useState('');
  const typed = useRef(false);
  const card = useRef<HTMLDivElement>(null);
  const asker = askerName(request);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const hold = (e: FocusEvent) => {
      const target = e.target as Element | null;
      if (card.current?.contains(target) || target?.closest?.('.legal-runtime-cover')) return;
      card.current?.focus();
    };
    window.addEventListener('focusin', hold, true);
    card.current?.focus();
    return () => {
      window.removeEventListener('focusin', hold, true);
      if (previous?.isConnected) previous.focus();
    };
  }, []);

  useLayoutEffect(() => {
    if (open || sending) return;
    const input = field.current;
    const wrote = typed.current || !!input?.value;
    if (wrote || picked || forgetting || (input && document.activeElement === input)) {
      card.current?.focus();
      setEnded(wrote ? 'Nothing was sent, and what you typed is gone.' : 'Nothing was sent.');
    } else onGone();
  }, [open, sending, onGone]);

  useLayoutEffect(() => {
    setArmed(false);
    const timer = setTimeout(() => setArmed(true), STEP_HOLD_MS);
    return () => clearTimeout(timer);
  }, [picked, forgetting, ended]);

  useEffect(() => {
    const body = card.current;
    const refuse = (e: InputEvent) => {
      if (e.target !== field.current || !e.data || !severalLines(e.data)) return;
      e.preventDefault();
      setRefused(SEVERAL_LINES);
    };
    body?.addEventListener('beforeinput', refuse);
    return () => body?.removeEventListener('beforeinput', refuse);
  }, []);

  const dropRepeatClick = (e: React.MouseEvent) => {
    if (e.detail > 1) { e.preventDefault(); e.stopPropagation(); }
  };

  const respond = async (answer: AgentSecretAnswer) => {
    if (agentSecretView().busy) return false;
    setSending(true);
    const taken = await answerAgentSecret(request.id, answer);
    if (taken) onGone(); else setSending(false);
    return taken;
  };

  const leaveStep = () => { card.current?.focus(); setRefused(''); clearAgentSecretError(); };
  const pick = (key: AgentSecretSavedKey) => { leaveStep(); setPicked(key); };
  const askToForget = (key: AgentSecretSavedKey) => { leaveStep(); setForgetting(key); };
  const back = () => {
    leaveStep();
    if (picked) { setFilled(false); setSpaced(false); }
    setPicked(null); setForgetting(null);
  };
  const forget = () => { if (forgetting) void forgetAgentSecret(forgetting.name); back(); };

  const close = () => {
    if (!armed) return;
    if (ended) onGone(); else if (!busy) void respond({ action: 'close' });
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Copying the agent's words or selecting them types nothing.
      if (e.key.length === 1 && !((e.ctrlKey || e.metaKey) && /^[ac]$/i.test(e.key))) typed.current = true;
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      if ((picked || forgetting) && !ended) { if (!busy) back(); } else close();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  const trapTab = (e: React.KeyboardEvent) => {
    if (e.key !== 'Tab') return;
    const items = Array.from(card.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled)') ?? []);
    const first = items[0], last = items.at(-1);
    if (e.shiftKey && (document.activeElement === first || document.activeElement === card.current)) { e.preventDefault(); last?.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
  };

  const give = async () => {
    const value = field.current?.value ?? '';
    if (busy || !value.trim()) return;
    if (await respond({ action: 'give', value, keep }) && field.current) field.current.value = '';
  };

  const problem = (refused || error) ? <div ref={reveal} className="agent-secret-error" role="alert">{refused || error}</div> : null;

  return <div ref={card} className="agent-secret-card" data-copy-menu style={KEY_TONE} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="agent-secret-title" onClickCapture={dropRepeatClick} onKeyDown={trapTab}>
    <div className="agent-secret-scroll">
      <header>
        <div className="agent-secret-disc" aria-hidden="true"><KeyRound size={28} className="agent-secret-icon" /></div>
        <div>
          <h2 id="agent-secret-title"><bdi>{asker}</bdi> needs a key</h2>
          <p className="agent-secret-project"><bdi>{request.project}</bdi>{request.workspace ? <> in <bdi>{request.workspace}</bdi></> : null}</p>
        </div>
        <div className="agent-secret-corner">
          {!ended && <TimeLeft until={request.closesAt} />}
          <button className="agent-secret-close" aria-label="Close without answering" disabled={busy || !armed} onClick={close}><X size={16} /></button>
        </div>
      </header>
      <div className="agent-secret-body">
        {!ended && !forgetting && <section className="agent-secret-said" aria-label="The agent's own words">
          <p className="agent-secret-mark">The agent wrote this. Studio did not check it.</p>
          <dl className="agent-secret-ask">
            <dt>For</dt><dd className="agent-secret-words">{request.label}</dd>
            <dt>Why</dt><dd className="agent-secret-words">{request.reason}</dd>
          </dl>
        </section>}
        {ended ? <div ref={reveal} className="agent-secret-confirm agent-secret-ended" role="alert">
          <p><bdi>{asker}</bdi> stopped asking.</p>
          <span>{ended}</span>
        </div> : picked ? <>
          <div ref={reveal} className="agent-secret-confirm">
            <p>Give <strong><bdi>{picked.title}</bdi></strong> to <bdi>{asker}</bdi> for <bdi>{request.projectName}</bdi>?</p>
          </div>
          {problem}
        </> : <>
          {forgetting && <>
            <div ref={reveal} className="agent-secret-confirm">
              <p>Forget <strong><bdi>{forgetting.title}</bdi></strong>?</p>
              <span>Studio deletes it and cannot bring it back.</span>
            </div>
            {problem}
          </>}
          <div hidden={!!forgetting}>
            <label className="agent-secret-field">
              <Lock size={15} />
              <input ref={field} type="password" placeholder="Paste the key" aria-label="The key" disabled={busy} autoComplete="off" spellCheck={false} data-lpignore="true" data-1p-ignore
                onChange={e => { const value = e.target.value; setFilled(!!value.trim()); setSpaced(value !== value.trim()); setRefused(''); clearAgentSecretError(); }}
                onKeyDown={e => {
                  if (e.key === 'Enter') { e.preventDefault(); void give(); }
                  else if (e.altKey && e.key === 'F8') e.preventDefault();
                }} />
            </label>
            {!forgetting && problem}
            {spaced && <p ref={reveal} className="agent-secret-hint">Spaces at the start or end are not sent.</p>}
            <label className="agent-secret-keep">
              <input type="checkbox" role="switch" checked={keep} disabled={busy} onChange={e => setKeep(e.target.checked)} />
              <span className="agent-secret-switch" />
              <span>Keep it for next time</span>
            </label>
            {keep && <p ref={reveal} className="agent-secret-hint">It stays in Studio until you forget it, long after the file is gone. Any program on your account, an agent's shell too, could decrypt it.</p>}
            {saved.length > 0 && <div className="agent-secret-saved">
              <span>Or use</span>
              <ul>{saved.map(key => <li key={key.name}>
                <button className="agent-secret-key" disabled={busy} onClick={() => pick(key)}><Key size={13} strokeWidth={2.2} /><span>{key.title}</span></button>
                {key.forgettable && <button className="agent-secret-forget" disabled={busy || !armed} aria-label={`Forget ${key.title}`} onClick={() => askToForget(key)}>Forget</button>}
              </li>)}</ul>
            </div>}
          </div>
        </>}
      </div>
    </div>
    <footer>
      {!ended && !forgetting && <p className="agent-secret-note"><Lock size={15} /><span>Goes once, as a private file, not through chat or the terminal. Other programs on your account can read it until deleted.</span></p>}
      {ended ? <button key="ok" className="agent-secret-give" disabled={!armed} onClick={close}>OK</button>
        : picked ? <>
          <button key="back" className="agent-secret-quiet" disabled={busy} onClick={back}>Back</button>
          <button key="give-saved" className="agent-secret-give" disabled={busy || !armed} onClick={() => void respond({ action: 'saved', name: picked.name })}>Give this key</button>
        </> : forgetting ? <>
          <button key="back" className="agent-secret-quiet" disabled={busy} onClick={back}>Back</button>
          <button key="forget-saved" className="agent-secret-give" disabled={busy || !armed} onClick={forget}>Forget this key</button>
        </> : <>
          <button key="refuse" className="agent-secret-quiet" disabled={busy || !armed} onClick={() => void respond({ action: 'refuse' })}>Refuse</button>
          <button key="give" className="agent-secret-give" disabled={busy || !filled || !armed} onClick={() => void give()}>Give key</button>
        </>}
    </footer>
  </div>;
}

export function AgentSecretCard() {
  const { requests, saved, busy, error } = useSyncExternalStore(agentSecretSubscribe, agentSecretView);
  const [shown, setShown] = useState<AgentSecretRequest | null>(null);
  const first = requests[0] ?? null;
  if (!shown && first) setShown(first);
  const request = shown ?? first;
  const leave = useCallback(() => setShown(null), []);
  useSuppressNativeOverlay(!!request);

  useEffect(() => {
    void loadAgentSecrets();
    return window.spalestudio.onAgentSecretChanged?.(() => { void loadAgentSecrets(); });
  }, []);

  const announced = useRef(new Set<string>());
  useEffect(() => {
    for (const r of requests) {
      if (announced.current.has(r.id)) continue;
      announced.current.add(r.id);
      if (!document.hasFocus()) nativeNotifyUnlessMuted('An agent needs a secret', `${askerName(r)} is asking in ${r.projectName}.`);
    }
  }, [requests]);

  if (!request) return null;
  const waiting = requests.filter(r => r.id !== request.id).length;
  return createPortal(<div className={waiting > 0 ? 'agent-secret-veil agent-secret-queue' : 'agent-secret-veil'}>
    <SecretForm key={request.id} request={request} open={requests.some(r => r.id === request.id)} saved={saved} busy={busy} error={error} onGone={leave} />
    {waiting > 0 && <p className="agent-secret-more" role="status">{waiting} more waiting</p>}
  </div>, document.body);
}
