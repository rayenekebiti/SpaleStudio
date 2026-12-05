import React, { useRef, useEffect, useState, useCallback } from 'react';
import { Annotation, Compartment, EditorState, StateEffect, StateField, Prec, type Extension } from '@codemirror/state';
import {
  EditorView, keymap, lineNumbers, highlightActiveLineGutter,
  highlightSpecialChars, drawSelection, highlightActiveLine,
  rectangularSelection, crosshairCursor, ViewPlugin, Decoration, layer,
  type DecorationSet, type LayerMarker, type ViewUpdate,
} from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import {
  foldGutter, foldAll, unfoldAll, indentOnInput,
  syntaxHighlighting, defaultHighlightStyle, bracketMatching,
  foldKeymap, syntaxTree,
} from '@codemirror/language';
import { searchKeymap, highlightSelectionMatches, openSearchPanel } from '@codemirror/search';
import { completionKeymap, closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete';
import { codeAssistExtensions } from './code-assist';
import { lintKeymap, lintGutter } from '@codemirror/lint';
import { oneDark } from '@codemirror/theme-one-dark';
import { useThemeStore } from '../../stores/theme-store';
import { useSettingsStore } from '../../stores/settings-store';
import { useToastStore } from '../../stores/toast-store';
import { DEFAULT_SETTINGS } from '../../../shared/constants';
import type { EditorSettings } from '../../../shared/types';
import type { EditorMarker, RevealSpan } from '../../lib/presence/editor';
import { revealFor, sameMarkers } from '../../lib/presence/editor';
import { placeFocusFlags } from '../../lib/presence/focus-markers';
import { PRESENCE_TINT_MS } from '../../lib/presence/decay';
import { minimalReplace } from '../../lib/presence/cursor';
import { usePresenceStyles } from '../../lib/presence/presence-styles';
import { registerAutomationEditor, automationEditorUpdates } from '../../lib/automation-editor';

interface CodeEditorProps {
  automationPath?: string;
  content: string;
  language: string;
  readOnly?: boolean;
  onChange?: (value: string) => void;
  onSave?: () => void;
  onCursorChange?: (line: number, col: number) => void;
  wordWrap?: boolean;
  presence?: readonly EditorMarker[];
  revealPos?: number | null;
}


const setPresenceMarkers = StateEffect.define<readonly EditorMarker[]>();

const NO_MARKERS: readonly EditorMarker[] = [];

const presenceField = StateField.define<readonly EditorMarker[]>({
  create: () => NO_MARKERS,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setPresenceMarkers)) return e.value;
    if (!value.length || !tr.docChanged) return value;
    return value.map((m) => (m.pos === null ? m : { ...m, pos: tr.changes.mapPos(m.pos) }));
  },
});

function layerBase(view: EditorView): { left: number; top: number } {
  const rect = view.scrollDOM.getBoundingClientRect();
  return {
    left: rect.left - view.scrollDOM.scrollLeft * view.scaleX,
    top: rect.top - view.scrollDOM.scrollTop * view.scaleY,
  };
}

function drawablePos(view: EditorView, pos: number | null): number | null {
  if (pos === null) return null;
  const len = view.state.doc.length;
  return pos < 0 ? 0 : pos > len ? len : pos;
}

type CaretElement = HTMLElement;

class CaretMarker implements LayerMarker {
  constructor(
    readonly mark: EditorMarker,
    readonly left: number,
    readonly top: number,
    readonly height: number,
    readonly muted: boolean,
    readonly live: boolean = false,
    readonly flagOffset: number = -5,
    readonly flagLift: number = 0,
    readonly flagVisible: boolean = true,
  ) {}

  eq(other: LayerMarker): boolean {
    const o = other as CaretMarker;
    return o instanceof CaretMarker
      && o.mark.key === this.mark.key && o.mark.at === this.mark.at
      && o.mark.label === this.mark.label && o.mark.accent === this.mark.accent
      && o.mark.fidelity === this.mark.fidelity && o.mark.tier === this.mark.tier
      && !!o.mark.focused === !!this.mark.focused
      && o.mark.location?.line === this.mark.location?.line && o.mark.location?.column === this.mark.location?.column
      && o.left === this.left && o.top === this.top && o.height === this.height
      && o.muted === this.muted && o.live === this.live && o.flagOffset === this.flagOffset
      && o.flagLift === this.flagLift && o.flagVisible === this.flagVisible;
  }

  draw(): HTMLElement {
    const el = document.createElement('div') as CaretElement;
    el.className = 'spres-caret';
    el.appendChild(document.createElement('div')).className = 'spres-bar';
    const flag = el.appendChild(document.createElement('span'));
    flag.className = 'spres-flag';
    this.apply(el);
    return el;
  }

  update(dom: HTMLElement, prev: LayerMarker): boolean {
    const p = prev as CaretMarker;
    if (!(p instanceof CaretMarker) || p.mark.key !== this.mark.key) return false;
    this.apply(dom as CaretElement);
    return true;
  }

  private apply(el: CaretElement): void {
    el.style.transform = `translate(${this.left}px, ${this.top}px)`;
    el.style.height = `${this.height}px`;
    el.style.setProperty('--spres-tone', this.mark.accent);
    el.style.setProperty('--spres-flag-offset', `${this.flagOffset}px`);
    el.dataset.fidelity = this.mark.fidelity;
    el.dataset.tier = this.mark.tier;
    el.dataset.muted = this.muted ? 'true' : 'false';
    el.dataset.live = this.live ? 'true' : 'false';
    el.dataset.focus = this.mark.focused ? 'true' : 'false';
    const reported = this.mark.location;
    el.title = this.mark.label
      ? `${this.mark.label} — ${reported ? `reported tool location ${reported.line}${reported.column ? `:${reported.column}` : ''}` : this.mark.fidelity === 'exact' ? 'exactly here' : 'last observed edit'}`
      : 'Something changed here — no agent could be named';

    const flag = el.lastElementChild as HTMLElement | null;
    if (!flag) return;
    if (flag.textContent !== this.mark.label) flag.textContent = this.mark.label;
    flag.style.marginBottom = `${3 + this.flagLift}px`;
    flag.style.display = this.mark.label && this.flagVisible ? '' : 'none';
    el.dataset.flag = this.mark.label ? 'on' : 'off';
  }
}

class TintMarker implements LayerMarker {
  constructor(
    readonly key: string,
    readonly accent: string,
    readonly at: number,
    readonly left: number,
    readonly top: number,
    readonly width: number,
    readonly height: number,
    readonly focused: boolean = false,
  ) {}

  eq(other: LayerMarker): boolean {
    const o = other as TintMarker;
    return o instanceof TintMarker
      && o.key === this.key && o.accent === this.accent && o.at === this.at
      && o.left === this.left && o.top === this.top
      && o.width === this.width && o.height === this.height && o.focused === this.focused;
  }

  draw(): HTMLElement {
    const el = document.createElement('div');
    el.className = 'spres-tint';
    this.apply(el, null);
    return el;
  }

  update(dom: HTMLElement, prev: LayerMarker): boolean {
    const p = prev as TintMarker;
    if (!(p instanceof TintMarker) || p.key !== this.key) return false;
    this.apply(dom, p);
    return true;
  }

  private apply(el: HTMLElement, prev: TintMarker | null): void {
    el.style.transform = `translate(${this.left}px, ${this.top}px)`;
    el.style.width = `${this.width}px`;
    el.style.height = `${this.height}px`;
    el.style.setProperty('--spres-tone', this.accent);
    el.dataset.focus = this.focused ? 'true' : 'false';
    if (prev && prev.at !== this.at) {
      el.style.animation = 'none';
      void el.offsetHeight;
      el.style.animation = '';
    }
  }
}


const diskSync = Annotation.define<boolean>();

interface RevealRun extends RevealSpan {
  front: number;
  startedAt: number;
}

const startReveal = StateEffect.define<RevealRun>();
const advanceReveal = StateEffect.define<number>();
const finishReveal = StateEffect.define<null>();
const followPosition = StateEffect.define<number | null>();

const REVEAL_CPS = 1_000;
const REVEAL_MIN_MS = 300;
const REVEAL_MAX_MS = 2_000;

function revealDuration(len: number): number {
  const ms = (len / REVEAL_CPS) * 1000;
  return ms < REVEAL_MIN_MS ? REVEAL_MIN_MS : ms > REVEAL_MAX_MS ? REVEAL_MAX_MS : ms;
}

const hidden = Decoration.mark({ class: 'spres-unrevealed' });

const revealField = StateField.define<RevealRun | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) {
      if (e.is(finishReveal)) return null;
      if (e.is(startReveal)) return e.value;
      if (e.is(advanceReveal)) {
        if (!value) return null;
        const front = e.value > value.to ? value.to : e.value;
        return front >= value.to ? null : { ...value, front };
      }
      if (e.is(setPresenceMarkers) && value) {
        const key = value.key;
        const follow = e.value.some((m) => m.key === key && m.focused);
        if (follow !== value.follow) value = { ...value, follow };
      }
    }
    if (value && tr.docChanged) return null;
    return value;
  },
  provide: (f) => EditorView.decorations.from(f, (run) => (
    run && run.front < run.to ? Decoration.set([hidden.range(run.front, run.to)]) : Decoration.none
  )),
});

const revealDriver = ViewPlugin.fromClass(class {
  private raf = 0;

  constructor(private readonly view: EditorView) {}

  update(update: ViewUpdate): void {
    const run = update.state.field(revealField, false);
    if (run && !this.raf) this.schedule();
    if (!run && this.raf) { cancelAnimationFrame(this.raf); this.raf = 0; }
  }

  destroy(): void {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  private schedule(): void {
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      const run = this.view.state.field(revealField, false);
      if (!run) return;
      const len = run.to - run.from;
      const t = (performance.now() - run.startedAt) / revealDuration(len);
      const front = t >= 1 ? run.to : run.from + Math.floor(len * t);
      if (front > run.front) {
        const effects: StateEffect<unknown>[] = [advanceReveal.of(front)];
        if (run.follow) effects.push(followPosition.of(front));
        this.view.dispatch({ effects });
      }
      if (!this.raf && this.view.state.field(revealField, false)) this.schedule();
    });
  }
});

function quietMotion(): boolean {
  return !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    || document.documentElement.hasAttribute('data-low-cpu');
}

const followDriver = ViewPlugin.fromClass(class {
  private pos: number | null = null;
  private raf = 0;
  private destroyed = false;
  private previousTime = 0;
  private targetTop: number | null = null;
  private targetLeft: number | null = null;
  private oldScrollBehavior = '';
  private placementRetries = 0;

  constructor(private readonly view: EditorView) {
    view.dom.addEventListener('wheel', this.interrupt, { passive: true });
    view.dom.addEventListener('touchmove', this.interrupt, { passive: true });
  }

  update(update: ViewUpdate): void {
    for (const tr of update.transactions) for (const effect of tr.effects) {
      if (!effect.is(followPosition)) continue;
      if (effect.value === null) { this.stop(); continue; }
      if (effect.value !== this.pos) this.placementRetries = 0;
      this.pos = Math.min(update.state.doc.length, Math.max(0, effect.value));
      if (!this.raf) this.schedule();
    }
  }

  private interrupt = (): void => {
    this.stop();
    if (this.view.state.field(revealField, false)) this.view.dispatch({ effects: finishReveal.of(null) });
  };

  private stop(): void {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.pos = this.targetTop = this.targetLeft = null;
    this.previousTime = 0;
    this.placementRetries = 0;
    if (this.view.scrollDOM.dataset.agentFollowing) {
      this.view.scrollDOM.style.scrollBehavior = this.oldScrollBehavior;
      delete this.view.scrollDOM.dataset.agentFollowing;
    }
  }

  destroy(): void {
    this.destroyed = true;
    this.stop();
    this.view.dom.removeEventListener('wheel', this.interrupt);
    this.view.dom.removeEventListener('touchmove', this.interrupt);
  }

  private schedule(): void {
    this.raf = requestAnimationFrame(() => {
      this.raf = 0;
      if (this.destroyed || this.pos === null) return;
      this.view.requestMeasure({
        key: this,
        read: (view) => {
          if (this.destroyed || this.pos === null) return null;
          const scroller = view.scrollDOM;
          const rect = scroller.getBoundingClientRect();
          const pos = Math.min(this.pos, view.state.doc.length);
          const coords = view.coordsAtPos(pos, -1);
          const block = view.lineBlockAt(pos);
          const top = scroller.scrollTop + ((coords?.top ?? view.documentTop + block.top) - rect.top) / view.scaleY;
          const bottom = coords ? top + (coords.bottom - coords.top) / view.scaleY : top + block.height;
          const margin = Math.min(72, scroller.clientHeight * 0.2);
          let targetTop = this.targetTop ?? scroller.scrollTop;
          if (top < targetTop + margin || bottom > targetTop + scroller.clientHeight - margin) {
            targetTop = top - scroller.clientHeight * 0.42;
          }
          let targetLeft = this.targetLeft ?? scroller.scrollLeft;
          if (coords) {
            const left = scroller.scrollLeft + (coords.left - rect.left) / view.scaleX;
            const xMargin = Math.min(96, scroller.clientWidth * 0.25);
            if (left < targetLeft + xMargin) targetLeft = left - xMargin;
            else if (left > targetLeft + scroller.clientWidth - xMargin) targetLeft = left - scroller.clientWidth + xMargin;
          }
          return {
            top: Math.max(0, Math.min(targetTop, scroller.scrollHeight - scroller.clientHeight)),
            left: Math.max(0, Math.min(targetLeft, scroller.scrollWidth - scroller.clientWidth)),
          };
        },
        write: (target) => {
          if (!target || this.destroyed || this.pos === null) return;
          const scroller = this.view.scrollDOM;
          if (!scroller.dataset.agentFollowing) {
            this.oldScrollBehavior = scroller.style.scrollBehavior;
            scroller.dataset.agentFollowing = 'true';
            scroller.style.scrollBehavior = 'auto';
          }
          this.targetTop = target.top;
          this.targetLeft = target.left;
          const now = performance.now();
          const dt = this.previousTime ? Math.min(64, now - this.previousTime) : 16;
          this.previousTime = now;
          const amount = quietMotion() ? 1 : 1 - Math.exp(-dt / 80);
          const dy = target.top - scroller.scrollTop;
          const dx = target.left - scroller.scrollLeft;
          scroller.scrollTop += Math.abs(dy) < 1 ? dy : Math.sign(dy) * Math.max(1, Math.abs(dy) * amount);
          scroller.scrollLeft += Math.abs(dx) < 1 ? dx : Math.sign(dx) * Math.max(1, Math.abs(dx) * amount);
          if (Math.abs(target.top - scroller.scrollTop) > 1 || Math.abs(target.left - scroller.scrollLeft) > 1) {
            if (!this.raf) this.schedule();
          } else {
            scroller.scrollTop = target.top;
            scroller.scrollLeft = target.left;
            if (this.placementRetries++ < 2) {
              if (!this.raf) this.schedule();
              return;
            }
            this.stop();
          }
        },
      });
    });
  }
});

function shownPos(view: EditorView, pos: number, key: string): number {
  const run = view.state.field(revealField, false);
  return run && run.key === key && pos > run.front && pos <= run.to ? run.front : pos;
}

function markersChanged(update: ViewUpdate): boolean {
  return update.transactions.some((tr) => tr.effects.some((e) => e.is(setPresenceMarkers) || e.is(startReveal) || e.is(advanceReveal) || e.is(finishReveal)));
}

const presenceCaretLayer = layer({
  above: true,
  class: 'spres-layer',
  update: (update) => update.docChanged || update.viewportChanged || update.geometryChanged || markersChanged(update),
  markers(view) {
    const marks = view.state.field(presenceField, false);
    if (!marks || !marks.length) return [];
    const base = layerBase(view);
    const viewport = view.scrollDOM.getBoundingClientRect();
    const observed = marks.flatMap(mark => {
      const placed = drawablePos(view, mark.pos);
      if (placed === null) return [];
      const coords = view.coordsAtPos(shownPos(view, placed, mark.key), -1);
      return coords ? [{ mark, coords }] : [];
    });
    const flags = placeFocusFlags(observed.map(({ mark, coords }) => ({ key: mark.key, left: coords.left,
      top: coords.top, width: Math.min(176, mark.label.length * 7 + 20) })),
    { left: viewport.left + 4, top: viewport.top + 2, right: viewport.right - 8, bottom: viewport.bottom - 2 });
    const out: LayerMarker[] = observed.map(({ mark, coords }) => {
      const flag = flags.get(mark.key)!;
      return new CaretMarker(mark, coords.left - base.left, coords.top - base.top,
        Math.max(1, coords.bottom - coords.top), false,
        view.state.field(revealField, false)?.key === mark.key,
        flag.left - coords.left, coords.top - 23 - flag.top, flag.visible);
    });
    return out;
  },
});

const presenceTintLayer = layer({
  above: false,
  class: 'spres-layer',
  update: (update) => update.docChanged || update.viewportChanged || update.geometryChanged || markersChanged(update),
  markers(view) {
    const marks = view.state.field(presenceField, false);
    if (!marks || !marks.length) return [];
    const now = Date.now();
    const base = layerBase(view);
    const contentRect = view.contentDOM.getBoundingClientRect();
    const left = contentRect.left - base.left;
    const width = Math.max(contentRect.width, view.contentDOM.scrollWidth);
    const out: LayerMarker[] = [];
    const seen = new Set<number>();
    for (const m of [...marks].sort((a, b) => Number(!!b.focused) - Number(!!a.focused))) {
      if (!m.focused && now - m.at > PRESENCE_TINT_MS) continue;
      const placed = drawablePos(view, m.pos);
      if (placed === null) continue;
      const line = view.state.doc.lineAt(shownPos(view, placed, m.key));
      if (seen.has(line.from)) continue;
      seen.add(line.from);
      const coords = view.coordsAtPos(line.from);
      if (!coords) continue;
      out.push(new TintMarker(
        `${line.from}`, m.accent, m.at,
        left, coords.top - base.top, width, Math.max(1, coords.bottom - coords.top),
        !!m.focused,
      ));
    }
    return out;
  },
});

const presenceExtension: Extension = [presenceField, revealField, revealDriver, followDriver, presenceTintLayer, presenceCaretLayer];

async function loadLanguageExtension(lang: string): Promise<Extension> {
  switch (lang) {
    case 'javascript':
    case 'jsx':
      return (await import('@codemirror/lang-javascript')).javascript({ jsx: true });
    case 'typescript':
    case 'tsx':
      return (await import('@codemirror/lang-javascript')).javascript({ jsx: true, typescript: true });
    case 'html':
      return (await import('@codemirror/lang-html')).html();
    case 'css':
      return (await import('@codemirror/lang-css')).css();
    case 'json':
      return (await import('@codemirror/lang-json')).json();
    case 'markdown':
      return (await import('@codemirror/lang-markdown')).markdown();
    case 'python':
      return (await import('@codemirror/lang-python')).python();
    case 'cpp':
    case 'c':
      return (await import('@codemirror/lang-cpp')).cpp();
    case 'java':
      return (await import('@codemirror/lang-java')).java();
    case 'sql':
      return (await import('@codemirror/lang-sql')).sql();
    case 'xml':
      return (await import('@codemirror/lang-xml')).xml();
    case 'yaml':
      return (await import('@codemirror/lang-yaml')).yaml();
    default:
      return [];
  }
}


const BRACKET_COLORS = [
  'cm-bracket-1', 'cm-bracket-2', 'cm-bracket-3',
  'cm-bracket-4', 'cm-bracket-5', 'cm-bracket-6',
];
const OPEN_BRACKETS = new Set(['(', '[', '{']);
const CLOSE_BRACKETS = new Set([')', ']', '}']);

function rainbowBracketsExtension(): Extension {
  return ViewPlugin.fromClass(class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = this.buildDecorations(view);
    }

    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged) {
        this.decorations = this.buildDecorations(update.view);
      }
    }

    buildDecorations(view: EditorView): DecorationSet {
      const widgets: { from: number; to: number; cls: string }[] = [];
      const depth: number[] = [];

      const doc = view.state.doc;
      const text = doc.toString();

      for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (OPEN_BRACKETS.has(ch)) {
          const level = depth.length % BRACKET_COLORS.length;
          depth.push(level);
          widgets.push({ from: i, to: i + 1, cls: BRACKET_COLORS[level] });
        } else if (CLOSE_BRACKETS.has(ch)) {
          const level = depth.length > 0 ? depth.pop()! : 0;
          widgets.push({ from: i, to: i + 1, cls: BRACKET_COLORS[level] });
        }
      }

      return Decoration.set(
        widgets.map(w => Decoration.mark({ class: w.cls }).range(w.from, w.to)),
        true
      );
    }
  }, { decorations: v => v.decorations });
}


function indentGuidesExtension(tabSize: number): Extension {
  return ViewPlugin.fromClass(class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = this.buildDecorations(view);
    }

    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged) {
        this.decorations = this.buildDecorations(update.view);
      }
    }

    buildDecorations(view: EditorView): DecorationSet {
      const widgets: { pos: number; indent: number }[] = [];
      const { from, to } = view.viewport;

      for (let pos = from; pos <= to;) {
        const line = view.state.doc.lineAt(pos);
        const text = line.text;
        let spaces = 0;
        for (let i = 0; i < text.length; i++) {
          if (text[i] === ' ') spaces++;
          else if (text[i] === '\t') spaces += tabSize;
          else break;
        }
        const indentLevels = Math.floor(spaces / tabSize);
        if (indentLevels > 0 && text.trim().length > 0) {
          widgets.push({ pos: line.from, indent: indentLevels });
        }
        pos = line.to + 1;
      }

      return Decoration.set(
        widgets.map(w =>
          Decoration.line({ class: `cm-indent-guide cm-indent-${Math.min(w.indent, 10)}` }).range(w.pos)
        ),
        true
      );
    }
  }, { decorations: v => v.decorations });
}


function whitespaceExtension(mode: 'boundary' | 'all'): Extension {
  return ViewPlugin.fromClass(class {
    decorations: DecorationSet;

    constructor(view: EditorView) {
      this.decorations = this.buildDecorations(view);
    }

    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged) {
        this.decorations = this.buildDecorations(update.view);
      }
    }

    buildDecorations(view: EditorView): DecorationSet {
      const marks: { from: number; to: number; cls: string }[] = [];
      const { from, to } = view.viewport;

      for (let pos = from; pos <= to;) {
        const line = view.state.doc.lineAt(pos);
        const text = line.text;

        if (mode === 'all') {
          for (let i = 0; i < text.length; i++) {
            if (text[i] === ' ') {
              marks.push({ from: line.from + i, to: line.from + i + 1, cls: 'cm-whitespace-dot' });
            } else if (text[i] === '\t') {
              marks.push({ from: line.from + i, to: line.from + i + 1, cls: 'cm-whitespace-arrow' });
            }
          }
        } else {
          let leadEnd = 0;
          while (leadEnd < text.length && (text[leadEnd] === ' ' || text[leadEnd] === '\t')) leadEnd++;
          let trailStart = text.length;
          while (trailStart > leadEnd && (text[trailStart - 1] === ' ' || text[trailStart - 1] === '\t')) trailStart--;

          for (let i = 0; i < leadEnd; i++) {
            const cls = text[i] === '\t' ? 'cm-whitespace-arrow' : 'cm-whitespace-dot';
            marks.push({ from: line.from + i, to: line.from + i + 1, cls });
          }
          for (let i = trailStart; i < text.length; i++) {
            const cls = text[i] === '\t' ? 'cm-whitespace-arrow' : 'cm-whitespace-dot';
            marks.push({ from: line.from + i, to: line.from + i + 1, cls });
          }
        }

        pos = line.to + 1;
      }

      return Decoration.set(
        marks.map(m => Decoration.mark({ class: m.cls }).range(m.from, m.to)),
        true
      );
    }
  }, { decorations: v => v.decorations });
}


const zenithLight = EditorView.theme({
  '&': {
    backgroundColor: 'var(--bg-primary)',
    color: 'var(--text-primary)',
    height: '100%',
  },
  '.cm-content': {
    caretColor: 'var(--accent-primary)',
    padding: '8px 0',
  },
  '.cm-cursor': {
    borderLeftColor: 'var(--accent-primary)',
  },
  '.cm-selectionBackground, ::selection': {
    backgroundColor: 'var(--bg-active) !important',
  },
  '.cm-activeLine': {
    backgroundColor: 'var(--bg-hover)',
  },
  '.cm-gutters': {
    backgroundColor: 'var(--bg-secondary)',
    color: 'var(--text-tertiary)',
    borderRight: '1px solid var(--border-secondary)',
    minWidth: '48px',
  },
  '.cm-activeLineGutter': {
    backgroundColor: 'var(--bg-hover)',
    color: 'var(--text-primary)',
  },
  '.cm-foldGutter': {
    width: '12px',
  },
  '.cm-searchMatch': {
    backgroundColor: 'var(--warning-subtle)',
    outline: '1px solid var(--warning)',
  },
  '.cm-searchMatch.cm-searchMatch-selected': {
    backgroundColor: 'var(--accent-primary)',
    color: 'white',
  },
  '.cm-panels': {
    backgroundColor: 'var(--bg-secondary)',
    color: 'var(--text-primary)',
    borderBottom: '1px solid var(--border-primary)',
  },
  '.cm-panels input': {
    backgroundColor: 'var(--bg-input)',
    color: 'var(--text-primary)',
    border: '1px solid var(--border-primary)',
    borderRadius: '4px',
    padding: '2px 6px',
    fontSize: '12px',
  },
  '.cm-panels button': {
    backgroundColor: 'var(--bg-tertiary)',
    color: 'var(--text-primary)',
    border: '1px solid var(--border-primary)',
    borderRadius: '4px',
    padding: '2px 8px',
    fontSize: '12px',
    cursor: 'pointer',
  },
  '.cm-tooltip': {
    backgroundColor: 'var(--bg-surface)',
    border: '1px solid var(--border-primary)',
    borderRadius: '6px',
  },
  '.cm-tooltip-autocomplete': {
    '& > ul > li[aria-selected]': {
      backgroundColor: 'var(--bg-active)',
    },
  },
  '.cm-matchingBracket': {
    backgroundColor: 'var(--info-subtle)',
    outline: '1px solid var(--accent-primary)',
  },
  '&.cm-focused .cm-matchingBracket': {
    backgroundColor: 'var(--info-subtle)',
  },
}, { dark: false });


function editorFontTheme(editorSettings: EditorSettings): Extension {
  return EditorView.theme({
    '&': {
      fontSize: `${editorSettings.fontSize}px`,
    },
    '.cm-content': {
      fontFamily: editorSettings.fontFamily,
    },
    '.cm-gutters': {
      fontFamily: editorSettings.fontFamily,
      fontSize: `${editorSettings.fontSize}px`,
    },
    ...(editorSettings.smoothScrolling ? {
      '.cm-scroller': {
        scrollBehavior: 'smooth',
      },
    } : {}),
  });
}


export const CodeEditor: React.FC<CodeEditorProps> = ({
  automationPath,
  content,
  language,
  readOnly = false,
  onChange,
  onSave,
  onCursorChange,
  wordWrap: wordWrapProp,
  presence,
  revealPos = null,
}) => {
  usePresenceStyles();
  const containerRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const langCompartmentRef = useRef<Compartment | null>(null);
  if (!langCompartmentRef.current) langCompartmentRef.current = new Compartment();
  const langTokenRef = useRef(0);
  const loadedLangRef = useRef<{ lang: string; ext: Extension } | null>(null);
  const [viewGeneration, setViewGeneration] = useState(0);
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  const onCursorRef = useRef(onCursorChange);
  const { resolved: theme } = useThemeStore();
  const editorSettings = useSettingsStore((s) => s.settings.editor);
  const codeAssist = useSettingsStore((s) => s.settings.codeAssist ?? DEFAULT_SETTINGS.codeAssist!);

  onChangeRef.current = onChange;
  onSaveRef.current = onSave;
  onCursorRef.current = onCursorChange;

  const codeAssistRef = useRef(codeAssist);
  const languageRef = useRef(language);
  codeAssistRef.current = codeAssist;
  languageRef.current = language;

  const unavailableToldRef = useRef(false);

  const effectiveWordWrap = wordWrapProp !== undefined ? wordWrapProp : editorSettings.wordWrap;
  const wrapCompartmentRef = useRef<Compartment | null>(null);
  if (!wrapCompartmentRef.current) wrapCompartmentRef.current = new Compartment();
  const wordWrapRef = useRef(effectiveWordWrap);
  wordWrapRef.current = effectiveWordWrap;

  const wantsPresence = presence !== undefined;

  useEffect(() => {
    if (!containerRef.current) return;

    const isDark = editorSettings.theme === 'auto'
      ? theme !== 'light'
      : editorSettings.theme === 'oneDark';

    const extensions: Extension[] = [
      highlightSpecialChars(),
      history(),
      drawSelection(),
      indentOnInput(),
      syntaxHighlighting(defaultHighlightStyle, { fallback: true }),

      ...codeAssistExtensions({
        getSettings: () => codeAssistRef.current,
        getLanguage: () => languageRef.current,
        onUnavailable: (reason) => {
          if (unavailableToldRef.current) return;
          unavailableToldRef.current = true;
          useToastStore.getState().addToast('info', `AI suggestions are off: ${reason}`);
        },
      }),

      rectangularSelection(),
      crosshairCursor(),
      highlightSelectionMatches(),
      lintGutter(),

      ...(editorSettings.lineNumbers ? [lineNumbers(), highlightActiveLineGutter()] : []),
      ...(editorSettings.highlightActiveLine ? [highlightActiveLine()] : []),
      ...(editorSettings.bracketMatching ? [bracketMatching()] : []),
      ...(editorSettings.autoCloseBrackets ? [closeBrackets()] : []),
      ...(editorSettings.folding ? [foldGutter({
        markerDOM: (open) => {
          const el = document.createElement('span');
          el.className = `cm-fold-marker ${open ? 'cm-fold-open' : 'cm-fold-closed'}`;
          el.textContent = open ? '\u25BE' : '\u25B8';
          return el;
        },
      })] : []),
      ...(editorSettings.rainbowBrackets ? [rainbowBracketsExtension()] : []),
      ...(editorSettings.indentGuides ? [indentGuidesExtension(editorSettings.tabSize)] : []),
      ...(editorSettings.renderWhitespace !== 'none'
        ? [whitespaceExtension(editorSettings.renderWhitespace)]
        : []),

      keymap.of([
        ...(editorSettings.autoCloseBrackets ? closeBracketsKeymap : []),
        ...defaultKeymap,
        ...searchKeymap,
        ...historyKeymap,
        ...(editorSettings.folding ? foldKeymap : []),
        ...completionKeymap,
        ...lintKeymap,
        indentWithTab,
        {
          key: 'Mod-s',
          run: () => {
            onSaveRef.current?.();
            return true;
          },
        },
        {
          key: 'Mod-f',
          run: (view) => {
            openSearchPanel(view);
            return true;
          },
        },
        ...(editorSettings.folding ? [
          { key: 'Ctrl-Shift-[', run: (view: EditorView) => { foldAll(view); return true; } },
          { key: 'Ctrl-Shift-]', run: (view: EditorView) => { unfoldAll(view); return true; } },
        ] : []),
      ]),

      langCompartmentRef.current!.of(
        loadedLangRef.current?.lang === language ? loadedLangRef.current.ext : []
      ),

      isDark ? oneDark : zenithLight,
      editorFontTheme(editorSettings),

      automationEditorUpdates,
      EditorView.updateListener.of(update => {
        if (update.docChanged && !update.transactions.some(tr => tr.annotation(diskSync))) {
          onChangeRef.current?.(update.state.doc.toString());
        }
        if (update.selectionSet || update.docChanged) {
          const pos = update.state.selection.main.head;
          const line = update.state.doc.lineAt(pos);
          onCursorRef.current?.(line.number, pos - line.from + 1);
        }
      }),

      ...(wantsPresence ? [presenceExtension, Prec.high(EditorView.theme({
        '.cm-content': { paddingTop: '28px' },
      }))] : []),

      EditorState.readOnly.of(readOnly),

      EditorState.tabSize.of(editorSettings.tabSize),
    ];

    extensions.push(wrapCompartmentRef.current!.of(wordWrapRef.current ? EditorView.lineWrapping : []));

    const state = EditorState.create({
      doc: content,
      extensions,
    });

    const view = new EditorView({
      state,
      parent: containerRef.current,
    });

    viewRef.current = view;
    const unregisterAutomation=automationPath ? registerAutomationEditor(automationPath,view) : undefined;
    setViewGeneration(g => g + 1);

    return () => {
      unregisterAutomation?.();
      view.destroy();
      viewRef.current = null;
    };
  }, [readOnly, theme, editorSettings, codeAssist.autocomplete, codeAssist.automatic, wantsPresence, automationPath]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: wrapCompartmentRef.current!.reconfigure(effectiveWordWrap ? EditorView.lineWrapping : []) });
  }, [effectiveWordWrap, viewGeneration]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;

    const compartment = langCompartmentRef.current!;
    const token = ++langTokenRef.current;

    if (loadedLangRef.current?.lang === language) return;

    let cancelled = false;
    void (async () => {
      const ext = await loadLanguageExtension(language);
      if (cancelled) return;
      if (token !== langTokenRef.current) return;
      loadedLangRef.current = { lang: language, ext };
      const live = viewRef.current;
      if (!live || live !== view) return;
      live.dispatch({ effects: compartment.reconfigure(ext) });
    })();

    return () => { cancelled = true; };
  }, [language, viewGeneration]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const currentContent = view.state.doc.toString();
    const nextContent = content.replace(/\r\n?/g, '\n');
    if (currentContent === nextContent) return;
    const edit = minimalReplace(currentContent, nextContent);
    if (!edit) return;
    view.dispatch({ changes: edit, annotations: diskSync.of(true) });
  }, [content]);

  const sentMarkersRef = useRef<readonly EditorMarker[] | null>(null);
  const sentGenRef = useRef(viewGeneration);
  const revealSeenRef = useRef(new Map<string, number>());
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !wantsPresence) return;
    const next = presence ?? NO_MARKERS;
    const rebuilt = sentGenRef.current !== viewGeneration;
    sentGenRef.current = viewGeneration;
    if (!rebuilt && sentMarkersRef.current && sameMarkers(sentMarkersRef.current, next)) return;
    sentMarkersRef.current = next;
    const effects: StateEffect<unknown>[] = [setPresenceMarkers.of(next)];
    const span = revealFor(next, view.state.doc.length, revealSeenRef.current);
    if (span) {
      revealSeenRef.current.set(span.key, span.at);
      const still = quietMotion();
      if (!still) effects.push(startReveal.of({ ...span, front: span.from, startedAt: performance.now() }));
      if (span.follow) effects.push(followPosition.of(still ? span.to : span.from));
    }
    view.dispatch({ effects });
  }, [presence, wantsPresence, viewGeneration]);

  const followMarker = presence?.find((m) => m.focused);
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (revealPos === null || revealPos === undefined) {
      view.dispatch({ effects: followPosition.of(null) });
      return;
    }
    if (view.state.field(revealField, false)?.follow) return;
    const len = view.state.doc.length;
    const pos = revealPos < 0 ? 0 : revealPos > len ? len : revealPos;
    view.dispatch({ effects: wantsPresence ? followPosition.of(pos) : EditorView.scrollIntoView(pos, { y: 'nearest', x: 'nearest', xMargin: 48 }) });
  }, [revealPos, followMarker?.key, followMarker?.at, viewGeneration]);

  return <div ref={containerRef} className="code-editor-container" />;
};
