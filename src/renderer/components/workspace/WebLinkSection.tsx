import React, { useCallback, useEffect, useState } from 'react';
import { Copy, ExternalLink, Globe, Link2, RefreshCw, SquareTerminal } from 'lucide-react';
import type { WebLinkStatus } from '../../../shared/types';

const reason = (failure: unknown) => String((failure as Error)?.message ?? failure).replace(/^Error:\s*/, '');
const pagesOpen = (count: number) => (count === 0 ? 'No page is open.' : count === 1 ? '1 page is open.' : `${count} pages are open.`);

/** SpaleStudio in a browser: the switch, the link with its key, and how to reach it from another computer. */
export const WebLinkSection: React.FC = () => {
  const [state, setState] = useState<WebLinkStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const read = useCallback(() => {
    void window.spalestudio.webLinkStatus?.().then(setState).catch(() => setState(null));
  }, []);
  useEffect(() => { read(); }, [read]);
  const on = !!state?.on;
  // The count of open pages changes from outside this screen, so it is read again while web access is on.
  useEffect(() => {
    if (!on) return undefined;
    const timer = setInterval(read, 3000);
    return () => clearInterval(timer);
  }, [on, read]);
  useEffect(() => {
    if (!copied) return undefined;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);
  if (!state) return null;
  const app = window.spalestudio;
  const change = async (step: () => Promise<WebLinkStatus> | undefined) => {
    if (busy) return;
    setBusy(true); setError('');
    try { const next = await step(); if (next) setState(next); }
    catch (failure) { setError(reason(failure)); read(); }
    finally { setBusy(false); }
  };
  const link = state.running ? state.link : null;
  const port = state.port ?? 47657;
  return (
    <section className="sss-sec">
      <header className="sss-sec-hd">
        <h3>In a browser</h3>
        {link && <span className="sss-meta">{pagesOpen(state.pages)}</span>}
      </header>
      <div className="sss-list">
        <label className="sss-line is-toggle">
          <span className="sss-glyph" aria-hidden="true"><Globe size={14} strokeWidth={1.8} /></span>
          <span className="sss-id">
            <b>Open SpaleStudio in a browser</b>
            <span className="sss-hint">
              {state.on
                ? 'Anyone with the link can do what you can do in SpaleStudio. Keep it like a password.'
                : 'A page in your browser that does what SpaleStudio does here. Nothing listens while this is off.'}
            </span>
          </span>
          <input type="checkbox" className="sss-switch" checked={state.on} disabled={busy} aria-label="Open SpaleStudio in a browser"
            onChange={(e) => { const next = e.target.checked; void change(() => app.webLinkSet?.(next)); }} />
        </label>
        {link && (
          <div className="sss-line">
            <span className="sss-glyph" aria-hidden="true"><Link2 size={14} strokeWidth={1.8} /></span>
            <span className="sss-id">
              <b>Your link</b>
              <code title={link}>{link}</code>
            </span>
            <button type="button" className="sss-btn" onClick={() => { app.clipboardWriteText(link); setCopied(true); }}>
              <Copy size={13} />{copied ? 'Copied' : 'Copy'}
            </button>
            <button type="button" className="sss-btn" onClick={() => void app.openExternalUrl(link)}><ExternalLink size={13} />Open</button>
            <button type="button" className="sss-btn is-ghost" disabled={busy} onClick={() => void change(() => app.webLinkNewKey?.())}>
              <RefreshCw size={13} />New link
            </button>
          </div>
        )}
        {link && (
          <div className="sss-line">
            <span className="sss-glyph" aria-hidden="true"><SquareTerminal size={14} strokeWidth={1.8} /></span>
            <span className="sss-id">
              <b>From another computer</b>
              <span className="sss-hint">The link works on this computer. On another one, forward its port with ssh first, then open the same link there.</span>
              <code>{`ssh -N -L ${port}:127.0.0.1:${port} <you>@<this computer>`}</code>
            </span>
          </div>
        )}
        {state.on && !state.running && state.error && <p className="sss-error" role="alert">{state.error}</p>}
        {error && <p className="sss-error" role="alert">{error}</p>}
      </div>
    </section>
  );
};
