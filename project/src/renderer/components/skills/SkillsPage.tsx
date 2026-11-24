import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SkillCopyReview } from './SkillCopyReview';
import { SkillUninstallDialog } from './SkillUninstallDialog';
import { importLocalSkill } from './import-local-skill';
import { copyLabel, copyStatus, replaceBody, skillRevisions, type SkillRevision } from './skill-status';
import { renderMarkdown } from '../../lib/sanitize-html';
import { registerSkillSourceEditor } from '../../lib/automation-skill-source';
import { useSnippetsStore } from '../../stores/snippets-store';
import { useToastStore } from '../../stores/toast-store';
import { BUILTIN_SKILLS, type Skill } from '../right-panel/skills-data';
import { useFileExplorerStore } from '../../stores/file-explorer-store';
import {
  forgetSkills, installSkillDropHooks, pasteSkillIntoActiveTerminal, registerSkills,
} from './skill-drag';
import {
  BackMark, BuiltInMark, ChevronMark, CheckMark, CopyMark, EditMark,
  GripMark, InstallMark, LockMark, OnDiskMark, SkillsMark, TerminalMark,
  TrashMark, YourSkillsMark, BUILTIN_MARKS, categoryMark, type MarkProps,
} from './skills-marks';
import {
  FORM_CATEGORIES, MAX_PHASE_SEGMENTS, NEW_SKILL_TEMPLATE, SKILL_DRAG_MIME,
  SPALE_CATEGORY,
  categoryLabel, categoryTone, countPhases, deleteUserSkill,
  listUserSkills, normalizeCategory, phaseLabel,
  slugify, userSkillAsDragSkill, userSkillDragId, userSkillExists,
  writeUserSkill,
  countInstalled, formatModifiedDate, groupInstalledSkills, homeFromInstalled,
  installedSubtitle, readInstalledSkills, shortenRoot, type InstalledScan,
  buildShelfIndex, filterInstalledGroups, type InstalledShelf,
  type SkillCategoryKey, type UserSkill,
  type InstalledSkillGroup, type InstalledSkillRow,
} from './skills-library';

const STYLE_ID = 'spale-skills-styles';

const stylesheet = `
  .sk-root { display: flex; flex-direction: column; height: 100%; min-height: 0; background: var(--bg-primary); overflow: hidden; }
  .sk-scroll { flex: 1; min-height: 0; overflow-y: auto; overflow-x: hidden; }
  .sk-scroll::-webkit-scrollbar { width: 9px; }
  .sk-scroll::-webkit-scrollbar-track { background: transparent; }
  .sk-scroll::-webkit-scrollbar-thumb { background: var(--scrollbar-thumb); border-radius: 5px; }
  .sk-scroll::-webkit-scrollbar-thumb:hover { background: var(--scrollbar-thumb-hover); }
  .sk-page { max-width: 1200px; margin: 0 auto; padding: 30px 34px 76px; }
  @media (max-width: 720px) { .sk-page { padding: 22px 18px 56px; } }

  .sk-head { display: flex; align-items: flex-start; gap: 15px; padding-bottom: 22px; margin-bottom: 4px; border-bottom: 1px solid var(--border-secondary); }
  .sk-head-mark { width: 40px; height: 40px; flex-shrink: 0; display: grid; place-items: center; border-radius: var(--radius-lg); color: var(--text-accent); background: color-mix(in srgb, var(--accent) 12%, transparent); border: 1px solid color-mix(in srgb, var(--accent) 26%, transparent); }
  .sk-head-text { flex: 1; min-width: 0; }
  .sk-title-row { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
  .sk-title { margin: 0; font-family: var(--font-display); font-size: 22px; font-weight: 650; letter-spacing: var(--track-tight); color: var(--text-primary); line-height: 1.15; }
  .sk-sub { margin: 7px 0 0; max-width: 68ch; font-size: 13px; line-height: 1.55; color: var(--text-tertiary); }
  .sk-head-actions { display: flex; align-items: center; gap: 8px; padding-top: 3px; flex-shrink: 0; }

  .sk-count { display: inline-flex; align-items: center; height: 20px; padding: 0 9px; border-radius: var(--radius-full); border: 1px solid var(--border-secondary); background: var(--bg-tertiary); color: var(--text-tertiary); font-family: var(--font-mono); font-size: 10.5px; font-weight: 600; letter-spacing: 0.04em; font-variant-numeric: tabular-nums; }

  .sk-section { --sk-sec-tone: var(--text-tertiary); margin-top: 36px; }
  .sk-sec-head { display: flex; align-items: center; gap: 10px; }
  .sk-sec-mark { display: inline-flex; color: var(--sk-sec-tone); flex-shrink: 0; }
  .sk-sec-name { font-family: var(--font-display); font-size: 15px; font-weight: 650; letter-spacing: var(--track-snug); color: var(--text-primary); white-space: nowrap; }
  .sk-sec-n { font-family: var(--font-mono); font-size: 11px; font-weight: 600; color: var(--text-tertiary); font-variant-numeric: tabular-nums; }
  .sk-sec-rule { flex: 1; height: 1px; min-width: 12px; background: linear-gradient(to right, var(--border-primary), transparent); }
  .sk-sec-sub { margin: 6px 0 16px; font-size: 12px; color: var(--text-tertiary); line-height: 1.5; }

  .sk-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 14px; align-items: start; }

  .sk-card {
    --sk-tone: var(--text-tertiary);
    position: relative;
    display: block;
    padding: 16px 16px 0;
    text-align: left;
    background: var(--bg-secondary);
    border: 1px solid var(--border-secondary);
    border-radius: var(--radius-lg);
    cursor: pointer;
    overflow: hidden;
    transition:
      transform var(--dur-quick) var(--ease-out),
      border-color var(--dur-quick) var(--ease-out),
      background-color var(--dur-quick) var(--ease-out),
      box-shadow var(--dur-quick) var(--ease-out);
  }
  .sk-card::before {
    content: '';
    position: absolute; inset: 0; border-radius: inherit; pointer-events: none;
    background: radial-gradient(115% 78% at 6% 0%, color-mix(in srgb, var(--sk-tone) 11%, transparent), transparent 64%);
    opacity: 0;
    transition: opacity var(--dur-quick) var(--ease-out);
  }
  .sk-card:hover, .sk-card:focus-visible { transform: translate3d(0, -2px, 0); background: var(--bg-surface); border-color: color-mix(in srgb, var(--sk-tone) 40%, var(--border-primary)); box-shadow: var(--shadow-md); }
  .sk-card:hover::before, .sk-card:focus-visible::before { opacity: 1; }
  .sk-card:focus-visible { outline: 2px solid color-mix(in srgb, var(--sk-tone) 70%, transparent); outline-offset: 2px; }
  .sk-card:active { transform: translate3d(0, 0, 0) scale(0.995); transition-duration: var(--dur-instant); }
  .sk-card.sk-dragging { opacity: 0.45; }

  .sk-card-top { display: flex; align-items: flex-start; gap: 12px; padding-right: 20px; }
  .sk-tile {
    width: 38px; height: 38px; flex-shrink: 0; display: grid; place-items: center;
    border-radius: var(--radius-md);
    color: var(--sk-tone);
    background: color-mix(in srgb, var(--sk-tone) 13%, transparent);
    border: 1px solid color-mix(in srgb, var(--sk-tone) 25%, transparent);
    transition: background-color var(--dur-quick) var(--ease-out), border-color var(--dur-quick) var(--ease-out);
  }
  .sk-card:hover .sk-tile, .sk-card:focus-visible .sk-tile { background: color-mix(in srgb, var(--sk-tone) 20%, transparent); border-color: color-mix(in srgb, var(--sk-tone) 44%, transparent); }

  .sk-pills { display: flex; flex-wrap: wrap; gap: 6px; padding-top: 4px; min-width: 0; }
  .sk-pill { --sk-pill-tone: var(--sk-tone); --sk-pill-ink: light-dark(color-mix(in srgb, var(--sk-pill-tone) 74%, var(--text-primary)), var(--sk-pill-tone)); display: inline-flex; align-items: center; gap: 6px; height: 20px; padding: 0 8px; border-radius: var(--radius-sm); font-size: 11px; font-weight: 600; line-height: 1; white-space: nowrap; color: var(--sk-pill-ink); background: color-mix(in srgb, var(--sk-pill-tone) 10%, transparent); border: 1px solid color-mix(in srgb, var(--sk-pill-tone) 24%, transparent); }
  .sk-pill::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: var(--sk-pill-tone); flex-shrink: 0; }
  .sk-pill > svg { margin-left: -1px; }
  .sk-pill-builtin { --sk-pill-tone: var(--accent); }
  .sk-pill-builtin::before { display: none; }
  .sk-pill-tone { --sk-pill-tone: var(--sk-tone); }

  .sk-grip { position: absolute; top: 14px; right: 12px; display: inline-flex; color: var(--text-quaternary); opacity: 0; transition: opacity var(--dur-fast) var(--ease-out); pointer-events: none; }
  .sk-card:hover .sk-grip, .sk-card:focus-visible .sk-grip { opacity: 0.7; }

  .sk-name { margin: 13px 0 0; font-family: var(--font-display); font-size: 15px; font-weight: 600; letter-spacing: var(--track-snug); color: var(--text-primary); line-height: 1.28; }
  .sk-desc { margin: 6px 0 0; font-size: 12.5px; line-height: 1.5; color: var(--text-tertiary); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; min-height: 37px; }

  .sk-phases { display: flex; align-items: center; gap: 10px; margin-top: 15px; }
  .sk-phase-bar { display: flex; gap: 3px; flex: 1; min-width: 0; }
  .sk-seg { position: relative; flex: 1; height: 3px; border-radius: 2px; background: var(--border-primary); overflow: hidden; }
  .sk-seg::after {
    content: ''; position: absolute; inset: 0; border-radius: inherit;
    background: var(--sk-tone);
    transform: scaleX(0); transform-origin: left center;
    transition: transform var(--dur-quick) var(--ease-out);
  }
  .sk-card:hover .sk-seg::after, .sk-card:focus-visible .sk-seg::after { transform: scaleX(1); transition-delay: calc(var(--i, 0) * 20ms); }
  .sk-phase-n { flex-shrink: 0; font-family: var(--font-mono); font-size: 10px; color: var(--text-quaternary); font-variant-numeric: tabular-nums; white-space: nowrap; }

  .sk-foot { display: flex; align-items: center; gap: 10px; margin: 14px -16px 0; padding: 9px 16px 11px; border-top: 1px solid var(--border-subtle); font-size: 11px; color: var(--text-quaternary); min-height: 34px; }
  .sk-foot-kind { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .sk-explore { margin-left: auto; display: inline-flex; align-items: center; gap: 4px; color: var(--sk-tone); opacity: 0; transform: translate3d(-4px, 0, 0); transition: opacity var(--dur-fast) var(--ease-out), transform var(--dur-fast) var(--ease-out); }
  .sk-card:hover .sk-explore, .sk-card:focus-visible .sk-explore { opacity: 1; transform: none; }

  .sk-empty { grid-column: 1 / -1; display: flex; flex-direction: column; align-items: center; gap: 11px; padding: 40px 26px; text-align: center; border: 1px dashed var(--border-primary); border-radius: var(--radius-lg); background: var(--bg-secondary); }
  .sk-empty-mark { width: 44px; height: 44px; display: grid; place-items: center; border-radius: var(--radius-lg); color: var(--text-quaternary); background: var(--bg-tertiary); border: 1px solid var(--border-secondary); }
  .sk-empty-title { font-size: 13.5px; font-weight: 600; color: var(--text-secondary); }
  .sk-empty-body { max-width: 46ch; font-size: 12.5px; line-height: 1.55; color: var(--text-quaternary); }

  .sk-inst { display: flex; flex-direction: column; gap: 24px; }
  .sk-inst-head { display: flex; align-items: baseline; gap: 10px; min-width: 0; }
  .sk-inst-prog { font-size: 12.5px; font-weight: 600; color: var(--text-secondary); white-space: nowrap; flex-shrink: 0; }
  .sk-inst-root { font-family: var(--font-mono); font-size: 10.5px; color: var(--text-quaternary); min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .sk-inst-n { margin-left: auto; flex-shrink: 0; font-family: var(--font-mono); font-size: 10px; color: var(--text-quaternary); font-variant-numeric: tabular-nums; }
  .sk-inst-list { margin-top: 9px; border-top: 1px solid var(--border-subtle); }
  .sk-copy-status { font-size: 11px; line-height: 1.45; color: var(--text-tertiary); overflow-wrap: anywhere; }
  .sk-inst-row { display: flex; flex-wrap: wrap; align-items: baseline; gap: 12px; padding: 7px 2px; border-bottom: 1px solid var(--border-subtle); }
  .sk-inst-name { flex-shrink: 0; max-width: 34ch; font-size: 12.5px; color: var(--text-secondary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .sk-inst-title { flex: 1; min-width: 0; font-size: 12px; color: var(--text-tertiary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .sk-inst-placed { flex-shrink: 0; font-size: 11px; color: var(--text-tertiary); }
  .sk-inst-when { flex-shrink: 0; font-family: var(--font-mono); font-size: 10.5px; color: var(--text-tertiary); font-variant-numeric: tabular-nums; }
  .sk-inst-add { flex-shrink: 0; margin-left: auto; border: 0; border-radius: var(--radius-sm); padding: 3px 6px; background: transparent; color: var(--text-secondary); font: inherit; font-size: 11.5px; cursor: pointer; }
  .sk-inst-add:hover { background: var(--bg-tertiary); color: var(--text-primary); }
  .sk-inst-add:disabled { opacity: .5; cursor: default; }
  .sk-inst-add:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .sk-inst-import-error { flex-basis: 100%; font-size: 11.5px; color: var(--danger); }
  .sk-inst-foot { margin: 16px 0 0; max-width: 76ch; font-size: 11.5px; line-height: 1.55; color: var(--text-quaternary); }
  .sk-inst-note { margin: 0; font-size: 12px; line-height: 1.55; color: var(--text-tertiary); }

  .sk-banner { display: flex; align-items: center; gap: 13px; margin-top: 22px; padding: 12px 14px; border-radius: var(--radius-lg); border: 1px solid color-mix(in srgb, var(--accent) 26%, transparent); background: color-mix(in srgb, var(--accent) 8%, transparent); }
  .sk-banner-mark { display: inline-flex; color: var(--text-accent); flex-shrink: 0; }
  .sk-banner-text { flex: 1; min-width: 0; font-size: 12.5px; line-height: 1.5; color: var(--text-secondary); }
  .sk-banner-actions { display: flex; gap: 8px; flex-shrink: 0; }

  .sk-loading { padding: 40px 0; text-align: center; font-size: 12.5px; color: var(--text-quaternary); }

  .sk-iconbtn { display: inline-flex; align-items: center; justify-content: center; width: 30px; height: 30px; flex-shrink: 0; border-radius: var(--radius-md); border: 1px solid var(--border-secondary); background: var(--bg-secondary); color: var(--text-tertiary); cursor: pointer; transition: color var(--dur-fast) var(--ease-out), background-color var(--dur-fast) var(--ease-out), border-color var(--dur-fast) var(--ease-out); }
  .sk-iconbtn:hover { color: var(--text-primary); background: var(--bg-hover); border-color: var(--border-primary); }
  .sk-iconbtn:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .sk-danger:hover { color: var(--danger); border-color: color-mix(in srgb, var(--danger) 45%, transparent); }

  .sk-detail-head { --sk-tone: var(--text-tertiary); display: flex; align-items: flex-start; gap: 14px; padding-bottom: 20px; border-bottom: 1px solid var(--border-secondary); }
  .sk-detail-text { flex: 1; min-width: 0; }
  .sk-detail-title { margin: 0; font-family: var(--font-display); font-size: 20px; font-weight: 650; letter-spacing: var(--track-tight); color: var(--text-primary); line-height: 1.2; }
  .sk-detail-desc { margin: 8px 0 0; max-width: 70ch; font-size: 13px; line-height: 1.6; color: var(--text-tertiary); }
  .sk-detail-meta { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 8px; }
  .sk-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin: 18px 0 0; }
  .sk-hint { margin-left: auto; font-size: 11px; color: var(--text-quaternary); }
  .sk-doc { max-width: 76ch; margin: 26px 0 0; }

  .sk-md { font-size: 13.5px; line-height: 1.7; color: var(--text-secondary); }
  .sk-md > :first-child { margin-top: 0; }
  .sk-md p { margin: 0 0 13px; }
  .sk-md h1, .sk-md h2, .sk-md h3, .sk-md h4 { color: var(--text-primary); font-family: var(--font-display); margin: 24px 0 9px; line-height: 1.25; letter-spacing: var(--track-snug); }
  .sk-md h1 { font-size: 18px; }
  .sk-md h2 { font-size: 15.5px; }
  .sk-md h3, .sk-md h4 { font-size: 14px; }
  .sk-md ul, .sk-md ol { padding-left: 22px; margin: 0 0 13px; }
  .sk-md li { margin: 4px 0; }
  .sk-md code { font-family: var(--font-mono); font-size: 12px; padding: 1px 5px; border-radius: 4px; background: var(--bg-tertiary); color: var(--text-primary); }
  .sk-md pre { padding: 12px 14px; border-radius: var(--radius-md); background: var(--bg-secondary); border: 1px solid var(--border-secondary); overflow-x: auto; }
  .sk-md pre code { padding: 0; background: none; }
  .sk-md blockquote { margin: 0 0 13px; padding: 3px 14px; border-left: 3px solid var(--accent); color: var(--text-tertiary); }
  .sk-md a { color: var(--text-accent); }
  .sk-md hr { border: none; border-top: 1px solid var(--border-secondary); margin: 20px 0; }
  .sk-md table { border-collapse: collapse; width: 100%; margin: 0 0 13px; font-size: 12.5px; }
  .sk-md th, .sk-md td { border: 1px solid var(--border-secondary); padding: 6px 9px; text-align: left; }
  .sk-md th { background: var(--bg-tertiary); color: var(--text-primary); font-weight: 600; }

  .sk-form { max-width: 780px; }
  .sk-field { margin-top: 22px; }
  .sk-label { display: block; margin-bottom: 8px; font-family: var(--font-mono); font-size: 10px; font-weight: 600; letter-spacing: 0.1em; text-transform: uppercase; color: var(--text-quaternary); }
  .sk-input, .sk-textarea { width: 100%; padding: 9px 12px; border-radius: var(--radius-md); border: 1px solid var(--input-border); background: var(--input-bg); color: var(--input-text); font: inherit; font-size: 13px; outline: none; transition: border-color var(--dur-fast) var(--ease-out), box-shadow var(--dur-fast) var(--ease-out); }
  .sk-input::placeholder, .sk-textarea::placeholder { color: var(--input-placeholder); }
  .sk-input:focus, .sk-textarea:focus { border-color: var(--accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 15%, transparent); }
  .sk-textarea { min-height: 320px; font-family: var(--font-mono); font-size: 12.5px; line-height: 1.65; resize: vertical; }
  .sk-hintline { margin-top: 8px; font-size: 11.5px; line-height: 1.5; color: var(--text-quaternary); }
  .sk-error { margin-top: 8px; font-size: 12px; color: var(--danger); }

  .sk-chips { display: flex; flex-wrap: wrap; gap: 7px; }
  .sk-chip { --sk-tone: var(--text-tertiary); display: inline-flex; align-items: center; gap: 7px; height: 28px; padding: 0 12px; border-radius: var(--radius-full); border: 1px solid var(--border-secondary); background: var(--bg-secondary); color: var(--text-tertiary); font: inherit; font-size: 12px; cursor: pointer; transition: color var(--dur-fast) var(--ease-out), border-color var(--dur-fast) var(--ease-out), background-color var(--dur-fast) var(--ease-out); }
  .sk-chip:hover { color: var(--text-primary); border-color: var(--border-primary); }
  .sk-chip:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .sk-chip.sk-on { color: var(--sk-tone); border-color: color-mix(in srgb, var(--sk-tone) 46%, transparent); background: color-mix(in srgb, var(--sk-tone) 11%, transparent); }

  .sk-form-foot { display: flex; align-items: center; gap: 8px; margin-top: 26px; padding-top: 18px; border-top: 1px solid var(--border-secondary); }

  @media (prefers-reduced-motion: reduce) {
    .sk-card, .sk-card:hover, .sk-card:focus-visible, .sk-card:active { transform: none; }
    .sk-seg::after { transition: none; transition-delay: 0ms; }
    .sk-explore { transform: none; }
  }
`;

function useStylesheet(): void {
  useEffect(() => {
    if (document.getElementById(STYLE_ID)) return;
    const el = document.createElement('style');
    el.id = STYLE_ID;
    el.textContent = stylesheet;
    document.head.appendChild(el);
  }, []);
}

type CardKind = 'builtin' | 'user';

interface Card {
  id: string;
  kind: CardKind;
  title: string;
  description: string;
  category: SkillCategoryKey;
  content: string;
  slug?: string;
  builtinId?: string;
}

function builtinCards(): Card[] {
  return BUILTIN_SKILLS.map((s) => ({
    id: s.id,
    kind: 'builtin' as const,
    title: s.title,
    description: s.description,
    category: normalizeCategory(String(s.category)),
    content: s.content,
    builtinId: s.id,
  }));
}

function userCard(s: UserSkill): Card {
  return {
    id: userSkillDragId(s.slug),
    kind: 'user',
    title: s.title,
    description: s.description,
    category: s.category,
    content: s.content,
    slug: s.slug,
  };
}

function cardMark(card: Card): React.FC<MarkProps> {
  if (card.kind === 'builtin' && card.builtinId && BUILTIN_MARKS[card.builtinId]) {
    return BUILTIN_MARKS[card.builtinId];
  }
  return categoryMark(card.category);
}

interface SkillCardProps {
  card: Card;
  onOpen: () => void;
  installedLabel?: string;
}

const SkillCard: React.FC<SkillCardProps> = ({ card, onOpen, installedLabel }) => {
  const [dragging, setDragging] = useState(false);
  const Glyph = cardMark(card);
  const phases = countPhases(card.content);
  const segments = Math.min(phases, MAX_PHASE_SEGMENTS);

  return (
    <article
      className={`sk-card${dragging ? ' sk-dragging' : ''}`}
      style={{ ['--sk-tone' as string]: categoryTone(card.category) }}
      role="button"
      tabIndex={0}
      draggable
      title={`${card.title} — drag onto a terminal to paste`}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(); }
      }}
      onDragStart={(e) => {
        setDragging(true);
        e.dataTransfer.setData(SKILL_DRAG_MIME, card.id);
        e.dataTransfer.setData('text/plain', card.content);
        e.dataTransfer.effectAllowed = 'copy';
      }}
      onDragEnd={() => setDragging(false)}
    >
      <span className="sk-grip"><GripMark size={14} strokeWidth={1.5} /></span>

      <div className="sk-card-top">
        <span className="sk-tile"><Glyph size={21} strokeWidth={1.5} /></span>
        <div className="sk-pills">
          {card.kind === 'builtin' && (
            <span className="sk-pill sk-pill-builtin">
              <LockMark size={10} strokeWidth={1.9} /> Built-in
            </span>
          )}
          {card.category !== SPALE_CATEGORY && (
            <span className="sk-pill sk-pill-tone">{categoryLabel(card.category)}</span>
          )}
        </div>
      </div>

      <h3 className="sk-name">{card.title}</h3>
      <p className="sk-desc">{card.description || 'No description yet.'}</p>
      {installedLabel && <p className="sk-copy-status">{installedLabel}</p>}

      <div className="sk-phases">
        <div className="sk-phase-bar" aria-hidden>
          {Array.from({ length: segments }, (_, i) => (
            <span key={i} className="sk-seg" style={{ ['--i' as string]: i }} />
          ))}
        </div>
        <span className="sk-phase-n">{phaseLabel(phases)}</span>
      </div>

      <div className="sk-foot">
        <span className="sk-foot-kind">
          Methodology
        </span>
        <span className="sk-explore">Explore <ChevronMark size={11} strokeWidth={1.9} /></span>
      </div>
    </article>
  );
};

const Section: React.FC<{
  mark: React.ReactNode;
  name: string;
  count?: number;
  sub: string;
  tone?: string;
  children: React.ReactNode;
}> = ({ mark, name, count, sub, tone, children }) => (
  <section className="sk-section" style={tone ? { ['--sk-sec-tone' as string]: tone } : undefined}>
    <div className="sk-sec-head">
      <span className="sk-sec-mark">{mark}</span>
      <span className="sk-sec-name">{name}</span>
      {count !== undefined && <span className="sk-sec-n">{count}</span>}
      <span className="sk-sec-rule" />
    </div>
    <p className="sk-sec-sub">{sub}</p>
    {children}
  </section>
);

interface FormProps {
  editing: UserSkill | null;
  onCancel: () => void;
  onSaved: (slug: string) => void;
}

const SkillForm: React.FC<FormProps> = ({ editing, onCancel, onSaved }) => {
  const addToast = useToastStore((s) => s.addToast);
  const [title, setTitle] = useState(editing?.title ?? '');
  const [description, setDescription] = useState(editing?.description ?? '');
  const [category, setCategory] = useState<SkillCategoryKey>(editing?.category ?? 'uncategorized');
  const [content, setContent] = useState(editing?.content ?? NEW_SKILL_TEMPLATE);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const titleRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => { titleRef.current?.focus(); }, []);
  useEffect(() => editing?.slug ? registerSkillSourceEditor(editing.slug) : undefined, [editing?.slug]);

  const valid = title.trim().length > 0 && content.trim().length > 0;

  const save = useCallback(async () => {
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      const clean = title.trim();
      const slug = editing?.slug ?? slugify(clean);
      const renaming = !!editing && editing.slug !== slug;
      if ((!editing || renaming) && (await userSkillExists(slug))) {
        setError('A skill with that name already exists.');
        setBusy(false);
        return;
      }

      const now = new Date().toISOString();

      await writeUserSkill({
        slug,
        title: clean,
        description: description.trim(),
        category,
        author: editing?.author ?? '',
        created: editing?.created ?? now,
        updated: now,
        published: 'draft',
        programs: editing?.programs ?? ['spalestudio'],
        content,
      });
      if (renaming && editing) await deleteUserSkill(editing.slug);

      addToast('success', editing ? 'Private draft saved' : 'Private draft created');
      onSaved(slug);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not write the skill file.');
      setBusy(false);
    }
  }, [valid, busy, title, description, category, content, editing, addToast, onSaved]);

  return (
    <div className="sk-form">
      <div className="sk-detail-head">
        <button type="button" className="sk-iconbtn" onClick={onCancel} aria-label="Back to skills" title="Back to skills">
          <BackMark size={15} strokeWidth={1.6} />
        </button>
        <div className="sk-detail-text">
          <h2 className="sk-detail-title">{editing ? 'Edit Skill' : 'New Skill'}</h2>
          <p className="sk-detail-desc">
            Saved as a <code>.spaleskills</code> file in <code>~/.spalecontest/skills/</code>
          </p>
        </div>
        <div className="sk-head-actions">
          <button type="button" className="btn btn-primary" disabled={!valid || busy} onClick={() => void save()}>
            {busy ? 'Saving…' : editing ? 'Save skill' : 'Create skill'}
          </button>
        </div>
      </div>

      <div className="sk-field">
        <label className="sk-label" htmlFor="sk-title">Title</label>
        <input
          id="sk-title"
          ref={titleRef}
          className="sk-input"
          placeholder="e.g. SpaleMigrate"
          value={title}
          onChange={(e) => { setTitle(e.target.value); setError(null); }}
        />
        {error && <div className="sk-error">{error}</div>}
      </div>

      <div className="sk-field">
        <label className="sk-label" htmlFor="sk-desc">Description</label>
        <input
          id="sk-desc"
          className="sk-input"
          placeholder="One-line summary of what this skill does"
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </div>

      <div className="sk-field">
        <span className="sk-label">Category</span>
        <div className="sk-chips" role="radiogroup" aria-label="Category">
          {FORM_CATEGORIES.map((key) => {
            const Glyph = categoryMark(key);
            const on = category === key;
            return (
              <button
                key={key}
                type="button"
                role="radio"
                aria-checked={on}
                className={`sk-chip${on ? ' sk-on' : ''}`}
                style={{ ['--sk-tone' as string]: categoryTone(key) }}
                onClick={() => setCategory(key)}
              >
                <Glyph size={13} strokeWidth={1.6} /> {categoryLabel(key)}
              </button>
            );
          })}
        </div>
      </div>

      <div className="sk-field">
        <label className="sk-label" htmlFor="sk-content">Content</label>
        <textarea
          id="sk-content"
          className="sk-textarea"
          spellCheck={false}
          value={content}
          onChange={(e) => setContent(e.target.value)}
        />
        <div className="sk-hintline">
          Drag this skill onto a terminal to paste the content as a single bracketed paste.
        </div>
      </div>

      <p className="sk-hint">Saved only on this computer.</p>

      <div className="sk-form-foot">
        <button type="button" className="btn btn-primary" disabled={!valid || busy} onClick={() => void save()}>
          {busy ? 'Saving…' : editing ? 'Save skill' : 'Create skill'}
        </button>
        <button type="button" className="btn" onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
};

type View =
  | { kind: 'list' }
  | { kind: 'detail'; id: string }
  | { kind: 'form'; slug: string | null };

type CopyTarget = { name: string; scope: 'user' | 'project'; program: string; project: string };
type CopyReview = { target: CopyTarget; path: string; scope: string; current: string; replacement: string; expectedSha256: string };

const IMPORT_FLAG = 'spale.skills.snippet-import';

const SHELF_COPIES: Record<InstalledShelf, string> = {
  official: 'Official copies',
  yours: 'Your own copies',
  other: 'Copies other tools installed',
};

const SHELF_NONE: Record<InstalledShelf, string> = {
  official: 'No official copies on this computer yet.',
  yours: 'No copies of your own on this computer yet.',
  other: 'Nothing from other tools on this computer.',
};

export interface SkillsPageProps {
  embedded?: boolean;
  shelf?: 'official' | 'yours';
  onViewChange?: (view: 'list' | 'detail' | 'form') => void;
}
export const SkillsPage: React.FC<SkillsPageProps> = ({ embedded = false, shelf, onViewChange }) => {
  useStylesheet();

  const addToast = useToastStore((s) => s.addToast);
  const snippets = useSnippetsStore((s) => s.snippets);

  const [userSkills, setUserSkills] = useState<UserSkill[]>([]);
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState<View>({ kind: 'list' });
  useEffect(() => { onViewChange?.(view.kind); }, [view.kind, onViewChange]);
  const [copied, setCopied] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [importDone, setImportDone] = useState(() => {
    try { return localStorage.getItem(IMPORT_FLAG) === '1'; } catch { return true; }
  });
  const [scan, setScan] = useState<InstalledScan | null>(null);
  const [revisions, setRevisions] = useState<Record<string, SkillRevision>>({});
  const [review, setReview] = useState<CopyReview | null>(null);
  const [uninstallCopy, setUninstallCopy] = useState<{ name: string; path: string; project: string } | null>(null);
  const [reviewBusy, setReviewBusy] = useState(false);
  const [reviewError, setReviewError] = useState<string>();
  const reviewFlight = useRef(false);
  const [importingCopy, setImportingCopy] = useState<string | null>(null);
  const [importCopyError, setImportCopyError] = useState<{ key: string; message: string } | null>(null);
  const importScope = useRef({ alive: true, revision: 0 });
  const importFlight = useRef(false);
  const [installedTick, setInstalledTick] = useState(0);
  const explorerRoot = useFileExplorerStore((s) => s.rootPath);
  useEffect(() => {
    importScope.current.alive = true;
    importScope.current.revision++;
    setImportCopyError(null);
    return () => { importScope.current.alive = false; importScope.current.revision++; };
  }, [explorerRoot]);

  const reload = useCallback(async () => {
    setUserSkills(await listUserSkills());
  }, []);

  const reloadAll = useCallback(async () => {
    await reload();
    setInstalledTick((n) => n + 1);
  }, [reload]);

  useEffect(() => {
    installSkillDropHooks();
    let alive = true;
    void (async () => {
      try {
        await Promise.all([reload(), useSnippetsStore.getState().load()]);
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; forgetSkills('skills-page'); };
  }, [reload]);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const answer = await readInstalledSkills(explorerRoot ?? '');
      if (alive) setScan(answer);
    })();
    return () => { alive = false; };
  }, [explorerRoot, installedTick]);

  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === 'hidden') return;
      void reloadAll().catch(() => {});
    };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [reloadAll]);

  useEffect(() => {
    let alive = true;
    void skillRevisions(BUILTIN_SKILLS).then(value => { if (alive) setRevisions(value); });
    return () => { alive = false; };
  }, []);

  const builtins = useMemo(builtinCards, []);
  const userCards = useMemo(() => userSkills.map(userCard), [userSkills]);
  const allCards = useMemo(() => [...builtins, ...userCards], [builtins, userCards]);

  const installedRows = useMemo(() => (scan && scan.ok ? scan.rows : []), [scan]);
  const allInstalledGroups = useMemo(() => groupInstalledSkills(installedRows), [installedRows]);
  const installedHome = useMemo(() => homeFromInstalled(installedRows), [installedRows]);
  const shelfIndex = useMemo(
    () => buildShelfIndex({ builtinIds: BUILTIN_SKILLS.map((s) => s.id), authoredSlugs: userSkills.map((s) => s.slug) }),
    [userSkills],
  );
  const installedGroups = useMemo(
    () => (shelf ? filterInstalledGroups(allInstalledGroups, shelf as InstalledShelf, shelfIndex) : allInstalledGroups),
    [allInstalledGroups, shelf, shelfIndex],
  );
  const otherGroups = useMemo(
    () => (shelf === 'yours' ? filterInstalledGroups(allInstalledGroups, 'other', shelfIndex) : []),
    [allInstalledGroups, shelf, shelfIndex],
  );
  const installedCount = useMemo(() => countInstalled(installedGroups), [installedGroups]);
  const otherCount = useMemo(() => countInstalled(otherGroups), [otherGroups]);

  const installationLabel = (name: string): string => {
    if (!scan?.ok) return 'Installed status unavailable';
    const copies = installedRows.filter(row => row.name === name);
    if (!copies.length) return 'Not installed for a CLI';
    const statuses = copies.map(row => copyStatus(row, revisions[name]));
    const state = statuses.includes('differs') ? 'review update below' : statuses.includes('unknown') ? 'version unknown' : 'matches bundled instruction';
    return `Installed in ${copies.length} ${copies.length === 1 ? 'location' : 'locations'} - ${state}`;
  };

  const addLocalCopy = async (group: InstalledSkillGroup, row: InstalledSkillRow) => {
    if (importFlight.current) return;
    const key = `${group.key}/${row.name}`;
    const revision = importScope.current.revision;
    const current = () => importScope.current.alive && importScope.current.revision === revision;
    importFlight.current = true; setImportingCopy(key); setImportCopyError(null);
    try {
      const created = await importLocalSkill(group, row, explorerRoot ?? '', current);
      if (!current()) return;
      setUserSkills(previous => [...previous.filter(skill => skill.slug !== created.slug), created]);
      await reloadAll();
    } catch (cause) {
      if (current()) setImportCopyError({ key, message: cause instanceof Error ? cause.message : 'Could not add this skill to Yours.' });
    } finally {
      importFlight.current = false;
      if (importScope.current.alive) setImportingCopy(null);
    }
  };

  const openCopyReview = async (group: InstalledSkillGroup, row: InstalledSkillRow) => {
    if (reviewFlight.current) return;
    reviewFlight.current = true;
    setReviewBusy(true);
    setReviewError(undefined);
    const target: CopyTarget = { name: row.name, scope: group.scope, program: group.program, project: explorerRoot ?? '' };
    try {
      const current = await window.spalestudio.skillsInstalledOperation({ ...target, action: 'read' });
      if (!current.success || current.content === undefined || !current.sha256) throw new Error(current.error || 'Could not read this copy.');
      let replacement = revisions[row.name].content;
      if (group.program === 'spalestudio') replacement = replaceBody(current.content, replacement);
      setReview({ target, path: row.path, scope: group.scope === 'project' ? `Project - ${group.label}` : `All projects - ${group.label}`, current: current.content, replacement, expectedSha256: current.sha256 });
    } catch (error) { addToast('error', error instanceof Error ? error.message : 'Could not prepare the update.'); }
    finally { reviewFlight.current = false; setReviewBusy(false); }
  };

  const applyCopyReview = async () => {
    if (!review || reviewFlight.current) return;
    reviewFlight.current = true;
    setReviewBusy(true);
    setReviewError(undefined);
    try {
      const result = await window.spalestudio.skillsInstalledOperation({ ...review.target, action: 'write', expectedSha256: review.expectedSha256, content: review.replacement, reviewed: true });
      if (!result.success) throw new Error(result.error || 'Could not update this copy.');
      setReview(null);
      await reloadAll();
      addToast('success', 'This copy was updated. Its previous contents were kept in a backup beside the file.');
    } catch (error) { setReviewError(error instanceof Error ? error.message : 'Could not update this copy.'); }
    finally { reviewFlight.current = false; setReviewBusy(false); }
  };

  useEffect(() => {
    const dragSkills: Skill[] = [
      ...BUILTIN_SKILLS,
      ...userSkills.map(userSkillAsDragSkill),
    ];
    registerSkills('skills-page', dragSkills);
  }, [userSkills]);

  const selected = view.kind === 'detail' ? allCards.find((c) => c.id === view.id) ?? null : null;
  const editing = view.kind === 'form' && view.slug
    ? userSkills.find((s) => s.slug === view.slug) ?? null
    : null;

  useEffect(() => { setCopied(false); setConfirmDelete(null); }, [view]);

  const copy = useCallback(async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      window.spalestudio.clipboardWriteText(text);
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  }, []);

  const pasteActive = useCallback((card: Card) => {
    const name = pasteSkillIntoActiveTerminal(card.content);
    if (!name) { addToast('error', 'No terminal open to paste into.'); return; }
    addToast('success', `${card.title} pasted into ${name} — press Enter to send`);
  }, [addToast]);

  const removeSkill = useCallback(async (slug: string, title: string) => {
    const ok = await deleteUserSkill(slug);
    if (!ok) { addToast('error', `Could not delete "${title}".`); return; }
    await reloadAll();
    setView({ kind: 'list' });
    addToast('info', `Skill "${title}" deleted`);
  }, [reload, addToast]);

  const markImportDone = useCallback(() => {
    try { localStorage.setItem(IMPORT_FLAG, '1'); } catch { }
    setImportDone(true);
  }, []);

  const importSnippets = useCallback(async () => {
    const taken = new Set(userSkills.map((s) => s.slug));
    const now = new Date().toISOString();
    let written = 0;
    for (const s of snippets) {
      let slug = slugify(s.name);
      let n = 2;
      while (taken.has(slug)) { slug = `${slugify(s.name)}-${n}`; n += 1; }
      taken.add(slug);
      try {
        await writeUserSkill({
          slug,
          title: s.name,
          description: Array.isArray(s.tags) && s.tags.length > 0 ? s.tags.join(', ') : '',
          category: normalizeCategory(s.folder),
          author: '',
          created: s.createdAt ? new Date(s.createdAt).toISOString() : now,
          updated: now,
          published: 'draft',
          programs: ['spalestudio'],
          content: s.command,
        });
        written += 1;
      } catch { }
    }
    markImportDone();
    await reloadAll();
    addToast(
      written > 0 ? 'success' : 'error',
      written > 0 ? `Imported ${written} snippet${written === 1 ? '' : 's'} as skills` : 'Nothing could be imported.',
    );
  }, [snippets, userSkills, markImportDone, reload, addToast]);

  if (view.kind === 'form') {
    return (
      <div className="sk-root">
        <div className="sk-scroll">
          <div className="sk-page">
            <SkillForm
              editing={editing}
              onCancel={() => setView({ kind: 'list' })}
              onSaved={(slug) => {
                void reloadAll();
                setView({ kind: 'detail', id: userSkillDragId(slug) });
              }}
            />
          </div>
        </div>
      </div>
    );
  }

  if (selected) {
    const Glyph = cardMark(selected);
    const phases = countPhases(selected.content);
    const tone = categoryTone(selected.category);

    return (
      <div className="sk-root">
        <div className="sk-scroll">
          <div className="sk-page">
            <div className="sk-detail-head" style={{ ['--sk-tone' as string]: tone }}>
              <button
                type="button"
                className="sk-iconbtn"
                onClick={() => setView({ kind: 'list' })}
                aria-label="Back to skills"
                title="Back to skills"
              >
                <BackMark size={15} strokeWidth={1.6} />
              </button>
              <span className="sk-tile"><Glyph size={21} strokeWidth={1.5} /></span>
              <div className="sk-detail-text">
                <div className="sk-detail-meta">
                  {selected.kind === 'builtin' && (
                    <span className="sk-pill sk-pill-builtin"><LockMark size={10} strokeWidth={1.9} /> Built-in</span>
                  )}
                  {selected.category !== SPALE_CATEGORY && (
                    <span className="sk-pill sk-pill-tone">{categoryLabel(selected.category)}</span>
                  )}
                  <span className="sk-phase-n">{phaseLabel(phases)}</span>
                </div>
                <h2 className="sk-detail-title">{selected.title}</h2>
                {selected.builtinId && <p className="sk-copy-status">{installationLabel(selected.builtinId)}</p>}
                {selected.description && <p className="sk-detail-desc">{selected.description}</p>}

                <div className="sk-actions">
                  <button type="button" className="btn btn-sm" onClick={() => void copy(selected.content)}>
                    {copied ? <CheckMark size={12} strokeWidth={1.8} /> : <CopyMark size={12} strokeWidth={1.6} />}
                    {copied ? 'Copied' : 'Copy to clipboard'}
                  </button>
                  <button type="button" className="btn btn-sm btn-primary" onClick={() => pasteActive(selected)}>
                    <TerminalMark size={12} strokeWidth={1.6} /> Paste into active terminal
                  </button>
                  {selected.kind === 'user' && selected.slug && (
                    <>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => setView({ kind: 'form', slug: selected.slug ?? null })}
                      >
                        <EditMark size={12} strokeWidth={1.6} /> Edit
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        onClick={() => {
                          if (confirmDelete === selected.slug) void removeSkill(selected.slug!, selected.title);
                          else setConfirmDelete(selected.slug ?? null);
                        }}
                      >
                        <TrashMark size={12} strokeWidth={1.6} />
                        {confirmDelete === selected.slug ? 'Delete the file?' : 'Delete'}
                      </button>
                    </>
                  )}
                  <span className="sk-hint">Drag the card onto a terminal to paste</span>
                </div>
              </div>
            </div>

            <article className="sk-doc">
              <div className="sk-md" dangerouslySetInnerHTML={{ __html: renderMarkdown(selected.content) }} />
            </article>
          </div>
        </div>
      </div>
    );
  }

  const showImport = !loading && !importDone && snippets.length > 0;

  return (
    <div className="sk-root">
      <div className="sk-scroll">
        <div className="sk-page">
          {embedded && <div className="addons-skills-toolbar"><p>Reusable instructions for your agents.</p><button type="button" className="addons-button" onClick={() => setView({ kind: 'form', slug: null })}>New skill</button></div>}
          <header className="sk-head" hidden={embedded}>
            <span className="sk-head-mark"><SkillsMark size={22} strokeWidth={1.5} /></span>
            <div className="sk-head-text">
              <div className="sk-title-row">
                <h1 className="sk-title">Skills</h1>
                <span className="sk-count">{allCards.length}</span>
              </div>
              <p className="sk-sub">
                Structured methodologies your agents use. Drag any skill onto a terminal to paste it.
              </p>
            </div>
            <div className="sk-head-actions">
              <button type="button" className="btn btn-primary" onClick={() => setView({ kind: 'form', slug: null })}>
                New Skill
              </button>
            </div>
          </header>

          {showImport && (
            <div className="sk-banner">
              <span className="sk-banner-mark"><InstallMark size={17} strokeWidth={1.6} /></span>
              <div className="sk-banner-text">
                You have {snippets.length} saved snippet{snippets.length === 1 ? '' : 's'} from before skills were files.
                Import them and each becomes its own <code>.spaleskills</code> file you can edit.
              </div>
              <div className="sk-banner-actions">
                <button type="button" className="btn btn-sm btn-primary" onClick={() => void importSnippets()}>
                  Import {snippets.length} snippet{snippets.length === 1 ? '' : 's'} as skills
                </button>
                <button type="button" className="btn btn-sm" onClick={markImportDone}>Not now</button>
              </div>
            </div>
          )}

          {loading ? (
            <div className="sk-loading">Reading ~/.spalecontest/skills…</div>
          ) : (
            <>
              {(!shelf || shelf === 'official') && <Section
                mark={<BuiltInMark size={15} strokeWidth={1.6} />}
                name="Official"
                count={builtins.length}
                tone="var(--accent)"
                sub="Methods built into SpaleStudio."
              >
                <div className="sk-grid">
                  {builtins.map((c) => (
                    <SkillCard
                      key={c.id}
                      card={c}
                      installedLabel={c.builtinId ? installationLabel(c.builtinId) : undefined}
                      onOpen={() => setView({ kind: 'detail', id: c.id })}
                    />
                  ))}
                </div>
              </Section>}

              {(!shelf || shelf === 'yours') && <Section
                mark={<YourSkillsMark size={15} strokeWidth={1.6} />}
                name="Yours"
                count={userCards.length}
                tone="var(--success)"
                sub="Custom .spaleskills files you've authored."
              >
                <div className="sk-grid">
                  {userCards.length === 0 ? (
                    <div className="sk-empty">
                      <span className="sk-empty-mark"><YourSkillsMark size={22} strokeWidth={1.5} /></span>
                      <div className="sk-empty-title">You haven&apos;t authored any skills yet.</div>
                      <div className="sk-empty-body">
                        A skill is a method you want an agent to follow — phases, steps, the order they go in.
                        Yours are kept as files in ~/.spalecontest/skills.
                      </div>
                      <button type="button" className="btn btn-primary" onClick={() => setView({ kind: 'form', slug: null })}>
                        New Skill
                      </button>
                    </div>
                  ) : (
                    userCards.map((c) => (
                      <SkillCard key={c.id} card={c} onOpen={() => setView({ kind: 'detail', id: c.id })} />
                    ))
                  )}
                </div>
              </Section>}

              <Section
                mark={<OnDiskMark size={15} strokeWidth={1.6} />}
                name="Installed on this computer"
                count={scan && scan.ok ? installedCount : undefined}
                tone="var(--text-tertiary)"
                sub={shelf
                  ? `${SHELF_COPIES[shelf]} on this computer, each checked against its bundled instruction. Review changes before replacing a selected copy.`
                  : 'Each installed copy, checked against its bundled instruction. Review changes before replacing a selected copy.'}
              >
                {scan === null ? (
                  <p className="sk-inst-note">Reading the skills folders…</p>
                ) : !scan.ok ? (
                  <div className="sk-empty">
                    <span className="sk-empty-mark"><OnDiskMark size={22} strokeWidth={1.5} /></span>
                    <div className="sk-empty-title">This build of SpaleStudio cannot read the skills folders yet.</div>
                    <div className="sk-empty-body">
                      The shell this window is running on has no answer for that question, so no
                      folder was looked in. Whatever is in them is still there.
                    </div>
                  </div>
                ) : installedGroups.length === 0 && shelf ? (
                  <p className="sk-inst-note">{SHELF_NONE[shelf]}</p>
                ) : installedGroups.length === 0 ? (
                  <div className="sk-empty">
                    <span className="sk-empty-mark"><OnDiskMark size={22} strokeWidth={1.5} /></span>
                    <div className="sk-empty-title">No skills folder on this computer yet.</div>
                    <div className="sk-empty-body">
                      {explorerRoot
                        ? 'SpaleStudio looked in ~/.spalecontest/skills and ~/.claude/skills, and in the open folder’s .claude/skills and .agents/skills.'
                        : 'SpaleStudio looked in ~/.spalecontest/skills and ~/.claude/skills.'}
                    </div>
                  </div>
                ) : (
                  <div className="sk-inst">
                    {installedGroups.map((group) => (
                      <div key={group.key}>
                        <div className="sk-inst-head">
                          <span className="sk-inst-prog">{group.label}</span>
                          <span className="sk-inst-root">{shortenRoot(group.root, installedHome)}</span>
                          <span className="sk-inst-n">{group.rows.length}</span>
                        </div>
                        <div className="sk-inst-list">
                          {group.rows.map((row) => (
                            <div className="sk-inst-row" key={row.path || `${group.key}/${row.name}`}>
                              <span className="sk-inst-name">{row.name}</span>
                              <span className="sk-inst-title">{installedSubtitle(row)}</span>
                              <span className="sk-copy-status">{copyLabel(copyStatus({ ...row, program: group.program }, revisions[row.name]))}</span>
                              {revisions[row.name] && row.sha256 && copyStatus({ ...row, program: group.program }, revisions[row.name]) !== 'current' && (
                                <button type="button" className="btn btn-sm" disabled={reviewBusy} onClick={() => void openCopyReview(group, row)}>Review update</button>
                              )}
                              {group.program !== 'spalestudio' && <button type="button" className="btn btn-sm" disabled={reviewBusy} onClick={() => setUninstallCopy({ name: row.name, path: row.path, project: explorerRoot ?? '' })}>Uninstall</button>}
                              <span className="sk-inst-when">{formatModifiedDate(row.modifiedMs)}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                {(scan === null || scan.ok) && (
                  <p className="sk-inst-foot">
                    {explorerRoot
                      ? 'A repository’s own .claude/skills and .agents/skills are read while its folder is open here, and not otherwise.'
                      : 'Open a project folder and its own .claude/skills and .agents/skills are read as well.'}
                  </p>
                )}
              </Section>

              {shelf === 'yours' && scan?.ok && otherGroups.length > 0 && (
                <Section
                  mark={<OnDiskMark size={15} strokeWidth={1.6} />}
                  name="Also on this computer"
                  count={otherCount}
                  tone="var(--text-tertiary)"
                  sub="Installed by other tools. Add a private copy to Yours; the original stays unchanged."
                >
                  <div className="sk-inst">
                    {otherGroups.map((group) => (
                      <div key={group.key}>
                        <div className="sk-inst-head">
                          <span className="sk-inst-prog">{group.label}</span>
                          <span className="sk-inst-root">{shortenRoot(group.root, installedHome)}</span>
                          <span className="sk-inst-n">{group.rows.length}</span>
                        </div>
                        <div className="sk-inst-list">
                          {group.rows.map((row) => (
                            <div className="sk-inst-row" key={row.path || `${group.key}/${row.name}`}>
                              <span className="sk-inst-name">{row.name}</span>
                              <span className="sk-inst-title">{installedSubtitle(row)}</span>
                              <span className="sk-inst-when">{formatModifiedDate(row.modifiedMs)}</span>
                              <button type="button" className="sk-inst-add" disabled={importingCopy !== null}
                                aria-label={`Add ${row.title || row.name} to Yours`} onClick={() => void addLocalCopy(group, row)}>
                                {importingCopy === `${group.key}/${row.name}` ? 'Adding...' : 'Add to Yours'}
                              </button>
                              {importCopyError?.key === `${group.key}/${row.name}` && <span className="sk-inst-import-error" role="alert">{importCopyError.message}</span>}
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </Section>
              )}
            </>
          )}
        </div>
      </div>
      {uninstallCopy && <SkillUninstallDialog name={uninstallCopy.name} initialId={uninstallCopy.path} project={uninstallCopy.project} groups={allInstalledGroups} onChanged={reloadAll} onClose={() => setUninstallCopy(null)} />}
      {review && <SkillCopyReview path={review.path} scope={review.scope} current={review.current} replacement={review.replacement} busy={reviewBusy} error={reviewError} onClose={() => { if (!reviewFlight.current) { setReview(null); setReviewError(undefined); } }} onApply={() => void applyCopyReview()} />}
    </div>
  );
};

export default SkillsPage;
