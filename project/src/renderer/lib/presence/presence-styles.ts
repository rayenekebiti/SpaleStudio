import { useEffect } from 'react';
import { PRESENCE_TINT_MS } from './decay';


export const PRESENCE_STYLE_ID = 'spale-presence-styles';

export const presenceStylesheet = `
  .cm-layer.spres-layer { pointer-events: none; }
  .cm-content .spres-unrevealed { visibility: hidden; }

  .spres-caret {
    position: absolute; top: 0; left: 0;
    display: block;
    pointer-events: none; white-space: nowrap;
    transform: translate(0, 0);
    transition: transform 120ms var(--ease-out), opacity var(--dur-normal) var(--ease-out);
  }
  .spres-caret[data-live='true'] { transition: none; }
  .spres-bar {
    position: absolute; top: 0; bottom: 0; left: 0;
    width: 2px; border-radius: 1px;
    background: var(--spres-tone, var(--text-tertiary));
  }
  .spres-caret[data-fidelity='save'] .spres-bar {
    background: repeating-linear-gradient(
      to bottom,
      var(--spres-tone, var(--text-tertiary)) 0 3px,
      transparent 3px 6px
    );
  }
  .spres-flag {
    position: absolute; bottom: 100%; left: var(--spres-flag-offset, -5px);
    max-width: 176px; overflow: hidden; text-overflow: ellipsis;
    margin-bottom: 3px; padding: 1px 7px;
    border: 1px solid color-mix(in srgb, var(--spres-tone, var(--text-tertiary)) 65%, var(--bg-primary));
    border-radius: 5px 5px 5px 0;
    font-family: var(--font-sans); font-size: 11px; line-height: 16px;
    font-weight: 600; letter-spacing: 0.01em;
    color: var(--text-primary);
    background: color-mix(in srgb, var(--spres-tone, var(--text-tertiary)) 16%, var(--bg-primary));
    box-shadow: 0 2px 6px color-mix(in srgb, var(--bg-primary) 60%, transparent);
    opacity: 1;
    transition: opacity var(--dur-normal) var(--ease-out);
  }
  .spres-flag::after {
    content: ''; position: absolute; left: 3px; top: 100%;
    border: 4px solid transparent; border-top: 5px solid var(--spres-tone, var(--text-tertiary)); border-bottom: 0;
  }
  .spres-caret[data-fidelity='save'] .spres-flag { opacity: 0.85; }
  .spres-caret[data-flag='off'] .spres-flag { opacity: 0; }

  .spres-caret[data-muted='true'] { opacity: 0.35; }

  .spres-caret[data-tier='recent']:not([data-muted='true']) { opacity: 0.7; }
  .spres-caret[data-tier='fading']:not([data-muted='true']) { opacity: 0.45; }

  .spres-tint {
    position: absolute; top: 0; left: 0; pointer-events: none;
    background: color-mix(in srgb, var(--spres-tone, var(--text-tertiary)) 6%, transparent);
    animation: spres-tint ${PRESENCE_TINT_MS}ms linear forwards;
  }
  @keyframes spres-tint {
    from { opacity: 1; }
    to { opacity: 0; }
  }

  .exp-presence {
    flex-shrink: 0; width: 30px; margin-left: 2px;
    display: flex; align-items: center; justify-content: flex-end; gap: 2px;
    font-size: 9px; line-height: 1; color: var(--text-quaternary);
    font-variant-numeric: tabular-nums; overflow: hidden;
  }
  .spres-dot {
    width: 5px; height: 5px; border-radius: 50%; flex-shrink: 0;
    background: var(--spres-tone, var(--text-tertiary));
    animation: spres-in var(--dur-quick) var(--ease-out) both;
  }
  .spres-ring {
    width: 6px; height: 6px; border-radius: 50%; flex-shrink: 0;
    border: 1px solid var(--spres-tone, var(--text-tertiary));
    animation: spres-in var(--dur-quick) var(--ease-out) both;
  }
  .spres-more { color: var(--text-quaternary); }
  @keyframes spres-in {
    from { opacity: 0; transform: scale(0.6); }
    to { opacity: 1; transform: scale(1); }
  }
  .exp-presence[data-muted='true'] { opacity: 0.45; }
  .exp-presence[data-tier='recent']:not([data-muted='true']) { opacity: 0.7; }
  .exp-presence[data-tier='fading']:not([data-muted='true']) { opacity: 0.45; }

  .rpe-here {
    position: relative; flex-shrink: 0;
    font-family: var(--font-sans); font-size: 11px; color: var(--text-tertiary);
    cursor: default;
  }
  .rpe-here[data-tier='recent'] { opacity: 0.7; }
  .rpe-here[data-tier='fading'] { opacity: 0.45; }
  .rpe-here-list {
    position: absolute; top: calc(100% + 4px); right: 0; z-index: 30;
    min-width: 150px; padding: 5px 0; border-radius: var(--radius-md, 8px);
    background: var(--bg-surface, var(--bg-secondary));
    border: 1px solid var(--border-primary);
    box-shadow: var(--lift-mid, 0 4px 12px rgba(0, 0, 0, 0.2));
    opacity: 0; transform: translateY(-2px); pointer-events: none;
    transition: opacity var(--dur-quick) var(--ease-out), transform var(--dur-quick) var(--ease-out);
  }
  .rpe-here:hover .rpe-here-list, .rpe-here:focus-within .rpe-here-list {
    opacity: 1; transform: translateY(0);
  }
  .rpe-here-row {
    display: flex; align-items: center; gap: 6px; padding: 3px 9px;
    font-size: 11px; color: var(--text-secondary); white-space: nowrap;
  }
  .rpe-here-what { color: var(--text-quaternary); font-size: 10px; }

  .rpe-strip { display: flex; align-items: center; gap: 4px; min-width: 0; overflow: hidden; }
  .rpe-who {
    display: inline-flex; align-items: center; gap: 4px; flex-shrink: 0;
    max-width: 118px; height: 18px; padding: 0 5px;
    border: 0; border-radius: 3px; background: none; cursor: pointer;
    font-family: var(--font-sans); font-size: 10.5px; color: var(--text-tertiary);
    transition: color var(--dur-fast) var(--ease-out), background-color var(--dur-fast) var(--ease-out);
  }
  .rpe-who:hover { color: var(--text-primary); background: var(--bg-hover); }
  .rpe-who[data-following='true'] { color: var(--text-primary); background: var(--bg-active); }
  .rpe-who[data-tier='recent'] { opacity: 0.7; }
  .rpe-who[data-tier='fading'] { opacity: 0.45; }
  .rpe-who-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .rpe-strip .rpe-who { min-width: 0; flex-shrink: 1; }
  .rpe-strip .rpe-more { flex-shrink: 0; }
  .zenith-ctx-menu:has([data-focus-agent]) { max-height: min(360px, calc(100vh - 16px)); max-width: calc(100vw - 16px); overflow-y: auto; }
  .rpe-more {
    flex-shrink: 0; padding: 0 2px;
    font-family: var(--font-sans); font-size: 10.5px; color: var(--text-quaternary);
    font-variant-numeric: tabular-nums;
  }

  .rpe-follow-off {
    display: flex; align-items: center; gap: 6px; flex-shrink: 0;
    font-family: var(--font-sans); font-size: 10.5px; color: var(--text-quaternary);
  }
  .rpe-follow-resume {
    border: 0; background: none; padding: 0; cursor: pointer;
    font: inherit; color: var(--text-tertiary); text-decoration: underline;
    text-underline-offset: 2px;
  }
  .rpe-follow-resume:hover { color: var(--text-primary); }

  .rpe-node > .rpe-node-name { flex: 1; min-width: 0; }
  .rpe-node .exp-presence { width: 26px; margin-left: 4px; }

  .spres-caret[data-focus='true'] .spres-flag { opacity: 1; }
  .spres-caret[data-focus='true'] .spres-bar { width: 3px; }
  .spres-caret[data-focus='true'][data-tier='active'] { opacity: 1; }
  .spres-tint[data-focus='true'] {
    background: color-mix(in srgb, var(--spres-tone, var(--text-tertiary)) 10%, transparent);
    box-shadow: inset 3px 0 var(--spres-tone, var(--text-tertiary));
    animation: none;
  }

  [data-low-cpu] .spres-tint { display: none; }
  [data-low-cpu] .spres-caret { transition: none; }
  [data-low-cpu] .spres-tint[data-focus='true'] { display: block; }

  @media (prefers-reduced-motion: reduce) {
    .spres-caret { transition: none; }
    .spres-dot, .spres-ring { animation: none; }
    .spres-flag { transition: none; }
    .spres-tint { display: none; }
    .spres-tint[data-focus='true'] { display: block; }
    .rpe-here-list { transition: none; }
  }
`;

export function usePresenceStyles(): void {
  useEffect(() => {
    if (document.getElementById(PRESENCE_STYLE_ID)) return;
    const el = document.createElement('style');
    el.id = PRESENCE_STYLE_ID;
    el.textContent = presenceStylesheet;
    document.head.appendChild(el);
  }, []);
}
