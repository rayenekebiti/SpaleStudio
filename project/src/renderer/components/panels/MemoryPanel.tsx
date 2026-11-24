import type { MemoryWindowState, MemoryWindowTab } from '../../lib/tool-windows';
import { invalidateMemoryCloseGuards, registerMemoryCloseGuards, settleMemoryCloseGuards } from '../../lib/memory/close-guards';
import { useOpenWorkspacesStore } from '../../stores/open-workspaces-store';
import { useProjectStore } from '../../stores/project-store';
import { reportResources } from '../../stores/resource-store';
import { stringBytes } from '../../lib/byte-budget';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown, ChevronRight, Clock, Eye, FileText, FolderPlus, FolderTree, History, Info,
  Link2, List, Pencil, Plus, RefreshCw, Search, Share2, Trash2, X,
} from 'lucide-react';
import { useToastStore } from '../../stores/toast-store';
import { useFileExplorerStore } from '../../stores/file-explorer-store';
import type {
  MemoryChange, MemoryDistillStatus, MemoryGraph, MemoryHub, MemoryNote, MemoryNoteSummary,
} from '../../../shared/types';
import { pickFolder } from '../common/FolderPicker';
import { MemoryGraphView, memoryGraphStyles } from './MemoryGraph';
import { OPEN_MEMORY_NOTE_EVENT, takePendingMemoryNote } from '../../lib/memory/open-note';
import type { MemoryNoteRequest } from '../../lib/memory/open-note';
import { renderNoteBody, resolveLinkTitle, stripBrackets } from '../../lib/memory/note-markup';
import { subscribeMemoryChanges } from '../../lib/memory/changes';
import {
  AREA_BLURB, AREA_RAW, DISTILLING_LINE, areaOf, areaSectionId, distillLine, orderSections,
} from '../../lib/memory/areas';
import { dragHasOutsideFiles } from '../../lib/dropped-paths';
import { registerAutomationMemory, settleAutomationMemory, type MemoryEditorController, type MemoryPersist } from '../../lib/automation-memory-controller';


const STYLE_ID = 'spalecontest-memory-styles';

const stylesheet = `
  .sm-root { display: flex; flex-direction: column; height: 100%; background: var(--bg-primary); overflow: hidden; container: smpanel / inline-size; }

  .sm-top { display: flex; align-items: center; gap: var(--space-3); padding: 10px var(--space-4); flex-shrink: 0; border-bottom: 1px solid var(--border-secondary); }
  .sm-top-brand { display: flex; align-items: center; gap: 9px; min-width: 0; }
  .sm-top-brand > div { min-width: 0; }
  .sm-top-brand > svg { color: var(--text-accent); flex-shrink: 0; }
  .sm-top-title { font-size: 13.5px; font-weight: 600; color: var(--text-primary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .sm-top-sub { font-size: 11px; color: var(--text-quaternary); white-space: nowrap; font-variant-numeric: tabular-nums; overflow: hidden; text-overflow: ellipsis; }
  .sm-search { display: flex; align-items: center; gap: 8px; flex: 0 1 320px; min-width: 120px; padding: 6px 10px; border-radius: var(--radius-md, 9px); background: var(--bg-secondary); border: 1px solid var(--border-primary); transition: border-color var(--dur-fast) var(--ease-out); }
  .sm-search:focus-within { border-color: var(--accent); }
  .sm-search > svg { color: var(--text-quaternary); flex-shrink: 0; }
  .sm-search input { flex: 1; min-width: 0; border: none; outline: none; background: transparent; color: var(--text-primary); font: inherit; font-size: 12.5px; }
  .sm-search input::placeholder { color: var(--text-quaternary); }
  .sm-top-actions { margin-left: auto; display: flex; gap: var(--space-2); flex-shrink: 0; }
  @container smpanel (max-width: 640px) {
    .sm-top { flex-wrap: wrap; row-gap: 8px; }
    .sm-search { flex: 1 1 100%; order: 3; }
    .sm-top-brand { max-width: max(140px, calc(100cqw - 279px)); }
  }

  .sm-body { position: relative; flex: 1; display: grid; grid-template-columns: var(--sm-tree-w, 236px) 1px minmax(0, 1fr) 1px var(--sm-insp-w, 300px); min-height: 0; min-width: 0; }
  .sm-split { position: relative; width: 1px; background: var(--border-secondary); cursor: col-resize; z-index: 2; touch-action: none; }
  .sm-split::before { content: ''; position: absolute; top: 0; bottom: 0; left: -1px; width: 7px; cursor: col-resize; }
  .sm-split:hover, .sm-split.sm-active { background: var(--accent); }
  .sm-root.sm-resizing { cursor: col-resize; user-select: none; }
  .sm-root.sm-resizing .sm-tree, .sm-root.sm-resizing .sm-main, .sm-root.sm-resizing .sm-inspector { pointer-events: none; }
  @container smpanel (max-width: 760px) { .sm-body { grid-template-columns: var(--sm-tree-w, 236px) 1px minmax(0, 1fr); } .sm-body .sm-inspector:not(.sm-float), .sm-body .sm-split-insp { display: none; } }
  @container smpanel (max-width: 480px) { .sm-body { grid-template-columns: minmax(0, 1fr); } .sm-body .sm-tree, .sm-body .sm-split-tree { display: none; } }
  @container smpanel (max-width: 480px) {
    .sm-doc { padding: 24px 18px 48px; }
    .sm-hubdoc { padding: 18px 16px 48px; }
    .sm-title-input { margin: 18px 18px 0; }
    .sm-text { margin: 10px 18px 18px; }
  }

  .sm-tree { display: flex; flex-direction: column; min-width: 0; min-height: 0; }
  .sm-tree-scroll { flex: 1; overflow-y: auto; padding: 8px; }
  .sm-tree-scroll::-webkit-scrollbar { width: 7px; }
  .sm-tree-scroll::-webkit-scrollbar-thumb { background: var(--scrollbar-thumb); border-radius: 4px; }
  .sm-hub { display: flex; align-items: center; gap: 6px; padding: 6px 8px; border-radius: var(--radius-md, 9px); cursor: pointer; user-select: none; font-size: 12.5px; font-weight: 600; color: var(--text-accent); transition: background-color var(--dur-fast) var(--ease-out); }
  .sm-hub:hover { background: var(--bg-hover); }
  .sm-hub.sm-missing { color: var(--text-quaternary); }
  .sm-hub > svg { flex-shrink: 0; }
  .sm-hub-name { flex: 1; min-width: 0; white-space: normal; overflow-wrap: break-word; }
  .sm-hub-n { font-family: var(--font-mono); font-size: 10px; font-weight: 600; color: var(--text-quaternary); font-variant-numeric: tabular-nums; }
  .sm-hub-tools { display: none; gap: 2px; }
  .sm-hub:hover .sm-hub-tools { display: inline-flex; }
  .sm-hub-tool { display: inline-flex; padding: 2px; border-radius: 4px; color: var(--text-quaternary); transition: color var(--dur-fast) var(--ease-out), background-color var(--dur-fast) var(--ease-out); }
  .sm-hub-tool:hover { color: var(--text-primary); background: var(--bg-hover); }
  .sm-hub-tool.sm-danger:hover { color: var(--danger); }

  .sm-hub-block { border-radius: var(--radius-md, 9px); transition: background-color var(--dur-fast) var(--ease-out); }
  .sm-hub-block.sm-over { background: var(--bg-active); outline: 1px dashed var(--accent); outline-offset: -1px; }

  .sm-section { display: flex; align-items: center; gap: 6px; padding: 5px 8px 5px 18px; border-radius: var(--radius-md, 9px); cursor: pointer; user-select: none; font-size: 11.5px; font-weight: 600; color: var(--text-tertiary); letter-spacing: 0.02em; transition: background-color var(--dur-fast) var(--ease-out); }
  .sm-section:hover { background: var(--bg-hover); color: var(--text-secondary); }
  .sm-section.sm-area { color: var(--text-secondary); }
  .sm-section.sm-area:hover { color: var(--text-primary); }
  .sm-section.sm-over { background: var(--bg-active); color: var(--text-primary); outline: 1px dashed var(--accent); outline-offset: -1px; }
  .sm-section > svg { flex-shrink: 0; }
  .sm-section-drop { padding: 4px 8px 4px 36px; font-size: 10.5px; color: var(--text-quaternary); opacity: 0.6; }

  .sm-leaf { display: flex; align-items: center; gap: 7px; padding: 5px 8px 5px 26px; border-radius: var(--radius-md, 9px); cursor: pointer; user-select: none; font-size: 12.5px; color: var(--text-secondary); border-left: 2px solid transparent; transition: background-color var(--dur-fast) var(--ease-out), color var(--dur-fast) var(--ease-out); }
  .sm-leaf.sm-in-section { padding-left: 38px; }
  .sm-leaf:hover { background: var(--bg-hover); color: var(--text-primary); }
  .sm-leaf.sm-on { background: var(--bg-active); color: var(--text-primary); border-left-color: var(--accent); }
  .sm-leaf.sm-dragging { opacity: 0.4; }
  .sm-leaf > svg { flex-shrink: 0; color: var(--text-quaternary); }
  .sm-leaf.sm-on > svg { color: var(--text-accent); }
  .sm-leaf-name { flex: 1; min-width: 0; white-space: normal; overflow-wrap: break-word; }
  .sm-leaf:hover .sm-hub-tools, .sm-leaf:focus-within .sm-hub-tools { display: inline-flex; }
  .sm-leaf.sm-orphan { color: var(--text-quaternary); }
  .sm-root-drop { border-radius: var(--radius-md, 9px); transition: background-color var(--dur-fast) var(--ease-out); }
  .sm-root-drop.sm-over { background: var(--bg-active); outline: 1px dashed var(--accent); outline-offset: -1px; }
  .sm-tree-foot { display: flex; gap: 6px; padding: 8px; border-top: 1px solid var(--border-secondary); }
  .sm-tree-empty { padding: 18px 12px; font-size: 12px; color: var(--text-quaternary); text-align: center; line-height: 1.5; }

  .sm-found { margin: 4px 0 8px; padding: 8px 10px; border-radius: var(--radius-md, 9px); background: var(--bg-secondary); border: 1px solid var(--border-secondary); }
  .sm-found-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; font-size: 12px; font-weight: 600; line-height: 1.45; color: var(--text-secondary); margin-bottom: 4px; }
  .sm-found-head > span:first-child { min-width: 0; }
  .sm-found-head .sm-hub-n { font-weight: 600; }
  .sm-found-row { display: flex; align-items: center; gap: 6px; padding: 4px 2px; font-size: 12.5px; color: var(--text-secondary); }
  .sm-found-row > span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .sm-found-path { padding: 0 2px 4px; font-family: var(--font-mono); font-size: 12px; color: var(--text-quaternary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .sm-found-add { padding: 3px 8px; border-radius: var(--radius-sm, 6px); border: 1px solid transparent; background: transparent; color: var(--text-accent); font: inherit; font-size: 12px; cursor: pointer; white-space: nowrap; transition: background-color var(--dur-fast) var(--ease-out), border-color var(--dur-fast) var(--ease-out); }
  .sm-found-add:hover { background: var(--bg-hover); border-color: var(--border-primary); }

  .sm-hubdoc { max-width: 74ch; margin: 0 auto; padding: 24px 22px 60px; }
  .sm-hubdoc-title { margin: 0; font-family: var(--font-display, inherit); font-size: 21px; font-weight: 650; letter-spacing: -0.02em; color: var(--text-primary); }
  .sm-hubdoc-path { margin-top: 4px; font-family: var(--font-mono); font-size: 12px; color: var(--text-quaternary); overflow-wrap: anywhere; }
  .sm-hubdoc-count { margin-top: 10px; font-size: 12.5px; color: var(--text-tertiary); }
  .sm-hubdoc-distill { margin-top: 6px; font-size: 12.5px; line-height: 1.6; color: var(--text-quaternary); }
  .sm-hubdoc-distill .sm-found-add { margin-left: 6px; vertical-align: baseline; }
  .sm-hubdoc-group { display: flex; align-items: center; gap: 8px; margin: 26px 0 10px; padding-bottom: 8px; border-bottom: 1px solid var(--border-secondary); font-size: 14px; font-weight: 600; color: var(--text-primary); }
  .sm-hubdoc-group > svg { color: var(--text-quaternary); flex-shrink: 0; }
  .sm-hubdoc-group span { margin-left: auto; font-size: 12px; font-weight: 400; color: var(--text-quaternary); font-variant-numeric: tabular-nums; }
  .sm-hubdoc-empty { font-size: 13px; color: var(--text-quaternary); line-height: 1.6; }

  .sm-run { display: flex; align-items: baseline; gap: 10px; padding: 5px 0; font-size: 13px; line-height: 1.55; color: var(--text-secondary); }
  .sm-run + .sm-run { border-top: 1px solid color-mix(in srgb, var(--border-secondary) 55%, transparent); }
  .sm-run-at { flex-shrink: 0; font-family: var(--font-mono); font-size: 12px; color: var(--text-quaternary); font-variant-numeric: tabular-nums; }
  .sm-run-body { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
  .sm-run-what { min-width: 0; overflow-wrap: break-word; }
  .sm-run-word { font-weight: 600; color: var(--text-primary); background: color-mix(in srgb, var(--accent) 14%, transparent); padding: 0 3px; margin: 0 -1px; border-radius: 3px; box-decoration-break: clone; -webkit-box-decoration-break: clone; }
  .sm-run-who { font-size: 12px; color: var(--text-tertiary); overflow-wrap: break-word; }
  .sm-run-more { margin-top: 8px; font-size: 12.5px; color: var(--text-quaternary); }

  .sm-change { padding: 7px 0; border-bottom: 1px solid var(--border-secondary); font-size: 13px; line-height: 1.55; color: var(--text-secondary); }
  .sm-change:last-child { border-bottom: none; }
  .sm-change-head { display: flex; flex-wrap: wrap; gap: 2px 10px; align-items: baseline; }
  .sm-change-title { color: var(--text-primary); font-weight: 600; cursor: pointer; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .sm-change-title:hover { color: var(--text-accent); }
  .sm-change-what { color: var(--text-tertiary); }
  .sm-change-what .sm-run-word { color: var(--text-primary); }
  .sm-change-at { margin-left: auto; flex-shrink: 0; font-family: var(--font-mono); font-size: 12px; color: var(--text-quaternary); font-variant-numeric: tabular-nums; }
  .sm-change-sum { margin-top: 2px; color: var(--text-tertiary); overflow-wrap: break-word; }
  .sm-change-links { margin-top: 4px; display: flex; flex-wrap: wrap; gap: 4px 8px; }

  .sm-main { display: flex; flex-direction: column; min-width: 0; min-height: 0; }
  .sm-tabs-row { display: flex; align-items: stretch; height: 36px; flex-shrink: 0; min-width: 0; border-bottom: 1px solid var(--border-secondary); }
  .sm-tabs { display: flex; align-items: stretch; flex: 1 1 auto; min-width: 0; overflow-x: auto; overflow-y: hidden; scrollbar-width: none; overscroll-behavior-x: contain; }
  .sm-tabs::-webkit-scrollbar { height: 0; }
  .sm-tabs-end { position: relative; flex-shrink: 0; display: flex; align-items: stretch; border-left: 1px solid var(--border-secondary); }
  .sm-tabs-all { display: inline-flex; align-items: center; gap: 5px; padding: 0 10px; border: none; background: transparent; font: inherit; font-size: 12px; color: var(--text-tertiary); cursor: pointer; transition: color var(--dur-fast) var(--ease-out), background-color var(--dur-fast) var(--ease-out); }
  .sm-tabs-all:hover { color: var(--text-primary); background: var(--bg-hover); }
  .sm-tabs-n { font-variant-numeric: tabular-nums; }
  .sm-tabs-menu { position: absolute; top: 100%; right: 0; z-index: 20; width: max-content; min-width: 240px; max-width: 340px; max-height: 60vh; overflow-y: auto; padding: 4px; border: 1px solid var(--border-primary); border-radius: var(--radius-md, 9px); background: var(--bg-raised, var(--bg-secondary)); box-shadow: var(--shadow-lg); }
  .sm-tabs-menu-row { display: flex; align-items: center; gap: 8px; padding: 6px 8px; border-radius: var(--radius-sm, 6px); font-size: 12.5px; color: var(--text-secondary); cursor: pointer; }
  .sm-tabs-menu-name { flex: 1 1 auto; min-width: 0; white-space: normal; overflow-wrap: break-word; }
  .sm-tabs-menu-row > svg { flex-shrink: 0; color: var(--text-quaternary); }
  .sm-tabs-menu-row:hover { background: var(--bg-hover); color: var(--text-primary); }
  .sm-tabs-menu-row.sm-on { color: var(--text-primary); background: var(--bg-active); }
  .sm-tabs-menu-row .sm-hub-tool { display: inline-flex; flex: 0 0 auto; }
  .sm-tab { display: flex; flex-shrink: 0; align-items: center; gap: 7px; padding: 0 12px; max-width: 220px; font-size: 12.5px; color: var(--text-tertiary); cursor: pointer; user-select: none; border-right: 1px solid var(--border-secondary); position: relative; white-space: nowrap; transition: color var(--dur-fast) var(--ease-out), background-color var(--dur-fast) var(--ease-out); }
  .sm-tab-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .sm-tab:hover { color: var(--text-primary); background: var(--bg-hover); }
  .sm-tab.sm-on { color: var(--text-primary); background: var(--bg-secondary); }
  .sm-tab.sm-on::after { content: ''; position: absolute; left: 0; right: 0; bottom: -1px; height: 2px; background: var(--accent); }
  .sm-tab > svg { flex-shrink: 0; color: var(--text-quaternary); }
  .sm-tab.sm-on > svg { color: var(--text-accent); }
  .sm-tab-x { display: inline-flex; margin-left: 2px; margin-right: -4px; padding: 2px; border-radius: 4px; color: var(--text-quaternary); opacity: 0; transition: opacity var(--dur-fast) var(--ease-out); }
  .sm-tab:hover .sm-tab-x, .sm-tab.sm-on .sm-tab-x { opacity: 1; }
  .sm-tab-x:hover { color: var(--danger); background: var(--bg-hover); }

  .sm-reader { flex: 1; display: flex; flex-direction: column; min-height: 0; }
  .sm-crumb { display: flex; align-items: center; gap: 10px; padding: 7px var(--space-4); flex-shrink: 0; font-family: var(--font-mono); font-size: 11px; color: var(--text-quaternary); border-bottom: 1px solid var(--border-secondary); }
  .sm-crumb-file { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .sm-saving { display: inline-flex; align-items: center; gap: 5px; }
  .sm-saving::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: var(--text-quaternary); }
  .sm-saving.sm-dirty { color: var(--text-accent); }
  .sm-saving.sm-dirty::before { background: var(--accent); }
  .sm-crumb-actions { display: flex; gap: 4px; flex-shrink: 0; }
  .sm-crumb-btn { display: inline-flex; align-items: center; gap: 5px; padding: 3px 8px; border: 1px solid transparent; border-radius: var(--radius-sm, 6px); background: transparent; color: var(--text-tertiary); font: inherit; font-size: 11.5px; cursor: pointer; transition: color var(--dur-fast) var(--ease-out), background-color var(--dur-fast) var(--ease-out); }
  .sm-crumb-btn:hover { color: var(--text-primary); background: var(--bg-hover); }
  .sm-crumb-btn.sm-on { color: var(--text-accent); border-color: var(--border-primary); }
  .sm-crumb-kbd { font-size: 9.5px; opacity: 0.7; }

  .sm-scroll { flex: 1; overflow-y: auto; min-height: 0; }
  .sm-scroll::-webkit-scrollbar { width: 8px; }
  .sm-scroll::-webkit-scrollbar-thumb { background: var(--scrollbar-thumb); border-radius: 4px; }

  .sm-doc { max-width: 68ch; margin: 0 auto; padding: 36px 32px 60px; }
  .sm-doc-title { margin: 0 0 18px; padding-bottom: 14px; border-bottom: 1px solid var(--border-secondary); font-family: var(--font-display, inherit); font-size: 22px; font-weight: 650; letter-spacing: -0.02em; color: var(--text-primary); line-height: 1.2; }
  .sm-md { font-size: 14px; line-height: 1.7; color: var(--text-secondary); }
  .sm-md p { margin: 0 0 14px; }
  .sm-md h1, .sm-md h2, .sm-md h3 { color: var(--text-primary); margin: 22px 0 8px; line-height: 1.25; letter-spacing: -0.01em; }
  .sm-md h1 { font-size: 19px; } .sm-md h2 { font-size: 16.5px; } .sm-md h3 { font-size: 14.5px; }
  .sm-md ul, .sm-md ol { padding-left: 22px; margin: 0 0 14px; }
  .sm-md li { margin: 3px 0; }
  .sm-md code { font-family: var(--font-mono); font-size: 12.5px; padding: 1px 5px; border-radius: 4px; background: var(--bg-tertiary); color: var(--text-primary); }
  .sm-md pre { padding: 12px 14px; border-radius: var(--radius-md, 9px); background: var(--bg-secondary); border: 1px solid var(--border-secondary); overflow-x: auto; }
  .sm-md pre code { padding: 0; background: none; }
  .sm-md blockquote { margin: 0 0 14px; padding: 4px 14px; border-left: 3px solid var(--accent); color: var(--text-tertiary); }
  .sm-md a { color: var(--text-accent); }
  .sm-md hr { border: none; border-top: 1px solid var(--border-secondary); margin: 20px 0; }
  .sm-md-empty { color: var(--text-quaternary); font-style: italic; }

  .sm-wl { display: inline; padding: 0 4px; margin: 0 -1px; border-radius: 4px; color: var(--text-accent); background: color-mix(in srgb, var(--accent) 11%, transparent); text-decoration: none; cursor: pointer; font-weight: 500; border-bottom: 1px solid color-mix(in srgb, var(--accent) 45%, transparent); transition: background-color var(--dur-fast) var(--ease-out); }
  .sm-wl:hover { background: color-mix(in srgb, var(--accent) 20%, transparent); }
  .sm-wl.sm-dangling { color: var(--text-tertiary); background: transparent; border-bottom-style: dotted; }
  .sm-wl.sm-dangling:hover { color: var(--text-accent); }

  .sm-editor { flex: 1; display: flex; flex-direction: column; min-height: 0; }
  .sm-title-input { margin: 24px 32px 0; padding: 6px 8px; border: 1px solid transparent; border-radius: var(--radius-md, 9px); background: transparent; color: var(--text-primary); outline: none; font-family: var(--font-display, inherit); font-size: 20px; font-weight: 650; letter-spacing: -0.02em; transition: border-color var(--dur-fast) var(--ease-out), background-color var(--dur-fast) var(--ease-out); }
  .sm-title-input:hover { background: var(--bg-hover); }
  .sm-title-input:focus { background: var(--bg-secondary); border-color: var(--accent); }
  .sm-text { flex: 1; min-height: 0; resize: none; border: none; outline: none; margin: 10px 32px 24px; padding: 0; background: transparent; color: var(--text-secondary); font-family: var(--font-mono); font-size: 13px; line-height: 1.7; }
  .sm-text::placeholder { color: var(--text-quaternary); }

  .sm-graph { flex: 1; position: relative; min-height: 0; overflow: hidden; background: radial-gradient(circle at 50% 40%, rgba(var(--accent-rgb, 212,175,86), 0.05), transparent 55%), var(--bg-primary); }
  .sm-graph.sm-mini { flex: none; height: 190px; border-radius: var(--radius-md, 9px); border: 1px solid var(--border-secondary); background: var(--bg-secondary); }
  .sm-graph > svg { width: 100%; height: 100%; display: block; }
  .sm-graph-edge { stroke: var(--text-quaternary); stroke-width: 1.2; opacity: 0.45; transition: opacity var(--dur-fast) var(--ease-out); }
  .sm-graph-edge.sm-lit { stroke: var(--accent); opacity: 0.9; stroke-width: 1.6; }
  .sm-graph.sm-ego .sm-graph-edge:not(.sm-lit) { opacity: 0.08; }
  .sm-graph-node { cursor: grab; transition: opacity var(--dur-fast) var(--ease-out); }
  .sm-graph-node:active { cursor: grabbing; }
  .sm-graph.sm-ego .sm-graph-node.sm-dim { opacity: 0.12; }
  .sm-graph-node circle { fill: var(--bg-tertiary); stroke: var(--text-quaternary); stroke-width: 1.4; transition: stroke var(--dur-fast) var(--ease-out), fill var(--dur-fast) var(--ease-out); }
  .sm-graph-node:hover circle, .sm-graph-node.sm-near circle { stroke: var(--accent); }
  .sm-graph-node.sm-on circle { fill: var(--accent); stroke: var(--accent); }
  .sm-graph-node.sm-on .sm-graph-ring { fill: none; stroke: var(--accent); stroke-opacity: 0.35; stroke-width: 1.2; }
  .sm-graph-node text { fill: var(--text-secondary); font-size: 11.5px; font-family: var(--font-sans, inherit); pointer-events: none; user-select: none; }
  .sm-graph.sm-mini .sm-graph-node text { font-size: 10px; }
  .sm-graph-node.sm-on text { fill: var(--text-primary); font-weight: 600; }
  .sm-graph-hud { position: absolute; top: 10px; left: 12px; right: 12px; display: flex; align-items: center; gap: 8px; font-size: 11px; color: var(--text-quaternary); font-family: var(--font-mono); pointer-events: none; }
  .sm-graph-hud > svg { width: 12px; height: 12px; flex-shrink: 0; }
  .sm-graph-hud b { color: var(--text-tertiary); font-weight: 600; font-family: var(--font-sans, inherit); }
  .sm-graph-hud .sm-hint { margin-left: auto; font-size: 10px; opacity: 0.8; }
  .sm-graph-empty { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; font-size: 13px; color: var(--text-quaternary); }

  .sm-inspector { min-width: 0; overflow-y: auto; overflow-x: hidden; padding: 14px 18px 18px; }
  .sm-inspector::-webkit-scrollbar { width: 7px; }
  .sm-inspector::-webkit-scrollbar-thumb { background: var(--scrollbar-thumb); border-radius: 4px; }
  .sm-inspector.sm-float { position: absolute; top: 0; right: 0; bottom: 0; z-index: 30; width: min(300px, 86cqw); background: var(--bg-raised, var(--bg-secondary)); border-left: 1px solid var(--border-primary); box-shadow: var(--shadow-lg); }
  .sm-insp-eyebrow { display: flex; align-items: center; justify-content: space-between; font-size: 12px; font-weight: 600; color: var(--text-tertiary); margin-bottom: 8px; }
  .sm-insp-eyebrow .sm-hub-tool { display: none; }
  .sm-inspector.sm-float .sm-insp-eyebrow .sm-hub-tool { display: inline-flex; }
  .sm-insp-title { font-size: 15px; font-weight: 600; color: var(--text-primary); line-height: 1.3; overflow-wrap: break-word; }
  .sm-insp-file { margin-top: 3px; font-family: var(--font-mono); font-size: 11px; color: var(--text-quaternary); overflow-wrap: anywhere; }
  .sm-insp-stats { display: flex; flex-wrap: wrap; gap: 4px 14px; margin: 12px 0 10px; font-size: 11.5px; color: var(--text-quaternary); font-variant-numeric: tabular-nums; }
  .sm-insp-stats b { color: var(--text-primary); font-weight: 600; font-family: var(--font-mono); }
  .sm-insp-tools { display: flex; gap: 2px; padding-bottom: 12px; border-bottom: 1px solid var(--border-secondary); margin-bottom: 14px; }
  .sm-insp-tool { display: inline-flex; padding: 5px; border: none; border-radius: var(--radius-sm, 6px); background: transparent; color: var(--text-quaternary); cursor: pointer; transition: color var(--dur-fast) var(--ease-out), background-color var(--dur-fast) var(--ease-out); }
  .sm-insp-tool:hover { color: var(--text-primary); background: var(--bg-hover); }
  .sm-insp-tool.sm-danger:hover { color: var(--danger); }
  .sm-insp-group { font-size: 12.5px; font-weight: 600; color: var(--text-primary); display: flex; align-items: center; gap: 7px; margin: 14px 0 6px; }
  .sm-insp-group:first-of-type { margin-top: 0; }
  .sm-insp-group.sm-toggle { cursor: pointer; user-select: none; }
  .sm-insp-group .sm-open-full { margin-left: auto; font-size: 10.5px; font-weight: 500; color: var(--text-quaternary); cursor: pointer; white-space: nowrap; }
  .sm-insp-group .sm-open-full:hover { color: var(--text-accent); }
  .sm-insp-link { display: flex; align-items: flex-start; gap: 7px; padding: 5px 7px; margin: 0 -7px; border-radius: var(--radius-sm, 6px); font-size: 12.5px; line-height: 1.35; color: var(--text-secondary); cursor: pointer; user-select: none; transition: background-color var(--dur-fast) var(--ease-out), color var(--dur-fast) var(--ease-out); }
  .sm-insp-link:hover { background: var(--bg-hover); color: var(--text-primary); }
  .sm-insp-link > svg { flex-shrink: 0; margin-top: 2px; color: var(--text-quaternary); }
  .sm-insp-link span { min-width: 0; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; white-space: normal; overflow-wrap: anywhere; }
  .sm-insp-link.sm-dangling { color: var(--text-quaternary); }
  .sm-insp-link.sm-dangling:hover { color: var(--text-accent); }
  .sm-insp-empty { font-size: 12px; color: var(--text-quaternary); }
  .sm-insp-blank { font-size: 12.5px; color: var(--text-quaternary); line-height: 1.5; }

  .sm-blank { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: var(--space-3); padding: var(--space-10) var(--space-5); text-align: center; }
  .sm-blank-title { font-size: 15px; font-weight: 600; color: var(--text-primary); }
  .sm-blank-sub { font-size: 13px; color: var(--text-tertiary); max-width: 46ch; line-height: 1.55; }
`;

function useStylesheet() {
  useEffect(() => {
    if (document.getElementById(STYLE_ID)) return;
    const el = document.createElement('style');
    el.id = STYLE_ID;
    el.textContent = stylesheet + memoryGraphStyles;
    document.head.appendChild(el);
  }, []);
}


type Side = 'tree' | 'insp';
const WIDTH_KEY: Record<Side, string> = { tree: 'spale.memory.treeW', insp: 'spale.memory.inspW' };
const WIDTH_DEFAULT: Record<Side, number> = { tree: 236, insp: 300 };
const WIDTH_MIN: Record<Side, number> = { tree: 180, insp: 240 };
const NOTE_MIN = 320;
const SPLIT_W = 1;
const INSP_HIDDEN_BELOW = 760;

function readWidth(side: Side): number {
  try {
    const raw = localStorage.getItem(WIDTH_KEY[side]);
    const n = raw == null ? NaN : Number(raw);
    return Number.isFinite(n) && n >= WIDTH_MIN[side] && n <= 4000 ? Math.round(n) : WIDTH_DEFAULT[side];
  } catch { return WIDTH_DEFAULT[side]; }
}

function writeWidth(side: Side, value: number | null): void {
  try {
    if (value == null) localStorage.removeItem(WIDTH_KEY[side]);
    else localStorage.setItem(WIDTH_KEY[side], String(Math.round(value)));
  } catch { }
}

function fitWidths(tree: number, insp: number, bodyW: number): { tree: number; insp: number } {
  let t = Math.max(WIDTH_MIN.tree, tree);
  let i = Math.max(WIDTH_MIN.insp, insp);
  if (bodyW <= 0) return { tree: t, insp: i };
  let over = t + i + NOTE_MIN + 2 * SPLIT_W - bodyW;
  if (over > 0) { const cut = Math.min(over, i - WIDTH_MIN.insp); i -= cut; over -= cut; }
  if (over > 0) { const cut = Math.min(over, t - WIDTH_MIN.tree); t -= cut; }
  return { tree: t, insp: i };
}

const LABEL_LINES = 3;
const CHAR_EM = 0.56;

export function wrapLabel(
  title: string, room: number, fontPx: number, floorPx = fontPx * 0.8,
): { lines: string[]; fontPx: number } {
  const words = title.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return { lines: [], fontPx };

  for (let size = fontPx; ; size = Math.max(floorPx, size - 0.75)) {
    const per = Math.max(4, Math.floor(Math.max(20, room) / (size * CHAR_EM)));
    const lines: string[] = [];
    let line = '';
    let over = false;
    for (const w of words) {
      const next = line ? `${line} ${w}` : w;
      if (next.length <= per) { line = next; continue; }
      if (line) lines.push(line);
      let rest = w;
      while (rest.length > per) { lines.push(rest.slice(0, per)); rest = rest.slice(per); }
      line = rest;
      if (lines.length > LABEL_LINES) { over = true; break; }
    }
    if (line) lines.push(line);
    if (!over && lines.length <= LABEL_LINES) return { lines, fontPx: size };
    if (size <= floorPx) {
      return { lines, fontPx: size };
    }
  }
}



interface Pt { x: number; y: number }

function ringLayout(ids: string[], w: number, h: number): Record<string, Pt> {
  const out: Record<string, Pt> = {};
  const cx = w / 2, cy = h / 2;
  const r = Math.max(50, Math.min(w, h) * 0.34);
  ids.forEach((id, i) => {
    const a = (i / Math.max(1, ids.length)) * Math.PI * 2 - Math.PI / 2;
    out[id] = { x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r };
  });
  return out;
}

function hops(edges: MemoryGraph['edges'], from: string, depth: number): Set<string> {
  const seen = new Set<string>([from]);
  let frontier = [from];
  for (let d = 0; d < depth; d++) {
    const next: string[] = [];
    for (const id of frontier) {
      for (const e of edges) {
        const other = e.from === id ? e.to : e.to === id ? e.from : null;
        if (other && !seen.has(other)) { seen.add(other); next.push(other); }
      }
    }
    frontier = next;
  }
  return seen;
}

const GraphView: React.FC<{
  graph: MemoryGraph;
  activeId: string | null;
  mini?: boolean;
  onOpen: (id: string) => void;
  onSaveLayout?: (hub: string, positions: Record<string, Pt>) => void;
}> = ({ graph, activeId, mini, onOpen, onSaveLayout }) => {
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 800, h: 500 });
  const [pos, setPos] = useState<Record<string, Pt>>({});
  const [hover, setHover] = useState<string | null>(null);
  const [shift, setShift] = useState(false);
  const drag = useRef<{ id: string; dx: number; dy: number; moved: boolean } | null>(null);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const ids = graph.nodes.map((n) => n.id);
    const ring = ringLayout(ids, size.w, size.h);
    const next: Record<string, Pt> = {};
    for (const n of graph.nodes) {
      next[n.id] = !mini && n.x != null && n.y != null ? { x: n.x, y: n.y } : ring[n.id];
    }
    setPos(next);
  }, [graph, size.w, size.h, mini]);

  useEffect(() => {
    const down = (e: KeyboardEvent) => { if (e.key === 'Shift') setShift(true); };
    const up = (e: KeyboardEvent) => { if (e.key === 'Shift') setShift(false); };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); };
  }, []);

  const onDown = (e: React.PointerEvent, id: string) => {
    const p = pos[id];
    if (!p) return;
    drag.current = { id, dx: e.clientX - p.x, dy: e.clientY - p.y, moved: false };
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    d.moved = true;
    setPos((prev) => ({ ...prev, [d.id]: { x: e.clientX - d.dx, y: e.clientY - d.dy } }));
  };
  const onUp = () => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (!d.moved) { onOpen(d.id); return; }
    if (!onSaveLayout) return;
    const node = graph.nodes.find((n) => n.id === d.id);
    if (!node) return;
    const mine: Record<string, Pt> = {};
    for (const n of graph.nodes) if (n.hub === node.hub && pos[n.id]) mine[n.id] = pos[n.id];
    onSaveLayout(node.hub, mine);
  };

  const focus = hover ?? activeId;
  const near = useMemo(() => (focus ? hops(graph.edges, focus, 1) : new Set<string>()), [graph.edges, focus]);
  const ego = shift && !!hover;
  const egoSet = useMemo(() => (ego && hover ? hops(graph.edges, hover, 2) : null), [graph.edges, ego, hover]);
  const lit = useMemo(() => {
    const s = new Set<string>();
    if (!focus) return s;
    for (const e of graph.edges) if (e.from === focus || e.to === focus) s.add(`${e.from}>${e.to}`);
    return s;
  }, [graph.edges, focus]);

  return (
    <div className={`sm-graph${mini ? ' sm-mini' : ''}${ego ? ' sm-ego' : ''}`} ref={box}>
      {!mini && (
        <div className="sm-graph-hud">
          <Share2 /><b>Graph view</b><span>{graph.nodes.length} memories · {graph.edges.length} links</span>
          <span className="sm-hint">Hold Shift and hover to see nearby links</span>
        </div>
      )}
      {graph.nodes.length === 0 ? (
        <div className="sm-graph-empty">Nothing to draw yet</div>
      ) : (
        <svg onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
          {graph.edges.map((e) => {
            const a = pos[e.from], b = pos[e.to];
            if (!a || !b) return null;
            return <line key={`${e.from}>${e.to}`} className={`sm-graph-edge${lit.has(`${e.from}>${e.to}`) ? ' sm-lit' : ''}`} x1={a.x} y1={a.y} x2={b.x} y2={b.y} />;
          })}
          {graph.nodes.map((n) => {
            const p = pos[n.id];
            if (!p) return null;
            const r = (mini ? 4 : 7) + Math.min(mini ? 4 : 8, Math.sqrt(n.words) * (mini ? 0.35 : 0.6));
            const on = n.id === activeId;
            const dim = egoSet ? !egoSet.has(n.id) : false;
            const isNear = !on && near.has(n.id);
            const fontPx = mini ? 10 : 11.5;
            const gap = r + 7;
            const roomRight = size.w - (p.x + gap) - 6;
            const roomLeft = p.x - gap - 6;
            const flip = roomRight < n.title.length * fontPx * 0.56 && roomLeft > roomRight;
            const wrapped = wrapLabel(n.title, flip ? roomLeft : roomRight, fontPx);
            const top = -((wrapped.lines.length - 1) * wrapped.fontPx * 1.15) / 2;
            return (
              <g
                key={n.id}
                className={`sm-graph-node${on ? ' sm-on' : ''}${dim ? ' sm-dim' : ''}${isNear ? ' sm-near' : ''}`}
                transform={`translate(${p.x},${p.y})`}
                onPointerDown={(e) => onDown(e, n.id)}
                onPointerEnter={() => setHover(n.id)}
                onPointerLeave={() => setHover(null)}
              >
                <title>{n.title}</title>
                {on && <circle className="sm-graph-ring" r={r + 7} />}
                <circle r={r} />
                <text
                  x={flip ? -gap : gap} y={top + 4}
                  textAnchor={flip ? 'end' : 'start'}
                  style={{ fontSize: `${wrapped.fontPx}px` }}
                >
                  {wrapped.lines.map((ln, li) => (
                    <tspan key={li} x={flip ? -gap : gap} dy={li === 0 ? 0 : wrapped.fontPx * 1.15}>{ln}</tspan>
                  ))}
                </text>
              </g>
            );
          })}
        </svg>
      )}
    </div>
  );
};


type Tab = MemoryWindowTab;
let walked = false;

const GRAPH: Tab = { kind: 'graph' };
const tabKey = (t: Tab) => (t.kind === 'graph' ? '#graph' : t.kind === 'hub' ? `#hub:${t.path}` : t.id);
type Found = { path: string; name: string; count: number };


const LIVE_MS = 30_000;

interface RunLine { at: string; clock: string; who: string; what: string }

function readableAuthor(raw: string): string {
  const who = raw.trim();
  if (!who) return '';
  if (!/^[a-z][a-z0-9 .-]{0,20}$/i.test(who)) return '';
  if (/[0-9a-f]{8,}/i.test(who)) return '';
  return who;
}

function parseRunLine(raw: string): RunLine {
  const body = raw.replace(/^-\s*/, '');
  const parts = body.split(' · ');
  if (parts.length < 3) return { at: '', clock: '', who: '', what: body };
  const at = parts[0].trim();
  return {
    at,
    clock: at.slice(11, 16) || at,
    who: readableAuthor(parts[1]),
    what: parts.slice(2).join(' · ').trim(),
  };
}

const EVENT_WORDS = [
  'session started', 'session ended', 'session resumed',
  'tile opened', 'tile closed',
  'memory written', 'memory read', 'memory renamed',
  'turn finished', 'turn started',
  'prompt sent', 'project opened', 'workspace opened',
  'swarm started', 'agent launched', 'agent stopped',
  'moved',
];

export function splitEventWord(what: string): { before: string; word: string; after: string } {
  const hay = (what ?? '').toLowerCase();
  let at = -1;
  let hit = '';
  for (const w of EVENT_WORDS) {
    const i = hay.indexOf(w);
    if (i < 0) continue;
    if (at < 0 || i < at || (i === at && w.length > hit.length)) { at = i; hit = w; }
  }
  if (at < 0) return { before: what, word: '', after: '' };
  return { before: what.slice(0, at), word: what.slice(at, at + hit.length), after: what.slice(at + hit.length) };
}

const PATH_CHARS = 20;

function shortPath(raw: string | undefined, max = PATH_CHARS): string {
  const p = (raw ?? '').trim();
  if (p.length <= max) return p;
  const sep = p.includes('\\') ? '\\' : '/';
  const parts = p.split(/[\\/]+/).filter(Boolean);
  const last = parts[parts.length - 1] ?? p;
  const head = parts.length > 1 ? parts[0] : '';
  for (const form of [head && `${head}${sep}…${sep}${last}`, `…${sep}${last}`]) {
    if (form && form.length <= max) return form;
  }
  return last;
}

function todayStamp(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

const CHANGE_WORD: Record<MemoryChange['kind'], string> = {
  created: 'written',
  updated: 'changed',
  linked: 'linked',
  renamed: 'renamed',
  deleted: 'deleted',
};

const DROP_MAX_FILES = 12;
const DROP_MAX_BYTES = 512 * 1024;
const DROP_TEXT = /\.(md|markdown|mdx|txt|text|log|json|ya?ml|csv|tsv|ini|toml|rst|org)$/i;

const DISTILL_POLL_MS = 4_000;
const DISTILL_POLLS = 90;
const DISTILL_ASKED_MS = 60_000;

type FreshHubs = { hubs: MemoryHub[] | null; reread: boolean };

type Made = { id: string; filed: boolean };

interface RetainedMemoryDraft {
  tabs: Tab[]; active: Tab | null; note: MemoryNote; title: string; body: string; editing: boolean;
  automationPending?:boolean;
}
const retainedMemoryDrafts = new Map<string, RetainedMemoryDraft>();
const memorySaveOperations = new Map<string, Promise<boolean>>();

export const MemoryPanel: React.FC<{instanceId?:string; ownerRowKey?:string;restoreState?:MemoryWindowState;reviewedRestore?:boolean}> = ({instanceId, ownerRowKey, restoreState,reviewedRestore}) => {
  useStylesheet();
  const toast = useToastStore.getState;
  const [draftKey] = useState(() => `${useProjectStore.getState().currentProject?.metadata.id ?? 'none'}:${instanceId ?? 'dock_spale_memory'}`);
  const [restoredDraft] = useState(() => retainedMemoryDrafts.get(draftKey));
  const [initialRestore] = useState(() => restoreState);
  const [ownerProjectId] = useState(() => useProjectStore.getState().currentProject?.metadata.id);
  const owningRow = useOpenWorkspacesStore(state => state.entries.find(row =>
    row.toolWindows?.some(window => window.id === instanceId)
    || (!instanceId && row.contents.includes('memory') && !row.toolWindows?.some(window => window.kind === 'memory')))?.key ?? ownerRowKey);
  const mounted = useRef(true);
  const saveRef = useRef<(persist?:MemoryPersist) => Promise<boolean>>(async () => false);
  const storedBaselineRef = useRef<MemoryNote|null>(restoredDraft?.note??null);
  const automationHolds = useRef(0);
  const automationPending = useRef(restoredDraft?.automationPending===true);
  const automationSaving = useRef(false);
  const [automationEpoch,setAutomationEpoch]=useState(0);
  const panelRef = useRef<HTMLDivElement>(null);
  const [resourceKey] = useState(() => `memory-note-editor:${instanceId ?? 'legacy'}:${crypto.randomUUID()}`);
  const ownsKeyboardEvent = useCallback((event: KeyboardEvent) => {
    const panel = panelRef.current;
    if (!panel || panel.inert || event.defaultPrevented || !(event.target instanceof Node) || !panel.contains(event.target)) return false;
    const bounds = panel.getBoundingClientRect();
    return bounds.width > 0 && bounds.height > 0;
  }, []);

  const [hubs, setHubs] = useState<MemoryHub[]>([]);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [list, setList] = useState<MemoryNoteSummary[]>([]);
  const [graph, setGraph] = useState<MemoryGraph>({ nodes: [], edges: [] });
  const [found, setFound] = useState<Found[] | null>(null);
  const [tabs, setTabs] = useState<Tab[]>(() => restoredDraft?.tabs ?? initialRestore?.tabs ?? []);
  const [active, setActive] = useState<Tab | null>(() => restoredDraft ? restoredDraft.active : initialRestore?.active ?? null);
  useEffect(() => {
    if (!instanceId || ownerProjectId !== useProjectStore.getState().currentProject?.metadata.id) return;
    useOpenWorkspacesStore.getState().setToolWindowState(instanceId,{version:1,kind:'memory',tabs,active});
  }, [instanceId,ownerProjectId,tabs,active]);
  const [note, setNote] = useState<MemoryNote | null>(() => restoredDraft?.note ?? null);
  const [editing, setEditing] = useState(() => restoredDraft?.editing ?? false);
  const [title, setTitle] = useState(() => restoredDraft?.title ?? '');
  const [body, setBody] = useState(() => restoredDraft?.body ?? '');
  const [dirty, setDirty] = useState(() => !!restoredDraft);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [localGraph, setLocalGraph] = useState(true);
  const tabsRef = useRef<HTMLDivElement>(null);
  const activeTabRef = useRef<HTMLDivElement>(null);
  const [tabList, setTabList] = useState(false);
  const [dragFile, setDragFile] = useState<{ hub: string; file: string } | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [fileOver, setFileOver] = useState<string | null>(null);
  const bufferFor = useRef<string | null>(restoredDraft?.note.id ?? null);
  const noteLoadSequence = useRef(0);
  const editorDirty = useRef(dirty); editorDirty.current = dirty;
  const editorDraft = useRef({ id: bufferFor.current, title, body });
  editorDraft.current = { id: bufferFor.current, title, body };
  const [noteLoadError, setNoteLoadError] = useState<{ id: string; message: string } | null>(null);
  const editingRef = useRef(editing); editingRef.current = editing;
  const automationMemoryRef = useRef<MemoryEditorController | null>(null);
  automationMemoryRef.current = {
    read: () => ({ path: bufferFor.current, title: editorDraft.current.title, body: editorDraft.current.body,
      dirty: editorDirty.current, saving: memorySaveOperations.has(draftKey), editing: editingRef.current }),
    edit: (nextTitle, nextBody) => {
      if (!bufferFor.current || editorDraft.current.id !== bufferFor.current) throw Error('The Memory note is still loading.');
      editorDraft.current = { id: bufferFor.current, title: nextTitle, body: nextBody };
      editorDirty.current = true;
      if(automationHolds.current)automationPending.current=true;
      setTitle(nextTitle); setBody(nextBody); setDirty(true);
      invalidateMemoryCloseGuards(draftKey);
    },
    view: nextEditing => { editingRef.current = nextEditing; setEditing(nextEditing); },
    save: async persist => {automationSaving.current=true;try{return await saveRef.current(persist);}finally{automationSaving.current=false;}},
    hold: () => {automationHolds.current++;let released=false;return()=>{if(released)return;released=true;automationHolds.current--;setAutomationEpoch(n=>n+1);};},
    transfer: () => ({version:1,kind:'memory',tabs:tabs.map(tab=>({...tab})),active:active?{...active}:null}),
  };
  useEffect(() => registerAutomationMemory(draftKey, {
    read: () => automationMemoryRef.current!.read(), edit: (...args) => automationMemoryRef.current!.edit(...args),
    view: (...args) => automationMemoryRef.current!.view(...args), save: persist => automationMemoryRef.current!.save(persist),
    hold:()=>automationMemoryRef.current!.hold!(),transfer:()=>automationMemoryRef.current!.transfer!(),
  }), [draftKey]);

  useLayoutEffect(() => {
    if (dirty && note && bufferFor.current === note.id) {
      retainedMemoryDrafts.set(draftKey, { tabs, active, note, title, body, editing, automationPending:automationPending.current });
    } else if (!dirty) {
      retainedMemoryDrafts.delete(draftKey);
    }
  }, [draftKey, tabs, active, note, title, body, editing, dirty]);
  useLayoutEffect(() => { invalidateMemoryCloseGuards(draftKey); }, [draftKey, dirty, title, body]);
  useEffect(() => {
    mounted.current = true;
    const unregister = registerMemoryCloseGuards(draftKey, instanceId ?? 'dock_spale_memory', owningRow, {
      dirty: () => editorDirty.current,
      flush: () => saveRef.current(),
    });
    return () => { mounted.current = false; unregister(); };
  }, [draftKey, instanceId, owningRow]);

  const [journal, setJournal] = useState<string[]>([]);
  const [changes, setChanges] = useState<MemoryChange[]>([]);
  const [distill, setDistill] = useState<MemoryDistillStatus | null>(null);
  const [asked, setAsked] = useState<{ hub: string; at: number } | null>(null);
  const projectPath = useFileExplorerStore((s) => s.rootPath);
  const metadataPartial = graph.metadataPartial || list.some(item => item.metadataPartial);
  useEffect(() => {
    if (!note) { reportResources(resourceKey, []); return; }
    reportResources(resourceKey, [{ id: `${resourceKey}:${note.id}`, owner: 'memory', kind: 'editor',
      estimatedBytes: stringBytes(note.body) + stringBytes(body) + stringBytes(title),
      priority: dirty || editing ? 'pinned' : 'high', lastAccessed: Date.now(), visible: true, focused: editing,
      dirty, reconstructable: !dirty, durable: !dirty }]);
    return () => reportResources(resourceKey, []);
  }, [resourceKey, note, body, title, dirty, editing]);


  const activeId = active?.kind === 'note' ? active.id : null;
  const activeHub = active?.kind === 'hub' ? active.path : null;

  const bodyRef = useRef<HTMLDivElement>(null);
  const treeRef = useRef<HTMLDivElement>(null);
  const inspRef = useRef<HTMLElement>(null);
  const [bodyW, setBodyW] = useState(0);
  const [treeW, setTreeW] = useState(() => readWidth('tree'));
  const [inspW, setInspW] = useState(() => readWidth('insp'));
  const [resizing, setResizing] = useState<Side | null>(null);
  const [inspFloat, setInspFloat] = useState(false);
  const dragCol = useRef<{ side: Side; startX: number; startW: number; max: number; last: number | null } | null>(null);

  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBodyW(el.clientWidth));
    ro.observe(el);
    setBodyW(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const cols = fitWidths(treeW, inspW, bodyW);
  const inspNarrow = bodyW > 0 && bodyW < INSP_HIDDEN_BELOW;

  const onSplitDown = (side: Side, e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const body = bodyRef.current?.clientWidth ?? bodyW;
    const other = (side === 'tree' ? inspRef.current : treeRef.current)?.offsetWidth ?? 0;
    const max = Math.max(WIDTH_MIN[side], body - 2 * SPLIT_W - other - NOTE_MIN);
    dragCol.current = { side, startX: e.clientX, startW: side === 'tree' ? cols.tree : cols.insp, max, last: null };
    e.currentTarget.setPointerCapture(e.pointerId);
    setResizing(side);
  };
  const onSplitMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragCol.current;
    if (!d) return;
    const dx = e.clientX - d.startX;
    const raw = d.side === 'tree' ? d.startW + dx : d.startW - dx;
    const w = Math.round(Math.min(d.max, Math.max(WIDTH_MIN[d.side], raw)));
    d.last = w;
    (d.side === 'tree' ? setTreeW : setInspW)(w);
  };
  const onSplitUp = () => {
    const d = dragCol.current;
    if (!d) return;
    dragCol.current = null;
    setResizing(null);
    if (d.last != null) writeWidth(d.side, d.last);
  };
  const resetSplit = (side: Side) => {
    (side === 'tree' ? setTreeW : setInspW)(WIDTH_DEFAULT[side]);
    writeWidth(side, null);
  };

  const readDistill = useCallback(async () => {
    try {
      const s = await window.spalestudio.memoryDistillStatus?.();
      setDistill(s && s.ok ? s : null);
    } catch {
      setDistill(null);
    }
  }, []);

  const reload = useCallback(async () => {
    const [h, l, g] = await Promise.all([
      window.spalestudio.memoryHubsGet(),
      window.spalestudio.memoryNotesGet(),
      window.spalestudio.memoryGraph(),
    ]);
    setHubs(h); setList(l); setGraph(g); setLoading(false);
    void readDistill();
  }, [readDistill]);

  const setUp = useRef(false);
  const autoSetUp = useCallback(async (walk: boolean) => {
    const bridge = window.spalestudio;
    try {
      const global = await bridge.memoryGlobalHubState();
      if (global?.ok && global.exists === false) await bridge.memorySeedGlobalHub();
    } catch { }

    const project = useFileExplorerStore.getState().rootPath?.trim();
    if (project) {
      try {
        const state = await bridge.memoryProjectHubState(project);
        if (state?.ok && state.exists === false) await bridge.memoryProjectHubCreate(project);
      } catch { }
    }

    if (walk && !walked) {
      walked = true;
      const rest: Found[] = [];
      try {
        const found = await bridge.memoryDiscoverHubs();
        const known = new Set((await bridge.memoryHubsGet()).map((x) => x.path.toLowerCase()));
        for (const f of found ?? []) {
          if (known.has(f.path.toLowerCase())) continue;
          if (!(f.count > 0)) continue;
          try {
            const res = await bridge.memoryHubAdd(f.path);
            if (!res?.ok) rest.push(f);
          } catch { rest.push(f); }
        }
      } catch { }
      setFound(rest);
    }
    await reload();
  }, [reload]);

  useEffect(() => {
    void (async () => {
      await reload();
      if(reviewedRestore)return;
      if (setUp.current) return;
      setUp.current = true;
      await autoSetUp(true);
    })();
  }, [reload, autoSetUp,reviewedRestore]);

  useEffect(() => {
    const project = projectPath?.trim();
    if (reviewedRestore || !project || !setUp.current) return;
    let alive = true;
    void (async () => {
      try {
        const state = await window.spalestudio.memoryProjectHubState(project);
        if (!alive || !state?.ok || state.exists !== false) return;
        const made = await window.spalestudio.memoryProjectHubCreate(project);
        if (alive && made?.ok) await reload();
      } catch { }
    })();
    return () => { alive = false; };
  }, [projectPath, reload,reviewedRestore]);

  const readLive = useCallback(async (hub: string | null) => {
    if (!hub) { setJournal([]); setChanges([]); return; }
    const [tail, ch] = await Promise.all([
      window.spalestudio.memoryJournalTail(hub, 200).catch(() => null),
      window.spalestudio.memoryChanges(hub, undefined, 60).catch(() => null),
    ]);
    setJournal(tail?.ok ? tail.lines ?? [] : []);
    setChanges(ch?.ok ? ch.changes ?? [] : []);
  }, []);

  useEffect(() => { void readLive(activeHub); }, [activeHub, readLive]);

  useEffect(() => {
    if (!activeHub) return undefined;
    const t = window.setInterval(() => { void readLive(activeHub); }, LIVE_MS);
    return () => window.clearInterval(t);
  }, [activeHub, readLive]);

  useEffect(() => window.spalestudio.onMemoryChanged?.(() => {
    void reload();
    void readLive(activeHub);
  }), [reload, readLive, activeHub]);

  const loadNote = useCallback(async (id: string | null) => {
    const sequence = ++noteLoadSequence.current;
    setNoteLoadError(null);
    const retainDirty = () => {
      if (!editorDirty.current) return false;
      if (bufferFor.current && bufferFor.current !== id) {
        setActive({ kind: 'note', id: bufferFor.current });
        toast().addToast('info', 'Save the current memory before opening another one.');
      }
      return true;
    };
    if (retainDirty()) return;
    if (!id) { setNote(null); bufferFor.current = null; return; }
    try {
      const n = await window.spalestudio.memoryNoteGet(id);
      if (sequence !== noteLoadSequence.current || retainDirty()) return;
      setNote(n);
      storedBaselineRef.current=n?{...n}:null;
      setTitle(n?.title ?? '');
      setBody(n?.body ?? '');
      bufferFor.current = n ? id : null;
      editorDraft.current = { id: bufferFor.current, title: n?.title ?? '', body: n?.body ?? '' };
      editorDirty.current = false;
      setDirty(false);
    } catch (error) {
      if (sequence !== noteLoadSequence.current) return;
      const message = error instanceof Error ? error.message : String(error);
      setNoteLoadError({ id, message: message || 'Could not open this memory.' });
      toast().addToast('error', message || 'Could not open this memory.');
    }
  }, [toast]);

  useEffect(() => { void loadNote(activeId); }, [activeId, loadNote]);

  const open = useCallback((t: Tab) => {
    setTabs((prev) => (prev.some((x) => tabKey(x) === tabKey(t)) ? prev : [...prev, t]));
    setActive(t);
    if (t.kind === 'note') setEditing(false);
  }, []);

  const [noteRequest, setNoteRequest] = useState<MemoryNoteRequest | null>(null);
  const noteRetry = useRef<MemoryNoteRequest | null>(null);
  useEffect(() => {
    const onAsk = (e: Event) => {
      const target=(e as CustomEvent<MemoryNoteRequest>).detail?.targetTabId ?? 'dock_spale_memory';
      if (target !== (instanceId ?? 'dock_spale_memory')) return;
      takePendingMemoryNote(instanceId);
      const detail = (e as CustomEvent<MemoryNoteRequest>).detail;
      if (detail?.hub && detail?.title) { noteRetry.current = null; setNoteRequest(detail); }
    };
    window.addEventListener(OPEN_MEMORY_NOTE_EVENT, onAsk);
    const waiting = takePendingMemoryNote(instanceId);
    if (waiting) { noteRetry.current = null; setNoteRequest(waiting); }
    return () => window.removeEventListener(OPEN_MEMORY_NOTE_EVENT, onAsk);
  }, [instanceId]);

  useEffect(() => {
    if (!noteRequest || loading) return;
    const wanted = noteRequest.title.trim().toLowerCase();
    const hub = noteRequest.hub.trim().toLowerCase();
    const hit = list.find((n) => n.title.trim().toLowerCase() === wanted && n.hub.trim().toLowerCase() === hub)
      ?? list.find((n) => n.title.trim().toLowerCase() === wanted);
    if (!hit && noteRetry.current !== noteRequest) {
      noteRetry.current = noteRequest;
      void reload();
      return;
    }
    open(hit ? { kind: 'note', id: hit.id } : { kind: 'hub', path: noteRequest.hub });
    noteRetry.current = null;
    setNoteRequest(null);
  }, [noteRequest, list, loading, open, reload]);

  const close = useCallback((t: Tab) => {
    setTabs((prev) => {
      const i = prev.findIndex((x) => tabKey(x) === tabKey(t));
      const next = prev.filter((x) => tabKey(x) !== tabKey(t));
      setActive((cur) => (cur && tabKey(cur) === tabKey(t) ? next[Math.max(0, i - 1)] ?? null : cur));
      return next;
    });
  }, []);

  const save = useCallback(async (persist?:MemoryPersist): Promise<boolean> => {
    if((automationHolds.current||automationPending.current)&&!automationSaving.current)return false;
    const existing = memorySaveOperations.get(draftKey);
    if (existing) {
      const ok = await existing;
      return ok && !editorDirty.current;
    }
    const id = bufferFor.current;
    const captured = { ...editorDraft.current };
    if (!editorDirty.current) return true;
    if (!id || captured.id !== id) return false;
    const operation = (async () => {
      try {
        const res = await (persist?persist(id,captured.title,captured.body,storedBaselineRef.current):window.spalestudio.memoryNoteSave(id, captured.title, captured.body));
        if (!res.ok) { toast().addToast('error', res.error ?? 'Could not save the memory.'); return false; }
        if (res.note) toast().addToast('info', res.note);
        const stillOwnsBuffer = bufferFor.current === id;
        const nextId = res.renamed && res.id ? res.id : id;
        if (nextId !== id) {
          if (mounted.current) {
            setTabs(previous => previous.map(tab => tab.kind === 'note' && tab.id === id ? { kind: 'note', id: nextId } : tab));
            setActive(current => current?.kind === 'note' && current.id === id ? { kind: 'note', id: nextId } : current);
            if (stillOwnsBuffer) setNote(current => current?.id === id ? { ...current, id: nextId } : current);
          }
          if (stillOwnsBuffer) {
            bufferFor.current = nextId;
            editorDraft.current = { ...editorDraft.current, id: nextId };
          }
          const retained = retainedMemoryDrafts.get(draftKey);
          if (retained?.note.id === id) retainedMemoryDrafts.set(draftKey, { ...retained, note: { ...retained.note, id: nextId },
            tabs: retained.tabs.map(tab => tab.kind === 'note' && tab.id === id ? { kind: 'note', id: nextId } : tab),
            active: retained.active?.kind === 'note' && retained.active.id === id ? { kind: 'note', id: nextId } : retained.active });
        }
        if (!stillOwnsBuffer || editorDraft.current.title !== captured.title || editorDraft.current.body !== captured.body) return false;
        const retained = retainedMemoryDrafts.get(draftKey);
        if (retained?.note.id === nextId && retained.title === captured.title && retained.body === captured.body) retainedMemoryDrafts.delete(draftKey);
        editorDirty.current = false;
        automationPending.current = false;
        invalidateMemoryCloseGuards(draftKey);
        if (mounted.current) {
          setDirty(false);
          await reload();
          await loadNote(bufferFor.current);
        }
        settleMemoryCloseGuards(draftKey);
        return true;
      } catch (error) {
        toast().addToast('error', error instanceof Error ? error.message : String(error));
        return false;
      }
    })();
    memorySaveOperations.set(draftKey, operation);
    try { return await operation; }
    finally {
      if (memorySaveOperations.get(draftKey) === operation) memorySaveOperations.delete(draftKey);
      settleAutomationMemory(draftKey);
    }
  }, [draftKey, reload, loadNote, toast]);
  saveRef.current = save;

  useEffect(() => {
    if (!dirty) return;
    const t = window.setTimeout(() => { if(!automationHolds.current&&!automationPending.current)void save(); }, 1200);
    return () => window.clearTimeout(t);
  }, [dirty, title, body, save, automationEpoch]);

  const addHubPath = useCallback(async (dir: string) => {
    const res = await window.spalestudio.memoryHubAdd(dir);
    if (!res.ok) { toast().addToast('error', res.error ?? 'Could not add that folder.'); return; }
    setFound((f) => (f ? f.filter((x) => x.path !== dir) : f));
    await reload();
  }, [reload, toast]);

  const addHub = useCallback(async () => {
    const dir = await pickFolder({ title: 'Choose the hub folder', confirmLabel: 'Add', key: 'memoryHub' });
    if (dir) await addHubPath(dir);
  }, [addHubPath]);

  const discover = useCallback(async () => { walked = false; await autoSetUp(true); }, [autoSetUp]);

  const addFoundHub = useCallback(async (f: Found) => {
    const ok = await window.spalestudio.showConfirmDialog(
      'Add this memory hub',
      `SpaleStudio found memories in ${f.path}. Adding it lets this panel and your agents read and write the notes in that folder. Nothing else about the folder changes.`,
      'Trust and add',
    );
    if (!ok) return;
    const res = await window.spalestudio.memoryHubTrustAndAdd(f.path);
    if (!res.ok) { toast().addToast('error', res.error ?? 'Could not add that folder.'); return; }
    setFound((prev) => (prev ? prev.filter((x) => x.path !== f.path) : prev));
    await reload();
    open({ kind: 'hub', path: f.path });
  }, [reload, open, toast]);

  const removeHub = useCallback(async (h: MemoryHub) => {
    const ok = await window.spalestudio.showConfirmDialog(
      'Remove hub',
      `Stop showing "${h.name}" here? Files on disk are not deleted — add the folder again to bring its memories back.`,
      'Remove',
    );
    if (!ok) return;
    await window.spalestudio.memoryHubRemove(h.path);
    setTabs((prev) => prev.filter((t) => (
      t.kind === 'graph' ? true : t.kind === 'hub' ? t.path !== h.path : !t.id.startsWith(h.path)
    )));
    setActive((cur) => (cur?.kind === 'hub' && cur.path === h.path ? null : cur));
    await reload();
  }, [reload]);

  const renameHub = useCallback(async (h: MemoryHub) => {
    const name = await window.spalestudio.showInputDialog('Rename hub', 'What should it be called?', h.name);
    if (!name || name === h.name) return;
    const res = await window.spalestudio.memoryHubRename(h.path, name);
    if (!res.ok) toast().addToast('error', res.error ?? 'Could not rename the hub.');
    await reload();
  }, [reload, toast]);

  const newSection = useCallback(async (h: MemoryHub) => {
    const name = await window.spalestudio.showInputDialog('New section', 'What is it called?', '');
    if (!name) return;
    const res = await window.spalestudio.memorySectionCreate(h.path, name);
    if (!res.ok) toast().addToast('error', res.error ?? 'Could not create the section.');
    await reload();
  }, [reload, toast]);

  const renameSection = useCallback(async (hub: string, id: string, current: string) => {
    const name = await window.spalestudio.showInputDialog('Rename section', 'What should it be called?', current);
    if (!name || name === current) return;
    await window.spalestudio.memorySectionRename(hub, id, name);
    await reload();
  }, [reload]);

  const deleteSection = useCallback(async (hub: string, id: string, name: string) => {
    const ok = await window.spalestudio.showConfirmDialog(
      'Delete section',
      `Delete "${name}"? Its memories return to the root of the hub. Nothing on disk changes.`,
      'Delete',
    );
    if (!ok) return;
    await window.spalestudio.memorySectionDelete(hub, id);
    await reload();
  }, [reload]);

  const dropInto = useCallback(async (hub: string, section: string) => {
    const d = dragFile;
    setDragFile(null); setDropTarget(null);
    if (!d || d.hub !== hub) return;
    await window.spalestudio.memorySectionAssign(hub, d.file, section);
    await reload();
  }, [dragFile, reload]);


  const fileIntoRaw = useCallback(async (hub: string, id: string, fresh?: FreshHubs): Promise<boolean> => {
    const file = id.split(/[\\/]/).pop() ?? '';
    if (!file) return false;
    const shelf = (known: readonly MemoryHub[] | null | undefined): string | null =>
      areaSectionId(known?.find((h) => h.path === hub)?.sections, AREA_RAW);

    let section = shelf(fresh?.hubs ?? hubs);
    if (!section && !fresh?.reread) {
      if (fresh) fresh.reread = true;
      try {
        const now = await window.spalestudio.memoryHubsGet();
        if (fresh) fresh.hubs = now;
        section = shelf(now);
      } catch { }
    }
    if (!section) return false;
    const res = await window.spalestudio.memorySectionAssign(hub, file, section);
    return res?.ok === true;
  }, [hubs]);

  const makeNote = useCallback(async (
    hub: string, name: string, body?: string, fresh?: FreshHubs,
  ): Promise<Made> => {
    const res = await window.spalestudio.memoryNoteCreate(hub, name);
    if (!res.ok || !res.id) {
      toast().addToast('error', res.error ?? 'Could not create the memory.');
      return { id: '', filed: false };
    }
    const filed = await fileIntoRaw(hub, res.id, fresh);
    if (body) await window.spalestudio.memoryNoteSave(res.id, res.title ?? name, body);
    return { id: res.id, filed };
  }, [fileIntoRaw, toast]);

  const createIn = useCallback(async (hub: string, presetTitle?: string) => {
    const name = presetTitle ?? (await window.spalestudio.showInputDialog('New memory', 'What is it called?', ''));
    if (!name) return;
    const { id } = await makeNote(hub, name);
    await reload();
    if (id) { open({ kind: 'note', id }); setEditing(true); }
  }, [reload, open, makeNote]);

  const newMemory = useCallback(async () => {
    if (hubs.length === 0) { toast().addToast('info', 'Add a hub folder first.'); return; }
    await createIn(note?.hub ?? hubs[0].path);
  }, [hubs, note, createIn, toast]);

  const freeTitle = useCallback((taken: Set<string>, wanted: string): string => {
    if (!taken.has(wanted.toLowerCase())) return wanted;
    for (let i = 2; i < 100; i += 1) {
      const next = `${wanted} (${i})`;
      if (!taken.has(next.toLowerCase())) return next;
    }
    return `${wanted} (${Date.now()})`;
  }, []);

  const titlesIn = useCallback(
    (hub: string): Set<string> =>
      new Set(list.filter((n) => n.hub === hub).map((n) => n.title.toLowerCase())),
    [list],
  );

  const dropFiles = useCallback(async (hub: string, dt: DataTransfer | null) => {
    setFileOver(null);
    const all = Array.from(dt?.files ?? []);
    const files = all.slice(0, DROP_MAX_FILES);
    const overflow = all.length - files.length;
    if (files.length === 0) {
      toast().addToast('info', 'Only text files under 512 KB can be dropped into a hub.');
      return;
    }
    const fresh: FreshHubs = { hubs: null, reread: false };
    const claimed = titlesIn(hub);
    let first = '';
    let made = 0;
    let filed = 0;
    let refused = 0;
    for (const f of files) {
      if (!DROP_TEXT.test(f.name) && !f.type.startsWith('text/')) { refused += 1; continue; }
      if (f.size > DROP_MAX_BYTES) { refused += 1; continue; }
      let text = '';
      try { text = await f.text(); } catch { refused += 1; continue; }
      if (!text.trim()) { refused += 1; continue; }
      const title = freeTitle(claimed, f.name.replace(/\.[^.]+$/, ''));
      const note = await makeNote(hub, title, text, fresh);
      if (!note.id) continue;
      claimed.add(title.toLowerCase());
      if (!first) first = note.id;
      made += 1;
      if (note.filed) filed += 1;
    }
    await reload();
    const cut = overflow > 0 ? ` · ${overflow} more than one drop takes` : '';
    if (made > 0) {
      open({ kind: 'note', id: first });
      const name = hubs.find((h) => h.path === hub)?.name ?? 'this hub';
      const landed = filed === made
        ? (made === 1 ? 'Filed under Raw' : `${made} notes filed under Raw`)
        : filed === 0
          ? (made === 1 ? `Added to ${name}` : `${made} notes added to ${name}`)
          : `${filed} of ${made} notes filed under Raw`;
      toast().addToast('success', `${landed}${cut}.`);
    } else if (refused > 0 || overflow > 0) {
      toast().addToast('info', `Only text files under 512 KB can be dropped into a hub${cut}.`);
    }
  }, [makeNote, freeTitle, titlesIn, hubs, reload, open, toast]);

  const distillNow = useCallback(async (hub: string) => {
    const res = await window.spalestudio.memoryDistillNow(hub);
    if (!res.ok) { setAsked(null); toast().addToast('info', res.error ?? 'Nothing was distilled.'); return; }
    setAsked({ hub, at: Date.now() });
    await readDistill();
  }, [readDistill, toast]);

  const treeOrder = useCallback((hubPath: string): MemoryNoteSummary[] => {
    const mine = list.filter((n) => n.hub === hubPath);
    const hub = hubs.find((h) => h.path === hubPath);
    if (!hub) return mine;
    const filed = new Set(hub.sections.flatMap((s) => s.memoryFiles));
    return [
      ...orderSections(hub.sections).flatMap((s) => mine.filter((n) => s.memoryFiles.includes(n.file))),
      ...mine.filter((n) => !filed.has(n.file)),
    ];
  }, [list, hubs]);

  const removeNote = useCallback(async (target: { id: string; hub: string; title: string }) => {
    const ok = await window.spalestudio.showConfirmDialog(
      'Delete memory',
      `Delete "${target.title}" from disk? Links pointing at it stay where they are and become dangling.`,
      'Delete',
    );
    if (!ok) return;
    await window.spalestudio.memoryNoteDelete(target.id);
    if (bufferFor.current === target.id) { bufferFor.current = null; setDirty(false); }
    const order = treeOrder(target.hub);
    const at = order.findIndex((n) => n.id === target.id);
    const next = at >= 0 ? order[at + 1] ?? order[at - 1] ?? null : null;
    close({ kind: 'note', id: target.id });
    if (activeId === target.id && next) open({ kind: 'note', id: next.id });
    await reload();
  }, [treeOrder, activeId, close, open, reload]);

  const remove = useCallback(async () => {
    if (note) await removeNote(note);
  }, [note, removeNote]);

  const renameNote = useCallback(async (n: MemoryNoteSummary) => {
    const name = await window.spalestudio.showInputDialog('Rename memory', 'What should it be called?', n.title);
    if (!name || name === n.title) return;
    const wasOpen = bufferFor.current === n.id;
    let text = body;
    if (!wasOpen) {
      try {
        const full = await window.spalestudio.memoryNoteGet(n.id);
        if (!full) return;
        text = full.body;
      } catch (error) {
        toast().addToast('error', error instanceof Error ? error.message : String(error));
        return;
      }
    }
    const res = await window.spalestudio.memoryNoteSave(n.id, name, text);
    if (!res.ok) { toast().addToast('error', res.error ?? 'Could not rename the memory.'); return; }
    if (res.note) toast().addToast('info', res.note);
    const newId = res.id && res.id !== n.id ? res.id : n.id;
    if (newId !== n.id) {
      setTabs((prev) => prev.map((t) => (t.kind === 'note' && t.id === n.id ? { kind: 'note', id: newId } : t)));
      setActive((cur) => (cur?.kind === 'note' && cur.id === n.id ? { kind: 'note', id: newId } : cur));
    }
    if (wasOpen) { bufferFor.current = newId; setTitle(name); setDirty(false); }
    await reload();
    if (wasOpen) await loadNote(newId);
  }, [body, reload, loadNote, toast]);

  const follow = useCallback(async (targetId: string | null, targetTitle: string) => {
    if (dirty) await save();
    if (targetId) { open({ kind: 'note', id: targetId }); return; }
    const make = await window.spalestudio.showConfirmDialog(
      'No memory yet',
      `Nothing is called "${targetTitle}". Create it in this hub?`,
      'Create',
    );
    if (make && note) await createIn(note.hub, targetTitle);
  }, [dirty, save, open, note, createIn]);

  const insertLink = useCallback(() => {
    if (!note) return;
    void navigator.clipboard.writeText(`[[${note.title}]]`);
    toast().addToast('info', `Copied [[${note.title}]] — paste it into another memory.`);
  }, [note, toast]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!ownsKeyboardEvent(e)) return;
      const t = e.target as HTMLElement;
      if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable) {
        if (e.key === 'Escape' && editing) { e.preventDefault(); if (dirty) void save(); setEditing(false); }
        return;
      }
      if ((e.ctrlKey || e.metaKey) && (e.key === 'n' || e.key === 'N')) { e.preventDefault(); void newMemory(); }
      if ((e.ctrlKey || e.metaKey) && (e.key === 'e' || e.key === 'E') && note) { e.preventDefault(); setEditing(true); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [editing, dirty, save, newMemory, note, ownsKeyboardEvent]);

  useEffect(() => {
    if (tabs.length < 2) return undefined;
    const onKey = (e: KeyboardEvent) => {
      if (!ownsKeyboardEvent(e) || e.key !== 'Tab' || !(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      const here = active ? tabs.findIndex((t) => tabKey(t) === tabKey(active)) : -1;
      const step = e.shiftKey ? -1 : 1;
      const next = tabs[(((here < 0 ? 0 : here) + step) + tabs.length) % tabs.length];
      if (!next) return;
      if (dirty) void save();
      setActive(next);
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [tabs, active, dirty, save, ownsKeyboardEvent]);

  useLayoutEffect(() => {
    const el = activeTabRef.current;
    const strip = tabsRef.current;
    if (!el || !strip || strip.scrollWidth <= strip.clientWidth) return;
    const left = el.offsetLeft;
    const right = left + el.offsetWidth;
    if (left < strip.scrollLeft) strip.scrollLeft = Math.max(0, left - 12);
    else if (right > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = right - strip.clientWidth + 12;
  }, [active, tabs.length]);

  const renamedTo = useRef<{ hub: string; title: string } | null>(null);
  useEffect(() => {
    if (hubs.length === 0) return undefined;
    const offs = hubs.map((h) => subscribeMemoryChanges(h.path, (c: MemoryChange) => {
      if (c.kind === 'renamed') renamedTo.current = { hub: c.hub, title: c.title };
      void reload();
    }));
    return () => { for (const off of offs) off(); };
  }, [hubs, reload]);

  const polling = !!distill?.running || !!asked;
  useEffect(() => {
    if (!polling) return undefined;
    let left = DISTILL_POLLS;
    const t = window.setInterval(() => {
      left -= 1;
      if (left <= 0) { window.clearInterval(t); setAsked(null); return; }
      void readDistill();
    }, DISTILL_POLL_MS);
    return () => window.clearInterval(t);
  }, [polling, readDistill]);

  useEffect(() => {
    if (!asked) return;
    const row = distill?.hubs.find((h) => h.hub.toLowerCase() === asked.hub.toLowerCase());
    const seen = !!distill?.running || (typeof row?.lastRun === 'number' && row.lastRun >= asked.at);
    if (seen || Date.now() - asked.at > DISTILL_ASKED_MS) setAsked(null);
  }, [distill, asked]);

  useEffect(() => {
    const r = renamedTo.current;
    if (!r) return;
    renamedTo.current = null;
    const ids = new Set(list.map((n) => n.id));
    const target = list.find((n) => n.hub === r.hub && n.title === r.title);
    if (!target) return;
    const stale = (t: Tab) => t.kind === 'note' && !ids.has(t.id)
      && t.id.toLowerCase().startsWith(r.hub.toLowerCase());
    setTabs((prev) => (prev.some(stale) ? prev.map((t) => (stale(t) ? { kind: 'note', id: target.id } : t)) : prev));
    setActive((cur) => (cur && stale(cur) ? { kind: 'note', id: target.id } : cur));
  }, [list]);

  useEffect(() => {
    if (!tabList) return undefined;
    const shut = (e: MouseEvent) => {
      if ((e.target as HTMLElement).closest('.sm-tabs-end')) return;
      setTabList(false);
    };
    document.addEventListener('mousedown', shut);
    return () => document.removeEventListener('mousedown', shut);
  }, [tabList]);

  const resolve = useCallback((t: string, from?: string) => {
    if (!from) {
      const want = t.trim().toLowerCase();
      const said = note?.links.find((l) => l.title.trim().toLowerCase() === want);
      if (said) return said.id;
    }
    return resolveLinkTitle(list, from ?? note?.hub, t);
  }, [list, note]);

  const drawn = useMemo(
    () => (note ? renderNoteBody(note.body, { resolve, onOpen: (t) => { void follow(t.id, t.title); } }) : null),
    [note, resolve, follow],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return list;
    return list.filter((n) => n.title.toLowerCase().includes(q) || n.preview.toLowerCase().includes(q));
  }, [list, query]);

  const links = useMemo(() => {
    const ids = new Set(list.map((n) => n.id));
    const resolved = graph.edges.filter((e) => e.from !== e.to && ids.has(e.from) && ids.has(e.to)).length;
    const written = list.reduce((a, n) => a + n.linksOut, 0);
    return { resolved, pending: Math.max(0, written - resolved) };
  }, [list, graph.edges]);

  const todayLines = useMemo(() => {
    const day = todayStamp();
    return journal
      .filter((l) => l.includes(day))
      .map(parseRunLine)
      .filter((l) => l.at.startsWith(day));
  }, [journal]);

  const hubOrder = useMemo(() => hubs.map((h) => h.path), [hubs]);
  const nameOfHub = useCallback(
    (path: string) => hubs.find((h) => h.path === path)?.name ?? path.split(/[\\/]/).filter(Boolean).pop() ?? path,
    [hubs],
  );

  const tabLabel = useCallback((t: Tab): string => (
    t.kind === 'graph' ? 'Graph View'
      : t.kind === 'hub' ? nameOfHub(t.path)
        : (list.find((n) => n.id === t.id)?.title ?? (activeId === t.id ? note?.title : undefined) ?? '…')
  ), [nameOfHub, list, note, activeId]);

  const openByTitle = useCallback((title: string, from: string) => {
    void follow(resolve(title, from), title);
  }, [follow, resolve]);

  const localGraphData = useMemo<MemoryGraph>(() => {
    if (!activeId) return { nodes: [], edges: [] };
    const keep = hops(graph.edges, activeId, 1);
    return {
      nodes: graph.nodes.filter((n) => keep.has(n.id)),
      edges: graph.edges.filter((e) => keep.has(e.from) && keep.has(e.to)),
    };
  }, [graph, activeId]);

  const leaf = (n: MemoryNoteSummary, inSection?: boolean) => (
    <div
      key={n.id}
      className={`sm-leaf${n.id === activeId ? ' sm-on' : ''}${n.orphan ? ' sm-orphan' : ''}${inSection ? ' sm-in-section' : ''}${dragFile?.file === n.file && dragFile.hub === n.hub ? ' sm-dragging' : ''}`}
      role="button" tabIndex={0}
      draggable
      title={`${n.file} · ${n.linksIn} in · ${n.linksOut} out`}
      onDragStart={() => setDragFile({ hub: n.hub, file: n.file })}
      onDragEnd={() => { setDragFile(null); setDropTarget(null); }}
      onClick={() => { if (dirty) void save(); open({ kind: 'note', id: n.id }); }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') open({ kind: 'note', id: n.id });
        else if (e.key === 'Delete') { e.preventDefault(); void removeNote(n); }
        else if (e.key === 'F2') { e.preventDefault(); void renameNote(n); }
      }}
    >
      <FileText size={12} />
      <span className="sm-leaf-name">{n.title}</span>
      <span className="sm-hub-tools">
        <span className="sm-hub-tool" role="button" title="Rename memory (F2)" onClick={(e) => { e.stopPropagation(); void renameNote(n); }}><Pencil size={12} /></span>
        <span className="sm-hub-tool sm-danger" role="button" title="Delete memory (Del)" onClick={(e) => { e.stopPropagation(); void removeNote(n); }}><X size={12} /></span>
      </span>
    </div>
  );

  const colStyle = { '--sm-tree-w': `${cols.tree}px`, '--sm-insp-w': `${cols.insp}px` } as React.CSSProperties;

  return (
    <div ref={panelRef} data-memory-instance={instanceId ?? 'dock_spale_memory'} tabIndex={-1} className={`sm-root${resizing ? ' sm-resizing' : ''}`}
      onPointerDownCapture={(event) => {
        const target = event.target as HTMLElement;
        const control = target.closest('input, textarea, select, button, a, [contenteditable="true"], [tabindex]');
        if (!control || control === panelRef.current) {
          panelRef.current?.focus({ preventScroll: true });
        }
      }}>
      <div className="sm-top">
        <div className="sm-top-brand">
          <Share2 size={16} />
          <div>
            <div className="sm-top-title">SpaleMemory</div>
            <div className="sm-top-sub">
              {hubs.length} hub{hubs.length === 1 ? '' : 's'} · {list.length} memor{list.length === 1 ? 'y' : 'ies'} · {links.resolved} link{links.resolved === 1 ? '' : 's'}
              {!metadataPartial && links.pending > 0 && ` · ${links.pending} not written yet`}
              {activeHub && todayLines.length > 0 && ` · ${todayLines.length} today`}
            </div>
          </div>
        </div>
        <div className="sm-search">
          <Search size={13} />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search memories" aria-label="Search memories" />
        </div>
        {metadataPartial && <span className="sm-top-sub" role="status" title="Some note previews or link metadata are incomplete. Full original notes remain on disk and open normally.">Partial metadata</span>}
        <div className="sm-top-actions">
          <button className="btn btn-sm" type="button" onClick={() => open(GRAPH)}><Share2 size={13} /> Graph</button>
          <button className="btn btn-primary btn-sm" type="button" onClick={() => void newMemory()} title="Ctrl+N">New memory</button>
          <button className="btn btn-sm" type="button" onClick={() => void addHub()}><FolderPlus size={13} /> Hub</button>
        </div>
      </div>

      <div className="sm-body" ref={bodyRef} style={colStyle}>
        <div className="sm-tree" ref={treeRef}>
          <div className="sm-tree-scroll">
            {found && found.length > 0 && (
              <div className="sm-found">
                <div className="sm-found-head">
                  <span>Memories in folders you have not opened <span className="sm-hub-n">{found.length}</span></span>
                  <span className="sm-hub-tool" role="button" title="Close" onClick={() => setFound([])}><X size={12} /></span>
                </div>
                {found.map((f) => (
                  <div key={f.path}>
                    <div className="sm-found-row" title={f.path}>
                      <FolderTree size={12} style={{ color: 'var(--text-quaternary)', flexShrink: 0 }} />
                      <span>{f.name} <span className="sm-hub-n">{f.count}</span></span>
                      <button type="button" className="sm-found-add" onClick={() => void addFoundHub(f)}>Add</button>
                    </div>
                    <div className="sm-found-path" title={f.path}>{shortPath(f.path)}</div>
                  </div>
                ))}
              </div>
            )}

            {loading ? (
              <div className="sm-tree-empty">Finding your hubs…</div>
            ) : hubs.length === 0 ? (
              <div className="sm-tree-empty">
                No hubs yet. Add a folder and it becomes one.
                {found && found.length === 0 && (
                  <div style={{ marginTop: 8 }}><button type="button" className="sm-found-add" onClick={() => void discover()}>Locate…</button></div>
                )}
              </div>
            ) : hubs.map((h) => {
              const shut = collapsed[h.path];
              const mine = filtered.filter((n) => n.hub === h.path);
              const filed = new Set(h.sections.flatMap((s) => s.memoryFiles));
              const rootItems = mine.filter((n) => !filed.has(n.file));
              const rootKey = `${h.path}::root`;
              return (
                <div
                  key={h.path}
                  className={fileOver === h.path ? 'sm-hub-block sm-over' : 'sm-hub-block'}
                  onDragOver={(e) => {
                    if (dragFile || !dragHasOutsideFiles(e.dataTransfer)) return;
                    e.preventDefault();
                    setFileOver(h.path);
                  }}
                  onDragLeave={(e) => {
                    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
                    setFileOver((f) => (f === h.path ? null : f));
                  }}
                  onDrop={(e) => {
                    if (dragFile) return;
                    e.preventDefault();
                    void dropFiles(h.path, e.dataTransfer);
                  }}
                >
                  <div
                    className={`sm-hub${h.present ? '' : ' sm-missing'}`}
                    role="button" tabIndex={0}
                    title={h.present ? h.path : `${h.path} — not found`}
                    onClick={() => {
                      setCollapsed((c) => ({ ...c, [h.path]: !c[h.path] }));
                      open({ kind: 'hub', path: h.path });
                    }}
                  >
                    {shut ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                    <span className="sm-hub-name">{h.name}</span>
                    <span className="sm-hub-n">{h.count}</span>
                    <span className="sm-hub-tools">
                      <span className="sm-hub-tool" role="button" title="New section" onClick={(e) => { e.stopPropagation(); void newSection(h); }}><FolderTree size={12} /></span>
                      <span className="sm-hub-tool" role="button" title="Rename hub (F2)" onClick={(e) => { e.stopPropagation(); void renameHub(h); }}><Pencil size={12} /></span>
                      <span className="sm-hub-tool sm-danger" role="button" title="Remove hub" onClick={(e) => { e.stopPropagation(); void removeHub(h); }}><X size={12} /></span>
                    </span>
                  </div>

                  {!shut && (
                    <>
                      {orderSections(h.sections).map((sec) => {
                        const key = `${h.path}::${sec.id}`;
                        const items = mine.filter((n) => sec.memoryFiles.includes(n.file));
                        const secShut = collapsed[key];
                        const area = areaOf(sec.name);
                        return (
                          <div key={sec.id}>
                            <div
                              className={`sm-section${area ? ' sm-area' : ''}${dropTarget === key ? ' sm-over' : ''}`}
                              role="button" tabIndex={0}
                              title={area ? AREA_BLURB[area] : undefined}
                              onClick={() => setCollapsed((c) => ({ ...c, [key]: !c[key] }))}
                              onDragOver={(e) => { if (dragFile?.hub === h.path) { e.preventDefault(); setDropTarget(key); } }}
                              onDragLeave={() => setDropTarget((t) => (t === key ? null : t))}
                              onDrop={(e) => { e.preventDefault(); void dropInto(h.path, sec.id); }}
                            >
                              {secShut ? <ChevronRight size={11} /> : <ChevronDown size={11} />}
                              <span className="sm-hub-name">{sec.name}</span>
                              <span className="sm-hub-n">{items.length}</span>
                              {!area && (
                                <span className="sm-hub-tools">
                                  <span className="sm-hub-tool" role="button" title="Rename section" onClick={(e) => { e.stopPropagation(); void renameSection(h.path, sec.id, sec.name); }}><Pencil size={11} /></span>
                                  <span className="sm-hub-tool sm-danger" role="button" title="Delete section, keep its memories" onClick={(e) => { e.stopPropagation(); void deleteSection(h.path, sec.id, sec.name); }}><Trash2 size={11} /></span>
                                </span>
                              )}
                            </div>
                            {!secShut && (items.length === 0
                              ? <div className="sm-section-drop">{area ? AREA_BLURB[area] : 'Drop memories here'}</div>
                              : items.map((n) => leaf(n, true)))}
                          </div>
                        );
                      })}

                      {rootItems.length > 0 && (
                        <div
                          className={`sm-section${dropTarget === rootKey ? ' sm-over' : ''}`}
                          role="button" tabIndex={0}
                          title="Memories that are not on a shelf yet"
                          onClick={() => setCollapsed((c) => ({ ...c, [rootKey]: !c[rootKey] }))}
                          onDragOver={(e) => { if (dragFile?.hub === h.path && h.sections.length) { e.preventDefault(); setDropTarget(rootKey); } }}
                          onDragLeave={() => setDropTarget((t) => (t === rootKey ? null : t))}
                          onDrop={(e) => { e.preventDefault(); void dropInto(h.path, ''); }}
                        >
                          {collapsed[rootKey] ? <ChevronRight size={11} /> : <ChevronDown size={11} />}
                          <span className="sm-hub-name">Unfiled</span>
                          <span className="sm-hub-n">{rootItems.length}</span>
                        </div>
                      )}
                      <div
                        className={`sm-root-drop${dropTarget === rootKey ? ' sm-over' : ''}`}
                        onDragOver={(e) => { if (dragFile?.hub === h.path && h.sections.length) { e.preventDefault(); setDropTarget(rootKey); } }}
                        onDragLeave={() => setDropTarget((t) => (t === rootKey ? null : t))}
                        onDrop={(e) => { e.preventDefault(); void dropInto(h.path, ''); }}
                      >
                        {!collapsed[rootKey] && rootItems.map((n) => leaf(n, true))}
                        {mine.length === 0 && (
                          <div className="sm-leaf sm-orphan" style={{ cursor: 'default' }}><span className="sm-leaf-name">{query ? (metadataPartial ? 'No matches in available previews' : 'No matches') : 'No notes yet'}</span></div>
                        )}
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>
          <div className="sm-tree-foot">
            <button className="btn btn-sm" type="button" style={{ flex: 1 }} onClick={() => void addHub()}><FolderPlus size={13} /> Add hub</button>
            <button className="btn btn-sm" type="button" title="Look for hubs on this computer" onClick={() => void discover()}><Search size={13} /></button>
            <button className="btn btn-sm" type="button" title="Reload from disk" onClick={() => void reload()}><RefreshCw size={13} /></button>
          </div>
        </div>

        <div
          className={`sm-split sm-split-tree${resizing === 'tree' ? ' sm-active' : ''}`}
          role="separator" aria-orientation="vertical" aria-label="Resize the hub tree"
          title="Drag to resize · double-click to reset"
          onPointerDown={(e) => onSplitDown('tree', e)} onPointerMove={onSplitMove}
          onPointerUp={onSplitUp} onPointerCancel={onSplitUp}
          onDoubleClick={() => resetSplit('tree')}
        />

        <div className="sm-main">
          {tabs.length > 0 && (
            <div className="sm-tabs-row">
              <div
                className="sm-tabs"
                ref={tabsRef}
                role="tablist"
                onWheel={(e) => {
                  const el = tabsRef.current;
                  if (!el || el.scrollWidth <= el.clientWidth) return;
                  const by = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
                  if (by === 0) return;
                  el.scrollLeft += by;
                }}
              >
                {tabs.map((t) => {
                  const on = !!active && tabKey(active) === tabKey(t);
                  const label = tabLabel(t);
                  return (
                    <div
                      key={tabKey(t)}
                      ref={on ? activeTabRef : undefined}
                      className={`sm-tab${on ? ' sm-on' : ''}`}
                      role="tab" aria-selected={on} title={label}
                      onClick={() => { if (dirty) void save(); setActive(t); }}
                      onAuxClick={(e) => { if (e.button === 1) { e.preventDefault(); close(t); } }}
                    >
                      {t.kind === 'graph' ? <Share2 size={12} /> : t.kind === 'hub' ? <FolderTree size={12} /> : <FileText size={12} />}
                      <span className="sm-tab-label">{label}</span>
                      <span className="sm-tab-x" role="button" aria-label={`Close ${label}`} onClick={(e) => { e.stopPropagation(); close(t); }}><X size={11} /></span>
                    </div>
                  );
                })}
              </div>
              <div className="sm-tabs-end">
                <button
                  type="button" className="sm-tabs-all"
                  aria-haspopup="menu" aria-expanded={tabList}
                  title={`${tabs.length} open — Ctrl+Tab to walk them`}
                  onClick={() => setTabList((v) => !v)}
                ><List size={13} /><span className="sm-tabs-n">{tabs.length}</span></button>
                {tabList && (
                  <div className="sm-tabs-menu" role="menu">
                    {tabs.map((t) => {
                      const on = !!active && tabKey(active) === tabKey(t);
                      const label = tabLabel(t);
                      return (
                        <div
                          key={tabKey(t)} role="menuitem" tabIndex={0}
                          className={`sm-tabs-menu-row${on ? ' sm-on' : ''}`}
                          onClick={() => { if (dirty) void save(); setActive(t); setTabList(false); }}
                        >
                          {t.kind === 'graph' ? <Share2 size={12} /> : t.kind === 'hub' ? <FolderTree size={12} /> : <FileText size={12} />}
                          <span className="sm-tabs-menu-name">{label}</span>
                          <span className="sm-hub-tool" role="button" aria-label={`Close ${label}`} onClick={(e) => { e.stopPropagation(); close(t); }}><X size={11} /></span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {!active ? (
            <div className="sm-blank">
              <div className="sm-blank-title">{hubs.length ? 'No memory selected' : 'Start a memory'}</div>
              <div className="sm-blank-sub">
                {hubs.length
                  ? 'Pick one on the left, or open the graph to see how they link.'
                  : 'A hub is any folder. Memories are Markdown files inside it, and [[double brackets]] link them — the agents read and write the same files you do.'}
              </div>
              {!hubs.length && (
                <button className="btn btn-sm" type="button" onClick={() => void addHub()}>Add a folder</button>
              )}
            </div>
          ) : active.kind === 'graph' ? (
            <MemoryGraphView
              graph={graph}
              hubOrder={hubOrder}
              hubName={nameOfHub}
              activeId={activeId}
              onOpen={(id) => open({ kind: 'note', id })}
              onSaveLayout={(hub, positions) => { void window.spalestudio.memoryLayoutSave(hub, positions); }}
            />
          ) : active.kind === 'hub' ? (
            <div className="sm-scroll">
              <article className="sm-hubdoc">
                <h1 className="sm-hubdoc-title">{nameOfHub(active.path)}</h1>
                <div className="sm-hubdoc-path">{active.path}</div>
                <div className="sm-hubdoc-count">
                  {(() => {
                    const n = list.filter((x) => x.hub === active.path).length;
                    return n === 0 ? 'No notes yet.' : `${n} memor${n === 1 ? 'y' : 'ies'} in this hub.`;
                  })()}
                </div>

                {(() => {
                  const mine = asked?.hub.toLowerCase() === active.path.toLowerCase();
                  const line = mine ? DISTILLING_LINE : distillLine(distill, active.path);
                  if (!line) return null;
                  const busy = !!distill?.running || mine;
                  return (
                    <div className="sm-hubdoc-distill">
                      <span>{line}</span>
                      {!!distill?.cli && !busy && (
                        <button type="button" className="sm-found-add" onClick={() => void distillNow(active.path)}>Distill now</button>
                      )}
                    </div>
                  );
                })()}

                <div className="sm-hubdoc-group">
                  <Clock size={14} /> Today
                  <span>{todayStamp()}</span>
                </div>
                {todayLines.length === 0 ? (
                  <div className="sm-hubdoc-empty">Nothing written here today. Sessions, prompts and tiles land here as they happen.</div>
                ) : (
                  <>
                    {todayLines.slice(0, 60).map((l, i) => (
                      <div className="sm-run" key={`${l.at}-${i}`}>
                        <span className="sm-run-at">{l.clock}</span>
                        <div className="sm-run-body">
                          {(() => {
                            const e = splitEventWord(l.what);
                            return (
                              <span className="sm-run-what">
                                {e.before}
                                {e.word && <b className="sm-run-word">{e.word}</b>}
                                {e.after}
                              </span>
                            );
                          })()}
                          {l.who && <span className="sm-run-who">{l.who}</span>}
                        </div>
                      </div>
                    ))}
                    {todayLines.length > 60 && (
                      <div className="sm-run-more">{todayLines.length - 60} more today, in the hub&apos;s own log.</div>
                    )}
                  </>
                )}

                <div className="sm-hubdoc-group">
                  <History size={14} /> Changes
                  <span>{changes.length === 0 ? 'none yet' : `${changes.length}`}</span>
                </div>
                {changes.length === 0 ? (
                  <div className="sm-hubdoc-empty">Nothing has been written or rewritten here yet.</div>
                ) : changes.map((c, i) => (
                  <div className="sm-change" key={`${c.when}-${i}`}>
                    <div className="sm-change-head">
                      <span
                        className="sm-change-title" role="button" tabIndex={0}
                        title={`Open ${c.title}`}
                        onClick={() => openByTitle(c.title, c.hub)}
                      >{c.title}</span>
                      <span className="sm-change-what">
                        <b className="sm-run-word">{CHANGE_WORD[c.kind] ?? c.kind}</b>
                        {readableAuthor(c.by) ? ` by ${readableAuthor(c.by)}` : ''}
                      </span>
                      <span className="sm-change-at">{c.at.slice(11, 16) || c.at}</span>
                    </div>
                    {c.summary && <div className="sm-change-sum">{c.summary}</div>}
                    {c.links.length > 0 && (
                      <div className="sm-change-links">
                        {c.links.map((raw) => {
                          const t = stripBrackets(raw);
                          const at = resolve(t, c.hub);
                          return (
                            <a
                              key={raw}
                              className={`sm-wl${at ? '' : ' sm-dangling'}`}
                              role="button" tabIndex={0}
                              title={at ? `Open ${t}` : `${t} — no memory yet`}
                              onClick={() => openByTitle(t, c.hub)}
                            >{t}</a>
                          );
                        })}
                      </div>
                    )}
                  </div>
                ))}
              </article>
            </div>
          ) : noteLoadError?.id === activeId ? (
            <div className="sm-empty" role="status">{noteLoadError.message}<button type="button" className="sm-insp-tool" onClick={() => void loadNote(activeId)}>Retry</button></div>
          ) : !note ? (
            <div className="sm-blank"><div className="sm-blank-sub">This memory is no longer on disk.</div></div>
          ) : (
            <div className="sm-reader">
              <div className="sm-crumb">
                <span className="sm-crumb-file">{note.file}</span>
                <span className={`sm-saving${dirty ? ' sm-dirty' : ''}`}>{dirty ? automationPending.current?'unsaved · save required':'saving' : 'saved'}</span>
                <div className="sm-crumb-actions">
                  <button className="sm-crumb-btn" type="button" onClick={insertLink} title="Copy a [[link]] to this memory"><Link2 size={12} /> Link <span className="sm-crumb-kbd">Ctrl+K</span></button>
                  <button className={`sm-crumb-btn${editing ? '' : ' sm-on'}`} type="button" onClick={() => { if (dirty) void save(); setEditing(false); }}><Eye size={12} /> Read</button>
                  <button className={`sm-crumb-btn${editing ? ' sm-on' : ''}`} type="button" onClick={() => setEditing(true)}><Pencil size={12} /> Edit <span className="sm-crumb-kbd">Ctrl+E</span></button>
                  {inspNarrow && (
                    <button className={`sm-crumb-btn${inspFloat ? ' sm-on' : ''}`} type="button" title={inspFloat ? 'Hide the inspector' : 'Show the inspector'} onClick={() => setInspFloat((v) => !v)}><Info size={12} /> Info</button>
                  )}
                </div>
              </div>

              {editing ? (
                <div className="sm-editor">
                  <input className="sm-title-input" value={title} onChange={(e) => { automationPending.current=false;editorDraft.current.title = e.target.value; editorDirty.current = true; setTitle(e.target.value); setDirty(true); }} onBlur={() => { if (dirty) void save(); }} aria-label="Title" />
                  <textarea
                    className="sm-text" value={body} spellCheck={false}
                    onChange={(e) => { automationPending.current=false;editorDraft.current.body = e.target.value; editorDirty.current = true; setBody(e.target.value); setDirty(true); }}
                    onBlur={() => { if (dirty) void save(); }}
                    placeholder="Write what is worth remembering. Link another memory with [[its title]], or [[its title|shown as]]."
                    aria-label="Body"
                  />
                </div>
              ) : (
                <div className="sm-scroll">
                  <article className="sm-doc">
                    <h1 className="sm-doc-title">{note.title}</h1>
                    {note.body.trim()
                      ? <div className="sm-md">{drawn}</div>
                      : <div className="sm-md sm-md-empty">Nothing written yet. Press Edit.</div>}
                  </article>
                </div>
              )}
            </div>
          )}
        </div>

        <div
          className={`sm-split sm-split-insp${resizing === 'insp' ? ' sm-active' : ''}`}
          role="separator" aria-orientation="vertical" aria-label="Resize the inspector"
          title="Drag to resize · double-click to reset"
          onPointerDown={(e) => onSplitDown('insp', e)} onPointerMove={onSplitMove}
          onPointerUp={onSplitUp} onPointerCancel={onSplitUp}
          onDoubleClick={() => resetSplit('insp')}
        />

        <aside className={`sm-inspector${inspNarrow && inspFloat ? ' sm-float' : ''}`} ref={inspRef}>
          <div className="sm-insp-eyebrow">
            Inspector
            {inspNarrow && inspFloat && (
              <span className="sm-hub-tool" role="button" tabIndex={0} title="Hide the inspector" onClick={() => setInspFloat(false)}><X size={12} /></span>
            )}
          </div>
          {!note ? (
            <div className="sm-insp-blank">Open a memory and its links appear here — what it points at, and what points back.</div>
          ) : (
            <>
              <div className="sm-insp-title">{note.title}</div>
              <div className="sm-insp-file">{note.file}</div>
              {note.metadataPartial && <div className="sm-insp-empty" role="status">Link metadata is incomplete. The full note is shown.
                <button type="button" className="sm-insp-tool" onClick={() => {
                  const id = note.id;
                  void window.spalestudio.memoryNoteGet(id).then(fresh => {
                    if (fresh) setNote(current => current?.id === id ? { ...current, backlinks: fresh.backlinks, metadataPartial: fresh.metadataPartial } : current);
                  }).catch(error => toast().addToast('error', error instanceof Error ? error.message : String(error)));
                  void reload();
                }}>Refresh metadata</button>
              </div>}
              <div className="sm-insp-stats">
                <span><b>{note.words}</b> words</span>
                <span><b>{note.links.length}↗ {note.backlinks.length}↘</b> links</span>
              </div>
              <div className="sm-insp-tools">
                <button className="sm-insp-tool" type="button" title="Copy a link to this memory" onClick={insertLink}><Link2 size={14} /></button>
                <button className="sm-insp-tool" type="button" title="Open this memory" onClick={() => { setEditing(false); }}><Eye size={14} /></button>
                <button className="sm-insp-tool" type="button" title="Edit" onClick={() => setEditing(true)}><Pencil size={14} /></button>
                <button className="sm-insp-tool sm-danger" type="button" title="Delete memory" onClick={() => void remove()}><Trash2 size={14} /></button>
              </div>

              <div className="sm-insp-group">Outgoing <span className="sm-hub-n">{note.links.length}</span></div>
              {note.links.length === 0 ? <div className="sm-insp-empty">Points to nothing yet.</div> : note.links.map((l) => (
                <div key={l.title} className={`sm-insp-link${l.id ? '' : ' sm-dangling'}`} role="button" tabIndex={0} title={l.id ? `Open ${l.title}` : `${l.title} — no memory yet`} onClick={() => void follow(l.id, l.title)}>
                  <FileText size={12} /><span>{l.title}</span>
                </div>
              ))}

              <div className="sm-insp-group">Backlinks <span className="sm-hub-n">{note.backlinks.length}</span></div>
              {note.backlinks.length === 0 ? <div className="sm-insp-empty">{note.metadataPartial ? 'No backlinks found in the available metadata.' : 'Nothing points here.'}</div> : note.backlinks.map((b) => (
                <div key={b.id} className="sm-insp-link" role="button" tabIndex={0} title={`Open ${b.title}`} onClick={() => void follow(b.id, b.title)}>
                  <FileText size={12} /><span>{b.title}</span>
                </div>
              ))}

              <div className="sm-insp-group sm-toggle" role="button" tabIndex={0} onClick={() => setLocalGraph((v) => !v)}>
                {localGraph ? <ChevronDown size={13} /> : <ChevronRight size={13} />} Local graph
                {localGraph && <span className="sm-open-full" role="button" onClick={(e) => { e.stopPropagation(); open(GRAPH); }}>Open full</span>}
              </div>
              {localGraph && (
                <GraphView graph={localGraphData} activeId={activeId} mini onOpen={(id) => open({ kind: 'note', id })} />
              )}
            </>
          )}
        </aside>
      </div>
    </div>
  );
};
