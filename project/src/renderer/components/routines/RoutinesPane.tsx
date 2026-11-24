import React, { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Plus } from 'lucide-react';
import { KindMark } from '../layout/home-marks';
import { OpenMark, openMarkKind } from '../layout/open-marks';
import { showTerminal } from '../layout/open-items';
import { AGENT_CLIS } from '../../../shared/agent-clis';
import { getHookAddonSnapshot, loadHookAddons, subscribeHookAddons } from '../../lib/addons/service';
import { cliDisplayName, useCliNames } from '../../lib/cli-names';
import { goToTarget } from '../../lib/notify';
import { resolveOpenTarget } from '../../lib/notify/route';
import type { NotifyTarget } from '../../lib/notify/types';
import { useDestinationStore } from '../../stores/destination-store';
import { useEnhancedWorkspaceStore } from '../../stores/enhanced-workspace-store';
import { useOpenWorkspacesStore } from '../../stores/open-workspaces-store';
import { useSwarmStore } from '../../stores/swarm-store';
import { useTerminalStore } from '../../stores/terminal-store';
import { useFileExplorerStore } from '../../stores/file-explorer-store';
import { useCliCapsStore } from '../../stores/cli-caps-store';
import { agendaGroups, summaryWords } from './agenda';
import { BudPicture } from './BudPicture';
import { budById, budChoiceOf, budIdOf, forgetBudChoice, nextBud, setBudChoice, settingsWords, useBudChoices, type BudChoice, type BudId } from './buds';
import { RoutineForm, type CliChoice, type SwarmChoice } from './RoutineForm';
import { RoutineRow } from './RoutineRow';
import { RoutineSheet } from './RoutineSheet';
import { agoWords, sortRoutines, type Routine } from './cadence';
import { dropFollowUp } from './follow-ups';
import { heldDraft, holdDraft } from './form-draft';
import { useKeptFocus } from './keep-focus';
import { useRoutinesStore } from './routines-store';
import type { RoutineDraft } from './routines-bridge';
import { busyRun, sendFollowUp } from './routine-runner';
import { forgetRuns, markReviewed, runsFor, useRunLog, type RunLine } from './run-log';
import { agentFace, cliSignal, signalNote, swarmAlive, terminalAlive, terminalOpen, type AgentFace } from './run-signal';
import { missingSwarmWords, swarmElsewhere } from './swarm-place';
import './routines-bridge';


const STYLE_ID = 'spale-routines-styles';

const CLOCK_MS = 30_000;

const TERMINAL_GONE = 'That run’s terminal is not open any more.';

const stylesheet = `
  .rt-root { container: rt-surface / inline-size; display: flex; flex-direction: column; height: 100%; min-height: 0; background: var(--bg-primary); color: var(--text-primary); overflow: hidden; }

  .rt-head { display: flex; align-items: center; gap: 8px; min-height: 45px; padding: 0 48px 0 15px; border-bottom: 1px solid var(--border-secondary); flex-shrink: 0; }
  .rt-head-mark { display: inline-flex; flex-shrink: 0; color: var(--text-tertiary); }
  .rt-head-title { margin: 0; font-family: var(--font-display); font-size: 13.5px; font-weight: 600; color: var(--text-primary); }
  .rt-head-summary { flex: 1; min-width: 0; margin-left: 6px; font-size: 12px; color: var(--text-tertiary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

  .rt-split { flex: 1; min-height: 0; display: grid; grid-template-columns: minmax(300px, min(42%, 470px)) minmax(0, 1fr); }
  .rt-agenda { display: flex; flex-direction: column; min-width: 0; min-height: 0; border-right: 1px solid var(--border-secondary); }
  .rt-side { display: flex; flex-direction: column; min-width: 0; min-height: 0; }
  .rt-agenda-scroll, .rt-sheet-body, .rt-form-body { scrollbar-gutter: stable; }
  .rt-agenda-scroll::-webkit-scrollbar, .rt-sheet-body::-webkit-scrollbar, .rt-form-body::-webkit-scrollbar { width: 8px; }
  .rt-agenda-scroll::-webkit-scrollbar-track, .rt-sheet-body::-webkit-scrollbar-track, .rt-form-body::-webkit-scrollbar-track { background: transparent; }
  .rt-agenda-scroll::-webkit-scrollbar-thumb, .rt-sheet-body::-webkit-scrollbar-thumb, .rt-form-body::-webkit-scrollbar-thumb { background: var(--scrollbar-thumb); border-radius: 4px; }
  .rt-agenda-scroll::-webkit-scrollbar-thumb:hover, .rt-sheet-body::-webkit-scrollbar-thumb:hover, .rt-form-body::-webkit-scrollbar-thumb:hover { background: var(--scrollbar-thumb-hover); }

  .rt-agenda-scroll { flex: 1; min-height: 0; overflow-y: auto; overflow-x: hidden; padding: 0 2px 10px 6px; }
  .rt-group-title { position: sticky; top: 0; z-index: 2; margin: 0; padding: 12px 8px 4px; background: var(--bg-primary); font-size: 11.5px; font-weight: 600; color: var(--text-tertiary); }
  .rt-group-review .rt-group-title, .rt-group-attention .rt-group-title { color: var(--text-accent); }
  .rt-agenda-none { padding: 14px 8px; }

  .rt-list { list-style: none; margin: 0; padding: 0; }
  .rt-row { position: relative; display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: start; border-radius: var(--radius-sm); transition: background-color var(--dur-fast) var(--ease-out); }
  .rt-row:hover, .rt-row:focus-within { background: var(--bg-hover); }
  .rt-row-selected, .rt-row-selected:hover, .rt-row-selected:focus-within { background: var(--bg-raised); box-shadow: inset 0 0 0 1px var(--border-secondary); }
  .rt-row-open { display: grid; grid-template-columns: 54px minmax(0, 1fr); gap: 0 8px; min-width: 0; padding: 7px 0 7px 8px; border: 0; border-radius: var(--radius-sm); background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }
  .rt-row-open-bud { grid-template-columns: 54px 46px minmax(0, 1fr); }
  .rt-row-bud { display: block; width: 46px; height: 46px; margin-top: 2px; }
  .rt-row-bud-rest { opacity: 0.72; }
  .rt-row-bud .rt-bud { width: 100%; height: 100%; }
  .rt-row-open:disabled { cursor: default; }
  .rt-row-open:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
  .rt-row-time { font-size: 12.5px; line-height: 18px; font-variant-numeric: tabular-nums; color: var(--text-secondary); }
  .rt-row-time small { display: block; font-size: 10.5px; line-height: 15px; color: var(--text-tertiary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .rt-row-text { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 1px 10px; min-width: 0; }
  .rt-row-who { grid-column: 1; grid-row: 1; display: flex; align-items: center; gap: 6px; min-width: 0; }
  .rt-row-who > strong { min-width: 0; font-size: 13px; font-weight: 550; line-height: 18px; color: var(--text-primary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .rt-mark { display: inline-flex; flex: none; color: var(--text-tertiary); }
  .rt-row-brief, .rt-row-detail { grid-column: 1 / -1; min-width: 0; font-size: 11.5px; line-height: 15px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .rt-row-brief { color: var(--text-secondary); }
  .rt-row-detail { color: var(--text-tertiary); }
  .rt-status { grid-column: 2; grid-row: 1; font-size: 11.5px; line-height: 18px; white-space: nowrap; color: var(--text-tertiary); }
  .rt-status-waiting { font-weight: 600; color: var(--text-accent); }
  .rt-row-text > .rt-status-error { grid-column: 1 / -1; grid-row: auto; margin-top: 2px; line-height: 15px; white-space: normal; overflow-wrap: anywhere; font-weight: 550; color: var(--text-accent); }
  .rt-status-quiet { color: var(--text-tertiary); }

  .rt-actions { position: absolute; top: 5px; right: 44px; z-index: 1; display: flex; align-items: center; border: 1px solid var(--border-primary); border-radius: var(--radius-sm); background: var(--bg-raised); opacity: 0; pointer-events: none; transition: opacity var(--dur-fast) var(--ease-out); }
  .rt-row:hover .rt-actions, .rt-row:focus-within .rt-actions { opacity: 1; pointer-events: auto; }
  .rt-agenda[data-locked="true"] .rt-actions { display: none; }
  .rt-agenda[data-locked="true"] .rt-row:not(.rt-row-selected):hover { background: transparent; }
  .rt-icon-btn { width: 24px; height: 24px; padding: 0; display: inline-flex; align-items: center; justify-content: center; flex: none; border: 0; border-radius: var(--radius-sm); background: transparent; color: var(--text-tertiary); cursor: pointer; transition: background-color var(--dur-fast) var(--ease-out), color var(--dur-fast) var(--ease-out); }
  .rt-icon-btn:hover:not(:disabled) { background: var(--bg-press); color: var(--text-primary); }
  .rt-icon-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; opacity: 1; }
  .rt-icon-btn:disabled { opacity: 0.45; cursor: default; }
  .rt-icon-danger:hover:not(:disabled) { color: var(--text-primary); }

  .rt-bud { display: block; user-select: none; }
  .rt-form-world { flex: 1; min-height: 0; display: flex; flex-direction: column; }
  .rt-ava { width: 72px; height: 72px; flex: none; display: grid; place-items: center; border-radius: 50%; background: color-mix(in srgb, var(--bud) 20%, var(--bg-secondary)); transition: background-color var(--dur-normal) var(--ease-soft); }
  .rt-ava-small { width: 54px; height: 54px; }
  .rt-ava-small .rt-bud { width: 62px; height: 62px; max-width: none; margin: -4px; }

  @keyframes rt-pop {
    0% { transform: translateY(18px) scale(0.86, 1.08); opacity: 0.2; }
    60% { transform: translateY(-8px) scale(1.04, 0.96); opacity: 1; }
    100% { transform: none; }
  }
  .rt-btn.rt-sel-go { min-width: 180px; min-height: 44px; padding: 0 22px; font-size: 15px; font-weight: 600; }

  .rt-switch {
    flex-shrink: 0; width: 30px; height: 17px; margin: 9px 8px 0 6px; padding: 0;
    border: 1px solid var(--border-primary); border-radius: 9px;
    background: var(--bg-tertiary); cursor: pointer;
    transition: background-color var(--dur-fast) var(--ease-out), border-color var(--dur-fast) var(--ease-out);
  }
  .rt-switch > span { display: block; width: 11px; height: 11px; margin: 0 0 0 2px; border-radius: 50%; background: var(--border-strong); transition: transform var(--dur-fast) var(--ease-out), background-color var(--dur-fast) var(--ease-out); }
  .rt-switch[aria-checked="true"] { background: var(--bg-active); border-color: var(--border-strong); }
  .rt-switch[aria-checked="true"] > span { background: var(--text-secondary); transform: translate3d(13px, 0, 0); }
  .rt-switch:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .rt-switch:disabled { opacity: 0.5; cursor: default; }

  .rt-toolbar { display: flex; align-items: center; gap: 12px; padding: 9px 14px; border-top: 1px solid var(--border-secondary); flex-shrink: 0; }
  .rt-toolbar .rt-btn { flex: none; }
  .rt-toolbar p { flex: 1; min-width: 0; margin: 0; font-size: 11px; line-height: 1.45; color: var(--text-tertiary); }

  .rt-btn {
    display: inline-flex; align-items: center; justify-content: center; gap: 6px;
    min-height: 29px; padding: 0 11px; border-radius: var(--radius-sm);
    border: 1px solid var(--border-primary); background: transparent;
    color: var(--text-secondary); font: inherit; font-size: 12px; font-weight: 550; cursor: pointer;
    white-space: nowrap;
    transition: background-color var(--dur-fast) var(--ease-out), border-color var(--dur-fast) var(--ease-out), color var(--dur-fast) var(--ease-out);
  }
  .rt-btn:hover:not(:disabled) { background: var(--bg-hover); color: var(--text-primary); }
  .rt-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  .rt-btn:disabled { opacity: 0.45; cursor: default; }
  .rt-btn-primary { background: var(--bg-active); border-color: var(--border-strong); color: var(--text-primary); }
  .rt-btn-primary:hover:not(:disabled) { background: var(--bg-selected); }
  .rt-btn-go { max-width: 260px; background: color-mix(in srgb, var(--bud) 36%, var(--bg-raised)); border-color: color-mix(in srgb, var(--bud) 66%, var(--border-primary)); color: var(--text-primary); }
  .rt-btn-go:hover:not(:disabled) { background: color-mix(in srgb, var(--bud) 28%, var(--bg-raised)); color: var(--text-primary); }
  .rt-btn-words { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
  .rt-btn-quiet { padding: 0 4px; border-color: transparent; color: var(--text-tertiary); font-size: 13px; font-weight: 400; }
  .rt-btn-quiet:hover:not(:disabled) { background: none; color: var(--text-secondary); }
  .rt-btn-danger { margin-left: auto; }
  .rt-btn-danger:hover:not(:disabled) { color: var(--text-primary); border-color: var(--border-danger); }

  .rt-link { flex: none; border: 0; padding: 0; background: none; color: var(--text-secondary); font: inherit; font-size: 11.5px; line-height: inherit; text-decoration: underline; text-decoration-color: var(--border-strong); text-underline-offset: 2px; white-space: nowrap; cursor: pointer; }
  .rt-link:hover:not(:disabled) { color: var(--text-primary); text-decoration-color: currentColor; }
  .rt-link:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .rt-link:disabled { opacity: 0.45; cursor: default; }
  .rt-link-inline { margin-left: 10px; }

  .rt-feedback { display: flex; align-items: center; gap: 8px; min-height: 32px; padding: 6px 15px; font-size: 11.5px; line-height: 1.4; color: var(--text-secondary); border-bottom: 1px solid var(--border-secondary); flex-shrink: 0; }
  .rt-feedback > span { flex: 1; min-width: 0; overflow-wrap: anywhere; }
  .rt-feedback-error { color: var(--text-primary); background: var(--bg-raised); }
  .rt-feedback button { flex: none; border: 0; padding: 2px 4px; background: transparent; color: var(--text-primary); font: inherit; font-size: 11px; font-weight: 600; cursor: pointer; }
  .rt-feedback button:hover { text-decoration: underline; }

  .rt-loading { width: min(470px, 100%); padding: 16px 14px; }
  .rt-loading-row { display: grid; grid-template-columns: 54px minmax(0, 1fr); gap: 7px 8px; padding: 9px 0; }
  .rt-loading-row i { display: block; width: 62%; height: 8px; border-radius: 3px; background: var(--bg-tertiary); }
  .rt-loading-row i:first-child { grid-row: 1 / span 2; width: 34px; }
  .rt-loading-row i:last-child { grid-column: 2; width: 40%; height: 6px; }

  .rt-empty { flex: 1; min-height: 0; padding: 40px max(24px, 50% - 230px) 24px; overflow: auto; }
  .rt-empty-title { margin: 0; font-family: var(--font-display); font-size: 15px; font-weight: 600; color: var(--text-primary); }
  .rt-empty-body { margin: 6px 0 14px; font-size: 12.5px; line-height: 1.55; color: var(--text-tertiary); text-wrap: pretty; }

  .rt-sheet { flex: 1; min-height: 0; display: flex; flex-direction: column; }
  .rt-sheet-body { flex: 1; min-height: 0; overflow-y: auto; padding: 16px max(18px, 50% - 340px) 18px; }
  .rt-back { display: none; align-items: center; gap: 5px; margin: 0 0 12px; padding: 0; border: 0; background: none; color: var(--text-tertiary); font: inherit; font-size: 12px; cursor: pointer; }
  .rt-back:hover { color: var(--text-primary); }
  .rt-back:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .rt-sheet-who { display: flex; align-items: center; gap: 12px; min-width: 0; }
  .rt-sheet-names { min-width: 0; }
  .rt-sheet-name { display: flex; align-items: center; gap: 8px; min-width: 0; }
  .rt-sheet-role { margin: 1px 0 0; font-size: 12px; line-height: 1.4; color: var(--text-tertiary); }
  .rt-sheet-title { margin: 0; min-width: 0; font-family: var(--font-display); font-size: 16px; font-weight: 600; line-height: 1.3; color: var(--text-primary); overflow-wrap: anywhere; }
  .rt-sheet-state { margin: 3px 0 0; font-size: 12px; line-height: 1.45; color: var(--text-tertiary); }
  .rt-problem { margin: 7px 0 0; font-size: 12px; line-height: 1.45; }
  .rt-problem strong { display: block; font-weight: 550; color: var(--text-accent); overflow-wrap: anywhere; }
  .rt-problem span { display: block; margin-top: 1px; color: var(--text-secondary); }

  .rt-facts { display: grid; grid-template-columns: 66px minmax(0, 1fr); gap: 7px 14px; margin: 15px 0 0; font-size: 12.5px; line-height: 1.5; }
  .rt-facts dt { color: var(--text-tertiary); font-size: 12px; line-height: 19px; }
  .rt-facts dd { min-width: 0; margin: 0; color: var(--text-primary); overflow-wrap: anywhere; }
  .rt-fact-note { display: block; margin-top: 2px; font-size: 11.5px; line-height: 1.5; color: var(--text-tertiary); }
  .rt-prompt { margin: 0; max-height: 172px; overflow: auto; padding: 8px 10px; border: 1px solid var(--border-secondary); border-radius: var(--radius-sm); background: var(--bg-terminal); font-size: 12.5px; line-height: 1.55; color: var(--text-secondary); white-space: pre-wrap; overflow-wrap: anywhere; }

  .rt-result { margin-top: 14px; padding: 10px 12px 12px; border: 1px solid var(--border-secondary); border-radius: var(--radius-sm); background: var(--bg-raised); }
  .rt-result-head { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 10px; min-height: 29px; }
  .rt-result-head .rt-section-title { margin: 0; }
  .rt-result:focus { outline: 0; }
  .rt-result:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .rt-result-when { flex: 1 1 auto; min-width: 0; font-size: 11.5px; font-variant-numeric: tabular-nums; color: var(--text-tertiary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .rt-result-reviewed { font-size: 11.5px; color: var(--text-tertiary); }
  .rt-result-asked { margin: 6px 0 0; font-size: 12px; line-height: 1.5; color: var(--text-tertiary); overflow-wrap: anywhere; }
  .rt-result-note { margin: 6px 0 0; font-size: 12.5px; line-height: 1.5; color: var(--text-secondary); overflow-wrap: anywhere; }
  .rt-result-report { margin-top: 8px; padding-top: 2px; border-top: 1px solid var(--border-subtle); }
  .rt-result-text { margin-top: 6px; max-height: 320px; overflow: auto; font-size: 12.5px; line-height: 1.55; color: var(--text-primary); overflow-wrap: anywhere; }
  .rt-result-text > :first-child { margin-top: 0; }
  .rt-result-text > :last-child { margin-bottom: 0; }
  .rt-result-text p, .rt-result-text ul, .rt-result-text ol, .rt-result-text pre, .rt-result-text table, .rt-result-text blockquote { margin: 0 0 8px; }
  .rt-result-text ul, .rt-result-text ol { padding-left: 18px; }
  .rt-result-text li + li { margin-top: 2px; }
  .rt-result-text h1, .rt-result-text h2, .rt-result-text h3, .rt-result-text h4 { margin: 10px 0 4px; font-size: 12.5px; font-weight: 600; line-height: 1.4; color: var(--text-primary); }
  .rt-result-text a { color: var(--text-primary); text-decoration: underline; text-decoration-color: var(--border-strong); text-underline-offset: 2px; }
  .rt-result-text code { font-family: var(--font-mono); font-size: 11.5px; color: var(--text-secondary); }
  .rt-result-text pre { padding: 7px 9px; overflow: auto; border-radius: var(--radius-sm); background: var(--bg-terminal); }
  .rt-result-text blockquote { padding-left: 10px; border-left: 2px solid var(--border-strong); color: var(--text-secondary); }
  .rt-result-text table { border-collapse: collapse; }
  .rt-result-text th, .rt-result-text td { padding: 3px 8px; border: 1px solid var(--border-secondary); text-align: left; }
  .rt-followup { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 6px 8px; align-items: end; margin-top: 10px; }
  .rt-followup .rt-textarea { min-height: 50px; }
  .rt-followup > .rt-note { grid-column: 1 / -1; margin: 0; }

  .rt-runs { margin-top: 18px; }
  .rt-section-title { margin: 0 0 4px; font-size: 12px; font-weight: 600; color: var(--text-primary); }
  .rt-run-list { list-style: none; margin: 0; padding: 0; }
  .rt-run { display: grid; grid-template-columns: 128px minmax(0, 1fr) auto; gap: 1px 10px; align-items: baseline; padding: 5px 0; border-bottom: 1px solid var(--border-subtle); font-size: 12px; line-height: 1.45; }
  .rt-run-open .rt-run-what { color: var(--text-primary); }
  .rt-run-when { font-variant-numeric: tabular-nums; color: var(--text-tertiary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .rt-run-what { min-width: 0; color: var(--text-secondary); overflow-wrap: anywhere; }
  .rt-run-trouble { font-weight: 550; color: var(--text-accent); }
  .rt-run-links { display: inline-flex; align-items: baseline; gap: 10px; }
  .rt-run-waiting { font-size: 11.5px; font-weight: 600; color: var(--text-accent); white-space: nowrap; }
  .rt-run-gone { font-size: 11.5px; color: var(--text-tertiary); white-space: nowrap; }
  .rt-changes { margin: 9px 0 0; font-size: 12px; line-height: 1.5; color: var(--text-secondary); }
  .rt-changes span { color: var(--text-tertiary); }

  .rt-sheet-foot, .rt-form-footer { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; min-height: 47px; padding: 8px max(18px, 50% - 340px); border-top: 1px solid var(--border-secondary); flex-shrink: 0; }
  .rt-form-footer { justify-content: flex-end; }
  .rt-form .rt-form-footer { gap: 8px 10px; padding: 10px 20px; }
  .rt-form-footer .rt-btn-go { min-height: 35px; padding: 0 14px; font-size: 14px; font-weight: 600; }

  .rt-form { container-type: inline-size; flex: 1; min-height: 0; display: flex; flex-direction: column; overflow: hidden; }
  .rt-page-form { flex: 1; min-height: 0; display: flex; flex-direction: column; width: 100%; }
  .rt-form-body { flex: 1; min-height: 0; overflow-y: auto; }
  .rt-label { display: block; margin: 0 0 6px; padding: 0; font-size: 12px; color: var(--text-tertiary); }


  .rt-control.rt-nb-select { width: auto; max-width: 100%; height: 24px; padding: 0 4px; border: 0; background: none; font-size: 12.5px; }
  .rt-control.rt-nb-select:focus-visible { outline: 2px solid var(--border-focus); outline-offset: 1px; }

  .rt-control { width: 100%; height: 32px; padding: 0 10px; border: 1px solid var(--border-primary); border-radius: var(--radius-sm); background: var(--bg-input); color: var(--text-primary); font: inherit; font-size: 12.5px; outline: 0; }
  .rt-control:focus-visible { border-color: var(--border-focus); }
  .rt-control::placeholder { color: var(--text-tertiary); opacity: 1; }
  .rt-control:disabled { color: var(--text-tertiary); opacity: 0.72; }
  .rt-textarea { height: auto; min-height: 92px; padding: 7px 10px; resize: vertical; line-height: 1.5; font-family: var(--font-sans); }
  .rt-path { display: block; margin: 5px 0 0; font-family: var(--font-mono); font-size: 10.5px; line-height: 1.5; color: var(--text-tertiary); overflow-wrap: anywhere; }
  .rt-path-only { margin-top: 0; padding-top: 7px; font-size: 11.5px; }
  dd > .rt-path-only { padding-top: 2px; }
  .rt-note { margin: 6px 0 0; max-width: 66ch; font-size: 11px; line-height: 1.5; color: var(--text-tertiary); }

  .rt-choices { display: flex; flex-wrap: wrap; gap: 2px; }
  .rt-choice {
    min-height: 24px; padding: 0 8px; border: 0; border-radius: var(--radius-sm); background: transparent;
    color: var(--text-tertiary); font: inherit; font-size: 12.5px; white-space: nowrap; cursor: pointer;
    transition: background-color var(--dur-fast) var(--ease-out), color var(--dur-fast) var(--ease-out);
  }
  .rt-choice:hover:not(:disabled) { background: var(--bg-hover); color: var(--text-secondary); }
  .rt-choice[aria-pressed="true"] { background: var(--bg-surface); color: var(--text-primary); box-shadow: inset 0 0 0 1px var(--border-primary); }
  .rt-choice:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
  .rt-choice:disabled { opacity: 0.55; cursor: default; }

  .rt-custom-schedule { display: grid; gap: 12px; margin-top: 10px; padding-top: 10px; border-top: 1px solid var(--border-subtle); }
  .rt-alarm-fields { display: grid; grid-template-columns: minmax(150px, 1fr) minmax(220px, 1fr); gap: 16px; align-items: start; }
  .rt-alarm-date, .rt-alarm-repeat { display: grid; gap: 6px; min-width: 0; }
  .rt-alarm-date > .rt-label, .rt-alarm-repeat > .rt-label { margin-bottom: 0; }
  .rt-alarm-time { min-width: 0; margin: 0; padding: 0; border: 0; }
  .rt-alarm-time legend { margin-bottom: 6px; }
  .rt-time-fields { display: flex; align-items: start; gap: 5px; }
  .rt-time-fields label { display: grid; gap: 4px; flex: 1; min-width: 0; text-align: center; }
  .rt-time-fields input { min-width: 0; padding-inline: 5px; text-align: center; font-variant-numeric: tabular-nums; }
  .rt-time-fields small { font-size: 10px; color: var(--text-tertiary); }
  .rt-time-colon { padding-top: 7px; color: var(--text-tertiary); }
  .rt-weekdays { display: flex; flex-wrap: wrap; gap: 5px; }
  .rt-week { list-style: none; display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 4px; margin: 0; padding: 8px 0; border-bottom: 1px solid var(--border-secondary); }
  .rt-week li { display: grid; justify-items: center; align-content: center; min-width: 0; min-height: 66px; padding: 6px 2px; border-radius: var(--radius-sm); background: var(--bg-secondary); }
  .rt-week li[data-on] { background: color-mix(in srgb, var(--bud) 18%, var(--bg-secondary)); }
  .rt-week li[data-next] { box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--bud) 70%, var(--border-primary)); }
  .rt-week b { font: 600 17px/1.2 var(--font-display); color: var(--text-primary); }
  .rt-week li:not([data-on]) b { color: var(--text-tertiary); }
  .rt-week-day, .rt-week-when { font-size: 11.5px; line-height: 1.3; color: var(--text-tertiary); white-space: nowrap; }
  .rt-week li[data-on] .rt-week-when { color: var(--text-primary); }

  .rt-weekdays .rt-choice { min-width: 44px; justify-content: center; padding-inline: 10px; }
  .rt-schedule-error { font-weight: 550; color: var(--text-accent); }
  @container (max-width: 1020px) { .rt-alarm-fields { grid-template-columns: minmax(0, 1fr); } }
  @container (max-width: 860px) {
  }
  @container (max-width: 460px) {
  }

  @container (min-width: 861px) {
    .rt-form .rt-form-footer { padding-inline: 28px; }
  }
  @container (min-width: 1180px) {
  }

  @container rt-surface (max-width: 860px) {
  }
  @container rt-surface (max-width: 620px) {
  }
  @media (max-height: 766px) {
    .rt-btn.rt-sel-go { min-height: 38px; }
  }
  @container rt-surface (max-width: 700px) {
    .rt-split { grid-template-columns: minmax(0, 1fr); }
    .rt-agenda { border-right: 0; }
    .rt-root[data-view="agenda"] .rt-side { display: none; }
    .rt-root[data-view="sheet"] .rt-agenda { display: none; }
    .rt-back { display: inline-flex; }
    .rt-head-summary { margin-left: 2px; }
  }
  @container rt-surface (max-width: 420px) {
    .rt-run { grid-template-columns: minmax(0, 1fr) auto; }
    .rt-run-what { grid-column: 1 / -1; grid-row: 2; }
    .rt-followup { grid-template-columns: minmax(0, 1fr); }
    .rt-facts { grid-template-columns: minmax(0, 1fr); gap: 2px; }
    .rt-facts dd { margin-bottom: 7px; }
    .rt-toolbar { flex-direction: column; align-items: stretch; gap: 7px; }
  }
  @container rt-surface (max-width: 360px) {
    .rt-row-bud { display: none; }
    .rt-run { grid-template-columns: minmax(0, 1fr); }
    .rt-run-what { grid-column: auto; grid-row: auto; }
    .rt-run-links { flex-wrap: wrap; }
  }

  @media (prefers-reduced-motion: reduce) {
    .rt-switch, .rt-switch > span, .rt-btn, .rt-choice, .rt-icon-btn, .rt-actions, .rt-row, .rt-ava, .rt-sel-plate, .rt-nb-head { transition: none; }
  }
`;

function useStylesheet(): void {
  useEffect(() => {
    const prior = document.getElementById(STYLE_ID);
    if (prior) { prior.textContent = stylesheet; return; }
    const el = document.createElement('style');
    el.id = STYLE_ID;
    el.textContent = stylesheet;
    document.head.appendChild(el);
  }, []);
}

function useSlowClock(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), CLOCK_MS);
    return () => window.clearInterval(id);
  }, []);
  return now;
}

function say(text: string): void {
  useRoutinesStore.setState({ notice: { text, kind: 'said' } });
}

function canReveal(target: NotifyTarget): boolean {
  return !!resolveOpenTarget(target, {
    sessions: useTerminalStore.getState().sessions,
    rows: useOpenWorkspacesStore.getState().entries,
    currentWorkspaceId: useEnhancedWorkspaceStore.getState().currentWorkspaceId,
    openedSwarmWorkspaceId: useSwarmStore.getState().openedWorkspaceId,
    swarms: useSwarmStore.getState().swarms,
  });
}

function agentMark(r: Routine, size: number): React.ReactNode {
  return r.target.kind === 'space' ? <OpenMark kind={openMarkKind(r.target.cli)} size={size} /> : <KindMark kind="swarm" size={size} />;
}

export const RoutinesPane: React.FC<{ embedded?: boolean }> = ({ embedded = false }) => {
  useStylesheet();
  const now = useSlowClock();

  const collection = useRoutinesStore((s) => s.collection);
  const loading = useRoutinesStore((s) => s.loading);
  const unsupported = useRoutinesStore((s) => s.unsupported);
  const busy = useRoutinesStore((s) => s.busy);
  const notice = useRoutinesStore((s) => s.notice);
  const startingId = useRoutinesStore((s) => s.startingId);
  const runs = useRunLog((s) => s.runs);
  const choices = useBudChoices();
  const caps = useCliCapsStore((s) => s.caps);
  const unsaved = useRunLog((s) => s.unsaved);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (!(loading && collection === null)) { setSlow(false); return undefined; }
    const t = window.setTimeout(() => setSlow(true), 200);
    return () => window.clearTimeout(t);
  }, [loading, collection]);

  const [left, setLeft] = useState(heldDraft);
  const [editing, setEditing] = useState<Routine | null>(left?.routine ?? null);
  const [composing, setComposing] = useState(!!left && !left.routine);
  const [start, setStart] = useState<{ bud?: BudId; brief?: string } | null>(null);
  const [chosenId, setChosenId] = useState<string | null>(null);
  const [sheetInFront, setSheetInFront] = useState(false);

  useEffect(() => {
    void useRoutinesStore.getState().refresh();
    const again = () => { void useRoutinesStore.getState().refresh(); };
    window.addEventListener('focus', again);
    return () => window.removeEventListener('focus', again);
  }, []);

  const swarmRev = useSwarmStore((s) => s.rev);
  const cliNames = useCliNames();
  const workspaceList = useEnhancedWorkspaceStore((s) => s.workspaceList);
  const rootPath = useFileExplorerStore((s) => s.rootPath);
  const sessions = useTerminalStore((s) => s.sessions);
  const hooks = useSyncExternalStore(subscribeHookAddons, getHookAddonSnapshot);

  useEffect(() => { useSwarmStore.getState().hydrate(); }, []);
  useEffect(() => { void loadHookAddons(); }, []);

  const swarms = useMemo<SwarmChoice[]>(() => {
    void swarmRev;
    return Object.values(useSwarmStore.getState().swarms).map((r) => ({
      workspaceId: r.workspaceId,
      name: r.name,
      rootPath: r.rootPath,
    }));
  }, [swarmRev]);

  const clis = useMemo<CliChoice[]>(
    () => AGENT_CLIS.map((c) => ({ id: c.id, name: cliDisplayName(c.id, cliNames) })),
    [cliNames],
  );

  const resolveTarget = useCallback((r: Routine): string | null => {
    if (r.target.kind !== 'swarm') return null;
    const id = r.target.workspaceId;
    const live = swarms.find((s) => s.workspaceId === id);
    if (live) return live.name;
    return workspaceList.find((w) => w.id === id)?.name ?? null;
  }, [swarms, workspaceList]);

  const cliNameOf = useCallback((cli: string) => cliDisplayName(cli, cliNames), [cliNames]);
  const signalNoteFor = useCallback((cli: string) => signalNote(cliSignal(cli, hooks), cliNameOf(cli)), [hooks, cliNameOf]);

  const hydratedFor = useSwarmStore((s) => s.hydratedFor);
  const isElsewhere = useMemo(() => {
    void hydratedFor;
    const known = new Map<string, boolean>();
    return (workspaceId: string): boolean => {
      const held = known.get(workspaceId) ?? swarmElsewhere(workspaceId);
      known.set(workspaceId, held);
      return held;
    };
  }, [hydratedFor]);

  const isAlive = useCallback((line: RunLine) => {
    void swarmRev;
    if (!line.workspaceId) return terminalAlive(line, sessions);
    const record = useSwarmStore.getState().swarms[line.workspaceId];
    return record ? swarmAlive(record, sessions) : isElsewhere(line.workspaceId);
  }, [sessions, swarmRev, isElsewhere]);

  const rows = useMemo(() => sortRoutines(collection?.routines ?? []), [collection]);

  const faces = useMemo(() => {
    const out = new Map<string, AgentFace>();
    for (const r of rows) out.set(r.id, agentFace(runsFor(r, runs, resolveTarget(r)), isAlive, now));
    return out;
  }, [rows, runs, resolveTarget, isAlive, now]);

  const marks = useMemo(() => ({
    review: new Set(rows.filter((r) => faces.get(r.id)?.waiting.length).map((r) => r.id)),
    running: new Set(rows.filter((r) => faces.get(r.id)?.running).map((r) => r.id)),
  }), [rows, faces]);

  const groups = useMemo(() => agendaGroups(rows, now, marks), [rows, now, marks]);
  const selected = rows.find((r) => r.id === chosenId) ?? groups[0]?.routines[0] ?? null;
  const holdSheet = () => { if (selected && selected.id !== chosenId) setChosenId(selected.id); };

  const closeForm = useCallback(() => {
    holdDraft(null);
    setLeft(null);
    setEditing(null);
    setComposing(false);
  }, []);

  const onSubmit = useCallback(async (draft: RoutineDraft, choice: BudChoice) => {
    const store = useRoutinesStore.getState();
    const done = editing ? await store.update(editing.id, draft) : await store.create(draft);
    if (!done) return;
    const saved = useRoutinesStore.getState().collection?.routines.find((r) => r.name === draft.name);
    if (saved) { setBudChoice(saved.id, choice); setChosenId(saved.id); setSheetInFront(true); }
    closeForm();
  }, [editing, closeForm]);

  const onDelete = useCallback(async (r: Routine) => {
    const ok = await window.spalestudio.showConfirmDialog(
      'Delete this Bud',
      `"${r.name}" will stop running and its results here go with it. Nothing it has already started is affected.`,
      'Delete',
    );
    if (!ok) return;
    const done = await useRoutinesStore.getState().remove(r.id);
    if (!done) return;
    forgetRuns(r.id);
    forgetBudChoice(r.id);
    dropFollowUp(r.id);
    setSheetInFront(false);
  }, []);

  const openTerminal = useCallback((sessionId: string) => {
    if (!useTerminalStore.getState().sessions.some((s) => s.id === sessionId)) {
      say(TERMINAL_GONE);
      return;
    }
    const target: NotifyTarget = { surface: 'space', sessionId };
    if (canReveal(target)) { goToTarget(target); return; }
    useDestinationStore.getState().close();
    showTerminal(sessionId);
  }, []);

  const openSwarm = useCallback((workspaceId: string) => {
    const target: NotifyTarget = { surface: 'swarm', workspaceId };
    if (canReveal(target)) { goToTarget(target); return; }
    say(useSwarmStore.getState().swarms[workspaceId]
      ? 'That swarm is not open. Open it from the sidebar to see this run.'
      : missingSwarmWords(workspaceId));
  }, []);

  const openLast = useCallback((r: Routine) => {
    const id = r.lastSessionId;
    if (!id) return;
    const line = useRunLog.getState().runs.find((run) => run.routineId === r.id && run.sessionId === id);
    if (line && terminalOpen(line, useTerminalStore.getState().sessions)) openTerminal(id);
    else say(TERMINAL_GONE);
  }, [openTerminal]);

  const runRoutine = useCallback(async (r: Routine) => {
    setChosenId(r.id);
    const going = busyRun(r);
    if (going) {
      const ok = await window.spalestudio.showConfirmDialog(
        'This Bud is still working',
        `"${r.name}" started a run ${agoWords(going.atMs, Date.now())} that has not finished. Starting now puts a second run beside it.`,
        'Start another',
      );
      if (!ok) return;
    }
    void useRoutinesStore.getState().runNow(r.id);
  }, []);

  const setEnabled = useCallback((r: Routine, enabled: boolean) => {
    void useRoutinesStore.getState().setEnabled(r.id, enabled);
  }, []);

  const startEditing = useCallback((r: Routine) => {
    useRoutinesStore.getState().clearNotice();
    setChosenId(r.id);
    setEditing(r);
  }, []);

  const startComposing = useCallback((bud?: BudId, brief?: string) => {
    useRoutinesStore.getState().clearNotice();
    const inUse = (useRoutinesStore.getState().collection?.routines ?? []).map((r) => budIdOf(r, useBudChoices.getState()));
    setStart({ bud: bud ?? nextBud(inUse), brief });
    setComposing(true);
  }, []);

  const askCaps = useCallback((cli: string) => { useCliCapsStore.getState().ensure(cli); }, []);
  const takenNames = useMemo(() => rows.filter((r) => r.id !== editing?.id).map((r) => r.name), [rows, editing]);

  const reload = useCallback(() => {
    useRoutinesStore.getState().clearNotice();
    void useRoutinesStore.getState().refresh();
  }, []);

  const isTerminalOpen = useCallback((line: RunLine) => terminalOpen(line, sessions), [sessions]);

  const onMarkReviewed = useCallback((ids: string[]) => { markReviewed(ids); }, []);

  const formOpen = composing || editing !== null;
  const keptFocus = useKeptFocus(!busy, formOpen);

  const feedback = notice && collection !== null && !(formOpen && notice.kind === 'error') ? (
    <div className={`rt-feedback${notice.kind === 'error' ? ' rt-feedback-error' : ''}`} role={notice.kind === 'error' ? 'alert' : 'status'}>
      <span>{notice.text}</span>
      {notice.kind === 'error' ? (
        <button type="button" onClick={reload}>Reload</button>
      ) : (
        <button type="button" onClick={() => useRoutinesStore.getState().clearNotice()}>Dismiss</button>
      )}
    </div>
  ) : null;

  let body: React.ReactNode;
  if (unsupported) {
    body = (
      <div className="rt-empty">
        <h2 className="rt-empty-title">This copy of SpaleStudio cannot keep Buds</h2>
        <p className="rt-empty-body">
          The schedule is kept by the program itself, and this build has no place to keep it.
          Updating brings the page with it.
        </p>
      </div>
    );
  } else if (collection === null) {
    if (loading) {
      body = !slow ? null : (
        <div className="rt-loading" role="status" aria-busy="true">
          <span className="sr-only">Opening your Buds…</span>
          {[0, 1, 2].map((i) => (
            <div key={i} className="rt-loading-row" aria-hidden="true"><i /><i /><i /></div>
          ))}
        </div>
      );
    } else if (notice?.kind === 'error') {
      body = (
        <div className="rt-empty" role="alert">
          <h2 className="rt-empty-title">Spale Buds did not open</h2>
          <p className="rt-empty-body">{notice.text}</p>
          <button type="button" className="rt-btn" onClick={reload}>Try again</button>
        </div>
      );
    } else {
      body = null;
    }
  } else if (rows.length === 0 && !formOpen) {
    body = (
      <div className="rt-empty">
        <h2 className="rt-empty-title">No schedules</h2>
        <p className="rt-empty-body">A schedule opens an agent tile each time it runs and leaves a result to review. A Bud keeps its routines in its own conversation instead.</p>
        <button type="button" className="rt-btn" disabled={busy} data-rt-keep="new" onClick={() => startComposing()}>New schedule</button>
      </div>
    );
  } else {
    const form = formOpen ? (
      <RoutineForm
        key={editing?.id ?? 'new'}
        editing={editing}
        start={start}
        choice={editing ? budChoiceOf(editing.id) : undefined}
        caps={caps}
        onCli={askCaps}
        takenNames={takenNames}
        left={left}
        onDraft={holdDraft}
        swarms={swarms}
        clis={clis}
        defaultCwd={rootPath ?? ''}
        defaultCwdLabel={rootPath ? rootPath.split(/[\\/]/).filter(Boolean).slice(-1)[0] ?? rootPath : 'wherever a new terminal starts'}
        signalNoteFor={signalNoteFor}
        busy={busy}
        error={notice?.kind === 'error' ? notice.text : null}
        onCancel={() => { useRoutinesStore.getState().clearNotice(); closeForm(); }}
        onSubmit={(draft, choice) => { void onSubmit(draft, choice); }}
      />
    ) : null;
    const selectedBud = selected ? budById(budIdOf(selected, choices)) : null;
    const side = form ?? (selected && selectedBud ? (
      <RoutineSheet
        key={selected.id}
        routine={selected}
        now={now}
        resolvedTarget={resolveTarget(selected)}
        mark={agentMark(selected, 18)}
        picture={(
          <span className="rt-ava rt-ava-small" style={{ '--bud': selectedBud.tone } as React.CSSProperties}>
            <BudPicture bud={selectedBud.id} />
          </span>
        )}
        role={`${selectedBud.name}, ${selectedBud.role.toLowerCase()}`}
        settings={settingsWords(choices[selected.id] ?? {}, selected.target.kind === 'space' ? caps[selected.target.cli]?.chat?.models.find((m) => m.id === choices[selected.id]?.model)?.label : null)}
        cliName={selected.target.kind === 'space' ? cliNameOf(selected.target.cli) : resolveTarget(selected) ?? selected.target.label}
        cliNameOf={cliNameOf}
        signalNote={selected.target.kind === 'space' ? signalNoteFor(selected.target.cli) : null}
        folder={selected.target.kind === 'space' ? selected.target.cwd : useSwarmStore.getState().swarms[selected.target.workspaceId]?.rootPath ?? ''}
        runs={runs}
        busy={busy}
        starting={startingId === selected.id}
        isTerminalOpen={isTerminalOpen}
        isAlive={isAlive}
        onBack={() => setSheetInFront(false)}
        onToggle={(enabled) => setEnabled(selected, enabled)}
        onRun={() => { void runRoutine(selected); }}
        onOpenTerminal={openTerminal}
        onOpenSwarm={openSwarm}
        onMarkReviewed={onMarkReviewed}
        onFollowUp={(line, text) => sendFollowUp(selected, line, text)}
        onEdit={() => startEditing(selected)}
        onDelete={() => { void onDelete(selected); }}
      />
    ) : null);

    body = composing ? <div className="rt-page-form">{form}</div> : (
      <div className="rt-split">
        <div className="rt-agenda" data-locked={formOpen ? 'true' : undefined}>
          <div className="rt-agenda-scroll">
            {groups.length === 0 ? <p className="rt-note rt-agenda-none">Nothing scheduled yet.</p> : null}
            {groups.map((group) => (
              <section key={group.id} className={group.id === 'attention' || group.id === 'review' ? `rt-group-${group.id}` : undefined} aria-label={group.title}>
                <h2 className="rt-group-title">{group.title}</h2>
                <ul className="rt-list">
                  {group.routines.map((r) => (
                    <RoutineRow
                      key={r.id}
                      routine={r}
                      now={now}
                      resolvedTarget={resolveTarget(r)}
                      mark={agentMark(r, 14)}
                      picture={<BudPicture bud={budIdOf(r, choices)} />}
                      face={faces.get(r.id)}
                      busy={busy || formOpen}
                      starting={startingId === r.id}
                      selected={r.id === selected?.id}
                      showDay={group.showsDay}
                      onOpen={formOpen ? undefined : () => { setChosenId(r.id); setSheetInFront(true); }}
                      onToggle={(enabled) => setEnabled(r, enabled)}
                      onRun={() => { void runRoutine(r); }}
                      onOpenLast={() => openLast(r)}
                      onEdit={() => startEditing(r)}
                      onDelete={() => { void onDelete(r); }}
                    />
                  ))}
                </ul>
              </section>
            ))}
          </div>
          <div className="rt-toolbar">
            <button type="button" className="rt-btn rt-btn-primary" disabled={busy || formOpen} data-rt-keep="new" onClick={() => startComposing()}>
              <Plus size={13} aria-hidden="true" />
              New schedule
            </button>
            <p>
              Buds fire only while SpaleStudio is running. Anything due while it is closed is
              marked missed and is not made up later.
            </p>
          </div>
        </div>
        <div className="rt-side" onPointerDownCapture={holdSheet} onFocusCapture={holdSheet} onWheelCapture={holdSheet}>{side}</div>
      </div>
    );
  }

  return (
    <section ref={keptFocus.root} className="rt-root" data-view={formOpen || sheetInFront ? 'sheet' : 'agenda'} onClickCapture={keptFocus.onClickCapture}>
      {embedded ? null : (
        <header className="rt-head">
          <span className="rt-head-mark" aria-hidden="true"><KindMark kind="routines" size={15} /></span>
          <h1 className="rt-head-title">{composing ? 'New schedule' : 'Schedules'}</h1>
          {collection && rows.length > 0 && !composing ? <span className="rt-head-summary">{summaryWords(rows, now, marks)}</span> : null}
        </header>
      )}
      {unsaved ? (
        <div className="rt-feedback rt-feedback-error" role="alert">
          <span>A result could not be saved on this computer. Read it now: a reload loses it.</span>
        </div>
      ) : null}
      {feedback}
      {body}
    </section>
  );
};
