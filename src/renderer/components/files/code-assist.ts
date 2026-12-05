import { EditorView, Decoration, WidgetType, keymap, ViewPlugin } from '@codemirror/view';
import type { DecorationSet, ViewUpdate } from '@codemirror/view';
import { StateEffect, StateField, Prec } from '@codemirror/state';
import type { Extension } from '@codemirror/state';
import {
  autocompletion, startCompletion, completionStatus,
} from '@codemirror/autocomplete';
import type { Completion, CompletionContext, CompletionResult } from '@codemirror/autocomplete';
import type { CodeAssistSettings } from '../../../shared/types';


const LANGUAGE_WORDS: Record<string, Array<[string, string]>> = {
  cpp: [
    ['#include', 'preprocessor'], ['std::cout', 'ostream'], ['std::cin', 'istream'],
    ['std::cerr', 'ostream'], ['std::endl', 'manipulator'], ['std::string', 'class'],
    ['std::vector', 'class'], ['std::map', 'class'], ['std::pair', 'class'],
    ['printf', 'function'], ['sizeof', 'operator'], ['nullptr', 'literal'],
    ['int', 'type'], ['char', 'type'], ['bool', 'type'], ['float', 'type'], ['double', 'type'],
    ['void', 'type'], ['auto', 'type'], ['const', 'keyword'], ['constexpr', 'keyword'],
    ['class', 'keyword'], ['struct', 'keyword'], ['template', 'keyword'], ['typename', 'keyword'],
    ['namespace', 'keyword'], ['using', 'keyword'], ['return', 'keyword'], ['if', 'keyword'],
    ['else', 'keyword'], ['for', 'keyword'], ['while', 'keyword'], ['switch', 'keyword'],
    ['case', 'keyword'], ['break', 'keyword'], ['continue', 'keyword'], ['public', 'keyword'],
    ['private', 'keyword'], ['protected', 'keyword'], ['virtual', 'keyword'], ['static', 'keyword'],
  ],
  c: [
    ['#include', 'preprocessor'], ['printf', 'function'], ['scanf', 'function'],
    ['malloc', 'function'], ['free', 'function'], ['sizeof', 'operator'], ['NULL', 'literal'],
    ['int', 'type'], ['char', 'type'], ['float', 'type'], ['double', 'type'], ['void', 'type'],
    ['struct', 'keyword'], ['typedef', 'keyword'], ['const', 'keyword'], ['static', 'keyword'],
    ['return', 'keyword'], ['if', 'keyword'], ['else', 'keyword'], ['for', 'keyword'],
    ['while', 'keyword'], ['switch', 'keyword'], ['case', 'keyword'], ['break', 'keyword'],
  ],
  javascript: [
    ['console.log', 'function'], ['console.error', 'function'], ['JSON.stringify', 'function'],
    ['JSON.parse', 'function'], ['Promise', 'class'], ['Array', 'class'], ['Object', 'class'],
    ['setTimeout', 'function'], ['setInterval', 'function'], ['fetch', 'function'],
    ['const', 'keyword'], ['let', 'keyword'], ['var', 'keyword'], ['function', 'keyword'],
    ['return', 'keyword'], ['async', 'keyword'], ['await', 'keyword'], ['class', 'keyword'],
    ['extends', 'keyword'], ['import', 'keyword'], ['export', 'keyword'], ['default', 'keyword'],
    ['if', 'keyword'], ['else', 'keyword'], ['for', 'keyword'], ['while', 'keyword'],
    ['try', 'keyword'], ['catch', 'keyword'], ['finally', 'keyword'], ['throw', 'keyword'],
  ],
  typescript: [
    ['console.log', 'function'], ['interface', 'keyword'], ['type', 'keyword'],
    ['enum', 'keyword'], ['implements', 'keyword'], ['readonly', 'keyword'],
    ['string', 'type'], ['number', 'type'], ['boolean', 'type'], ['unknown', 'type'],
    ['never', 'type'], ['Record', 'type'], ['Partial', 'type'], ['Promise', 'class'],
    ['const', 'keyword'], ['let', 'keyword'], ['function', 'keyword'], ['return', 'keyword'],
    ['async', 'keyword'], ['await', 'keyword'], ['class', 'keyword'], ['import', 'keyword'],
    ['export', 'keyword'], ['if', 'keyword'], ['else', 'keyword'], ['for', 'keyword'],
    ['while', 'keyword'], ['try', 'keyword'], ['catch', 'keyword'],
  ],
  python: [
    ['print', 'function'], ['len', 'function'], ['range', 'function'], ['open', 'function'],
    ['enumerate', 'function'], ['isinstance', 'function'], ['str', 'type'], ['int', 'type'],
    ['float', 'type'], ['bool', 'type'], ['list', 'type'], ['dict', 'type'], ['set', 'type'],
    ['def', 'keyword'], ['class', 'keyword'], ['return', 'keyword'], ['import', 'keyword'],
    ['from', 'keyword'], ['if', 'keyword'], ['elif', 'keyword'], ['else', 'keyword'],
    ['for', 'keyword'], ['while', 'keyword'], ['try', 'keyword'], ['except', 'keyword'],
    ['finally', 'keyword'], ['with', 'keyword'], ['lambda', 'keyword'], ['yield', 'keyword'],
    ['async', 'keyword'], ['await', 'keyword'], ['None', 'literal'], ['True', 'literal'],
    ['False', 'literal'],
  ],
};

const CPP_STD_MEMBERS: Array<[string, string]> = [
  ['cout', 'ostream'], ['cin', 'istream'], ['cerr', 'ostream'], ['clog', 'ostream'],
  ['endl', 'manipulator'], ['string', 'class'], ['vector', 'class'], ['array', 'class'],
  ['map', 'class'], ['unordered_map', 'class'], ['set', 'class'], ['pair', 'class'],
  ['sort', 'algorithm'], ['find', 'algorithm'], ['move', 'utility'], ['swap', 'utility'],
  ['to_string', 'function'], ['stoi', 'function'], ['make_unique', 'memory'],
  ['make_shared', 'memory'], ['unique_ptr', 'class'], ['shared_ptr', 'class'],
];

function documentWords(text: string, exclude: string): Completion[] {
  const seen = new Set<string>();
  const out: Completion[] = [];
  const re = /[A-Za-z_][A-Za-z0-9_]{2,}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const word = m[0];
    if (word === exclude || seen.has(word)) continue;
    seen.add(word);
    out.push({ label: word, type: 'variable', detail: 'in this file', boost: -20 });
    if (out.length >= 400) break;
  }
  return out;
}

export function localCompletionSource(language: string) {
  return (context: CompletionContext): CompletionResult | null => {
    const doc = context.state.doc.toString();

    const beforeCursor = context.state.sliceDoc(Math.max(0, context.pos - 60), context.pos);
    const scoped = /(?:^|[^A-Za-z0-9_])std::([A-Za-z0-9_]*)$/.exec(beforeCursor);
    if (scoped && (language === 'cpp' || language === 'c')) {
      return {
        from: context.pos - scoped[1].length,
        options: CPP_STD_MEMBERS.map(([label, detail]) => ({ label, detail, type: 'property' })),
        validFor: /^[A-Za-z0-9_]*$/,
      };
    }

    const word = context.matchBefore(/[A-Za-z_#][A-Za-z0-9_]*/);
    if (!word || (word.from === word.to && !context.explicit)) return null;

    const language_ = LANGUAGE_WORDS[language] ?? [];
    const options: Completion[] = [
      ...language_.map(([label, detail]) => ({
        label,
        detail,
        type: detail === 'keyword' ? 'keyword' : detail === 'type' ? 'type' : 'function',
      })),
      ...documentWords(doc, word.text),
    ];

    return { from: word.from, options, validFor: /^[A-Za-z0-9_#]*$/ };
  };
}


interface Ghost {
  from: number;
  text: string;
}

const setGhost = StateEffect.define<Ghost | null>();

const ghostField = StateField.define<Ghost | null>({
  create: () => null,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setGhost)) return e.value;
    if (tr.docChanged) return null;
    if (value && tr.selection && tr.selection.main.head !== value.from) return null;
    return value;
  },
});

class GhostWidget extends WidgetType {
  constructor(readonly text: string) { super(); }

  eq(other: GhostWidget) { return other.text === this.text; }

  toDOM() {
    const wrap = document.createElement('span');
    wrap.className = 'cm-ghost-text';
    const lines = this.text.split('\n');
    wrap.textContent = lines[0];
    for (const line of lines.slice(1)) {
      wrap.appendChild(document.createElement('br'));
      wrap.appendChild(document.createTextNode(line));
    }
    return wrap;
  }

  ignoreEvent() { return true; }
}

const ghostDecorations = EditorView.decorations.compute([ghostField], (state) => {
  const ghost = state.field(ghostField);
  if (!ghost) return Decoration.none;
  return Decoration.set([
    Decoration.widget({ widget: new GhostWidget(ghost.text), side: 1 }).range(ghost.from),
  ]);
});

export function hasGhost(view: EditorView): boolean {
  return view.state.field(ghostField, false) != null;
}

export function acceptGhost(view: EditorView): boolean {
  const ghost = view.state.field(ghostField, false);
  if (!ghost) return false;
  view.dispatch({
    changes: { from: ghost.from, insert: ghost.text },
    selection: { anchor: ghost.from + ghost.text.length },
    effects: setGhost.of(null),
  });
  return true;
}

export function dismissGhost(view: EditorView): boolean {
  if (!view.state.field(ghostField, false)) return false;
  view.dispatch({ effects: setGhost.of(null) });
  return true;
}

function ghostRequester(
  getSettings: () => CodeAssistSettings,
  getLanguage: () => string,
  onUnavailable: (reason: string) => void,
): Extension {
  return ViewPlugin.fromClass(class {
    timer: number | null = null;
    seq = 0;

    constructor(readonly view: EditorView) {}

    update(update: ViewUpdate) {
      if (!update.docChanged) return;
      const s = getSettings();
      if (!s.aiSuggestions || !s.inlineSuggestions || !s.automatic) return;
      this.schedule();
    }

    schedule() {
      if (this.timer !== null) window.clearTimeout(this.timer);
      this.timer = window.setTimeout(() => { void this.ask(); }, 450);
    }

    async ask() {
      const s = getSettings();
      if (!s.aiSuggestions || !s.inlineSuggestions) return;

      const view = this.view;
      const pos = view.state.selection.main.head;
      if (!view.state.selection.main.empty) return;
      const after = view.state.sliceDoc(pos, Math.min(pos + 1, view.state.doc.length));
      if (/[A-Za-z0-9_]/.test(after)) return;

      const mine = ++this.seq;
      const prefix = view.state.sliceDoc(Math.max(0, pos - 6000), pos);
      const suffix = view.state.sliceDoc(pos, Math.min(view.state.doc.length, pos + 1500));
      if (!prefix.trim()) return;

      let result;
      try {
        result = await window.spalestudio.aiCompleteCode?.({
          prefix, suffix, language: getLanguage(), mode: s.mode,
        });
      } catch {
        return;
      }

      if (mine !== this.seq || view.state.selection.main.head !== pos) return;

      if (!result) return;
      if (!result.ok) {
        if (result.unavailable) onUnavailable(result.reason);
        return;
      }
      const text = result.text;
      if (!text.trim()) return;
      view.dispatch({ effects: setGhost.of({ from: pos, text }) });
    }

    destroy() {
      if (this.timer !== null) window.clearTimeout(this.timer);
      this.seq++;
    }
  });
}

export function codeAssistExtensions(opts: {
  getSettings: () => CodeAssistSettings;
  getLanguage: () => string;
  onUnavailable: (reason: string) => void;
}): Extension[] {
  const { getSettings, getLanguage, onUnavailable } = opts;

  return [
    ghostField,
    ghostDecorations,
    ghostRequester(getSettings, getLanguage, onUnavailable),

    autocompletion({
      override: [(ctx) => (getSettings().autocomplete ? localCompletionSource(getLanguage())(ctx) : null)],
      activateOnTyping: getSettings().automatic,
      defaultKeymap: false,
      icons: true,
      maxRenderedOptions: 60,
    }),

    Prec.highest(keymap.of([
      {
        key: 'Tab',
        run: (view) => (completionStatus(view.state) === 'active' ? false : acceptGhost(view)),
      },
      {
        key: 'Escape',
        run: (view) => dismissGhost(view),
      },
      {
        key: 'Mod-Space',
        run: (view) => { startCompletion(view); return true; },
      },
    ])),

    EditorView.theme({
      '.cm-ghost-text': {
        opacity: '0.42',
        color: 'var(--text-secondary)',
        pointerEvents: 'none',
        userSelect: 'none',
      },
    }),
  ];
}
