import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';

const CONTEXTS = JSON.parse(fs.readFileSync(new URL('./contexts.json', import.meta.url), 'utf8'));

export const NAMES = Object.freeze({
  text: '__i18nText',
  node: '__i18nNode',
  value: '__i18nValue',
  pattern: '__i18nPattern',
  use: '__i18nUse',
  version: '__i18nVersion',
  locale: '__i18nLocale',
});

const TEXT_ATTRIBUTES = new Set([
  'title', 'placeholder', 'alt', 'aria-label', 'aria-description', 'aria-roledescription', 'aria-valuetext', 'data-tooltip', 'data-tip',
]);
const COMPONENT_TEXT_ATTRIBUTE = /^(ariaLabel|aria-label|alt|blurb|caption|confirmLabel|cancelLabel|desc|description|detail|empty|emptyText|heading|help|hint|label|legend|message|note|openLabel|deleteTitle|panelDetail|panelTitle|placeholder|predicate|sub|subtitle|summary|tagline|text|title|tooltip|actionLabel|emptyLabel|emptyHint|footer|header|intro|lead|kicker|eyebrow|subhead|primary|secondary|why|what|says|body|copy|warning|notice|unit|suffix|prefix)$|(Label|Title|Hint|Text|Message|Placeholder|Tooltip|Description|Note|Heading)$/;
const CODE_TAGS = new Set(['code', 'pre', 'samp', 'style', 'script']);
const INLINE_TAGS = new Set(['b', 'strong', 'em', 'i', 'u', 'a', 'code', 'kbd', 'span', 'small', 'mark', 'sub', 'sup', 'abbr', 'time', 'samp', 'var', 'input', 'select', 'q', 'cite', 'svg', 'img', 'button', 's', 'del', 'ins', 'bdi', 'wbr']);
const EDGE_TAGS = new Set(['b', 'strong', 'em', 'code', 'kbd', 'mark', 'u', 'a', 'q', 'time']);
const SINKS = new Set(['addToast', 'toast', 'showToast', 'showFlash', 'showConfirmDialog', 'showInputDialog', 'showMessageDialog', 'nativeNotify', 'nativeNotifyUnlessMuted', 'setWindowTitle', 'confirmChatDeletion', 'alert', 'confirm', 'prompt', 'confirmDialog', 'inputDialog']);
const SINK_SKIP = /^[a-z][a-z-]*$/;
const ICON_LEAF = /icon|glyph|chevron|avatar|spinner|badge|^dot$|arrow|caret|logo|svg|node|element|^render/i;
const RAW_LEAF = /^(type|kind|level|variant|severity|tone|name|displayName|userName|username|path|paths|cwd|dir|folder|file|files|filename|fileName|filePath|url|href|email|branch|id|key|content|value|command|cmd|query|input|draft|prompt|snippet|line|lines|output|stdout|stderr|children|login|host|hostname|address|port|user|sha|hash|version|model|font|fontFamily|shell|project|projectName|workspaceName|threadTitle|children|src|code|icon|avatar|glyph|initials|letters|emoji|chevron|rows|cols|index|length|size|count|total|x|y|width|height)$|(Path|Name|Url|Id|Email|Dir|Icon|Count|Size|Index|Node|Element)$/;
const PATTERN_LEAF = /(error|err|reason|notice|warning|problem|failure|status|detail|hint|message|msg|summary|note|label|caption|subtitle|sub|meta|ago|when|age|progress|phase|state|blurb|description|desc|tooltip|stage|says|sentence|explain|why|words|facts|banner|announcement|lead|headline|tagline|help)/i;
const NAMED_TEXT = [
  [/notes[\\/](NoteEditorPanel|NotesBrowserPanel)\.tsx$/, /^t\.name$/],
  [/notes[\\/]StudyTimerPanel\.tsx$/, /^(p\.name|name)$/],
  [/workspace[\\/]WorkspaceSetupWizard\.tsx$/, /^p\.name$/],
  [/modals[\\/]SetupWizard\.tsx$/, /^[a-z]+\.name$/],
  [/addons[\\/]AddonsPage\.tsx$/, /^(item\.name|name)$/],
  [/skills[\\/]SkillsPage\.tsx$/, /^name$/],
  [/(routines|bots)[\\/][A-Za-z]+\.tsx$|workspace[\\/]RemoteStudio\.tsx$/, /(^|\.|\)|\b)(bud|character|member|b|selectedBud)?(\([^)]*\))?\.line$/],
  [/android[\\/]BuildConfigModal\.tsx$/, /^(preset|p|c|config|profile)\.name$/],
];
const SKIP_CALLS = /^(map|filter|flatMap|slice|reduce|render[A-Z].*|createPortal|renderMarkdown|t|useT|require|cloneElement)$/;
const LOCALE_METHODS = new Set(['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString']);
const LOCALE_CLASSES = new Set(['DateTimeFormat', 'NumberFormat', 'RelativeTimeFormat', 'ListFormat']);
const PLURAL_SUFFIX = /^(s|es|ies|y|d|ed|ing)$/;

const ENTITIES = Object.fromEntries(Object.entries({"amp":38,"lt":60,"gt":62,"quot":34,"apos":39,"nbsp":160,"mdash":8212,"ndash":8211,"hellip":8230,"middot":183,"bull":8226,"rarr":8594,"larr":8592,"uarr":8593,"darr":8595,"times":215,"copy":169,"reg":174,"trade":8482,"laquo":171,"raquo":187,"ldquo":8220,"rdquo":8221,"lsquo":8216,"rsquo":8217,"ensp":8194,"emsp":8195,"thinsp":8201,"zwj":8205,"zwnj":8204,"shy":173,"deg":176,"plusmn":177,"infin":8734,"ne":8800,"le":8804,"ge":8805,"crarr":8629,"sect":167,"para":182,"rsaquo":8250,"lsaquo":8249,"euro":8364,"minus":8722,"harr":8596}).map(([name, point]) => [name, String.fromCodePoint(point)]));
const DEFINED_TEXT = /^(label|title|hint|tooltip|description|desc|placeholder|confirmLabel|heading|subtitle|caption|sub|detail|note|summary|blurb|ariaLabel|what)$/;
const DEFINED_VARIABLE = /^(label|title|hint|tooltip|description|desc|placeholder|heading|subtitle|caption|sub|detail|note|summary|blurb|what|words|sentence|headline|lead|status|says|meta|tip|copy)$|(Label|Title|Hint|Tooltip|Text|Description|Placeholder|Heading|Caption|Note|Summary|Words|Sentence|Headline|Status|Tip|Meta)$/;
const DEFINED_FILES = /[\\/]src[\\/]renderer[\\/](?:(?:components|hooks|feedback|stores)[\\/]|(?:App|FloatingApp|DesktopBootstrap)\.tsx$)/;
const LINE_SEPARATOR = String.fromCharCode(0x2028);
const PARAGRAPH_SEPARATOR = String.fromCharCode(0x2029);

export function decodeEntities(text) {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[A-Za-z][A-Za-z0-9]*);/g, (whole, body) => {
    if (body[0] === '#') return String.fromCodePoint(body[1] === 'x' ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10));
    if (Object.hasOwn(ENTITIES, body)) return ENTITIES[body];
    throw new Error(`Unknown JSX entity ${whole}`);
  });
}

export function cookJsxText(raw) {
  const lines = raw.split(/\r\n|\n|\r/);
  let last = -1;
  for (let i = 0; i < lines.length; i += 1) if (/[^ \t]/.test(lines[i])) last = i;
  let out = '';
  for (let i = 0; i < lines.length; i += 1) {
    let line = lines[i].replace(/\t/g, ' ');
    if (i > 0) line = line.replace(/^ +/, '');
    if (i < lines.length - 1) line = line.replace(/ +$/, '');
    if (!line) continue;
    out += i === last ? line : `${line} `;
  }
  return decodeEntities(out);
}

export function translatable(text) {
  const bare = text.replace(/\{\d+\}/g, ' ').trim();
  if (!/[A-Za-z]{2,}/.test(bare)) return false;
  if (PLURAL_SUFFIX.test(bare)) return false;
  if (/^(https?|file|mailto|data|blob|ws|wss):/i.test(bare) && !/\s/.test(bare)) return false;
  if (/^(Ctrl|Alt|Shift|Cmd|Meta|Win|Enter|Esc|Tab)([+ ](Ctrl|Alt|Shift|Cmd|Meta|Win|Enter|Esc|Tab|[A-Z0-9`,.\-=/\\[\]]|F\d+|Space|Up|Down|Left|Right|Backspace|Delete))*$/.test(bare)) return false;
  if (!/\s/.test(bare) && /[_/\\#@=<>{}$]|::|\.\w|\w\.\w|^--|^\.|\(\)/.test(bare)) return false;
  if (/^(var|calc|rgba?|hsla?|url|translate|rotate|scale|linear-gradient)\(/.test(bare)) return false;
  return true;
}

const unwrap = (node) => {
  let n = node;
  while (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isNonNullExpression(n) || ts.isSatisfiesExpression?.(n) || ts.isTypeAssertionExpression?.(n)) n = n.expression;
  return n;
};

const isString = (n) => ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n);

function tagName(node) {
  if (ts.isJsxElement(node)) return node.openingElement.tagName.getText();
  if (ts.isJsxSelfClosingElement(node)) return node.tagName.getText();
  return '';
}

const isHost = (name) => /^[a-z]/.test(name) && !name.includes('.');

function leafName(node) {
  const n = unwrap(node);
  if (ts.isIdentifier(n)) return n.text;
  if (ts.isPropertyAccessExpression(n)) return n.name.text;
  if (ts.isElementAccessExpression(n)) return leafName(n.expression);
  if (ts.isCallExpression(n)) return leafName(n.expression);
  return '';
}

function containsJsx(node) {
  let found = false;
  (function visit(n) {
    if (found) return;
    if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxFragment(n)) { found = true; return; }
    ts.forEachChild(n, visit);
  })(node);
  return found;
}

function calleeName(call) {
  const e = unwrap(call.expression);
  if (ts.isIdentifier(e)) return e.text;
  if (ts.isPropertyAccessExpression(e)) return e.name.text;
  return '';
}

function flattenConcat(node) {
  const n = unwrap(node);
  if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const hasString = (x) => {
      const u = unwrap(x);
      if (isString(u) || ts.isTemplateExpression(u)) return true;
      return ts.isBinaryExpression(u) && u.operatorToken.kind === ts.SyntaxKind.PlusToken && (hasString(u.left) || hasString(u.right));
    };
    if (!hasString(n)) return [node];
    const left = hasString(n.left) && !ts.isParenthesizedExpression(n.left) ? flattenConcat(n.left) : [n.left];
    return [...left, n.right];
  }
  return [node];
}

function componentOf(fn) {
  if (ts.isFunctionDeclaration(fn)) {
    if (fn.name) return fn.name.text;
    return fn.modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword) ? 'Default' : '';
  }
  if (!ts.isArrowFunction(fn) && !ts.isFunctionExpression(fn)) return '';
  let p = fn.parent;
  if (ts.isFunctionExpression(fn) && fn.name && /^[A-Z]/.test(fn.name.text)) return fn.name.text;
  while (p && (ts.isParenthesizedExpression(p) || ts.isAsExpression(p) || (ts.isCallExpression(p) && /^(memo|forwardRef)$/.test(calleeName(p))))) p = p.parent;
  if (p && ts.isVariableDeclaration(p) && ts.isIdentifier(p.name)) return p.name.text;
  if (p && ts.isExportAssignment(p)) return 'Default';
  return '';
}

const looksLikeComponent = (name) => /^[A-Z]/.test(name) && !/^[A-Z0-9_]{2,}$/.test(name);

export function parse(fileName, code) {
  return ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest, true, fileName.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
}

export function analyse(fileName, code, options = {}) {
  const sf = options.sourceFile ?? parse(fileName, code);
  const edits = [];
  const messages = [];
  const consumed = new Set();
  const used = new Set();
  const componentMarks = new Set();
  const memoCalls = new Map();
  let depthCounter = 0;

  const q = (text) => JSON.stringify(text).split(LINE_SEPARATOR).join('').split(PARAGRAPH_SEPARATOR).join('');
  const replace = (start, end, text) => edits.push({ type: 'replace', start, end, text });
  const open = (pos, text, rank) => edits.push({ type: 'open', start: pos, end: pos, text, rank });
  const close = (pos, text, rank) => edits.push({ type: 'close', start: pos, end: pos, text, rank });

  const mark = (node) => {
    for (let p = node.parent; p; p = p.parent) {
      if (ts.isCallExpression(p)) {
        const callee = calleeName(p);
        if ((callee === 'useMemo' || callee === 'useCallback') && p.arguments.length === 2 && ts.isArrayLiteralExpression(unwrap(p.arguments[1]))) {
          const jsx = ts.isJsxElement(node) || !!closestJsx(node, p);
          if (callee === 'useMemo' || jsx) memoCalls.set(p, unwrap(p.arguments[1]));
        }
      }
      if (ts.isFunctionLike(p) && looksLikeComponent(componentOf(p)) && p.body) { if (fileName.endsWith('x')) componentMarks.add(p); return; }
    }
  };

  function closestJsx(node, stop) {
    for (let p = node.parent; p && p !== stop; p = p.parent) {
      if (ts.isJsxElement(p) || ts.isJsxFragment(p) || ts.isJsxSelfClosingElement(p)) return p;
      if (ts.isFunctionLike(p)) continue;
    }
    return null;
  }

  const keyed = (text) => {
    const uses = CONTEXTS[text];
    const found = uses && Object.entries(uses).find(([, files]) => files.includes(path.basename(fileName)));
    return found ? `${text}##${found[0]}` : text;
  };
  const record = (text, node, kind, context) => {
    messages.push({ text: keyed(text), kind, context, line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1 });
  };

  function wrapLeaf(node) {
    const u = unwrap(node);
    if (ts.isJsxElement(u) || ts.isJsxSelfClosingElement(u) || ts.isJsxFragment(u)) return;
    if (ts.isNumericLiteral(u) || ts.isArrowFunction(u) || ts.isFunctionExpression(u) || ts.isArrayLiteralExpression(u) || ts.isObjectLiteralExpression(u)) return;
    if (u.kind === ts.SyntaxKind.TrueKeyword || u.kind === ts.SyntaxKind.FalseKeyword || u.kind === ts.SyntaxKind.NullKeyword) return;
    if (ts.isPrefixUnaryExpression(u) || ts.isPostfixUnaryExpression(u) || ts.isBinaryExpression(u) || ts.isTypeOfExpression(u) || ts.isVoidExpression?.(u)) return;
    if (ts.isIdentifier(u) && (u.text === 'undefined' || u.text === 'children')) return;
    if (ts.isAwaitExpression(u) || ts.isYieldExpression?.(u)) return;
    const name = leafName(u);
    if (ts.isCallExpression(u)) {
      if (SKIP_CALLS.test(name)) return;
      const rank = depthCounter += 1;
      used.add(NAMES.pattern);
      mark(node);
      open(node.getStart(sf), `${NAMES.pattern}(`, rank);
      close(node.getEnd(), ')', rank);
      return;
    }
    const named = (name === 'name' || name === 'line') && NAMED_TEXT.some(([file, leaf]) => file.test(fileName) && leaf.test(u.getText(sf)));
    if (!name || (RAW_LEAF.test(name) && !named)) return;
    const helper = PATTERN_LEAF.test(name) ? NAMES.pattern : NAMES.value;
    const rank = depthCounter += 1;
    used.add(helper);
    mark(node);
    open(node.getStart(sf), `${helper}(`, rank);
    close(node.getEnd(), ')', rank);
  }

  function emitTemplate(node, strings, args, kind, context, leaf) {
    let message = strings[0];
    args.forEach((_arg, i) => { message += `{${i}}${strings[i + 1]}`; });
    const trimmed = message.trim();
    if (!translatable(trimmed)) return false;
    const lead = message.slice(0, message.indexOf(trimmed));
    const tail = message.slice(lead.length + trimmed.length);
    consumed.add(node);
    record(trimmed, node, kind, context);
    used.add(NAMES.text);
    mark(node);
    const begin = `${lead || tail ? '(' : ''}${lead ? `${q(lead)} + ` : ''}${NAMES.text}(${q(trimmed)}, `;
    const finish = `)${tail ? ` + ${q(tail)}` : ''}${lead || tail ? ')' : ''}`;
    let cursor = node.getStart(sf);
    args.forEach((arg, i) => {
      replace(cursor, arg.getStart(sf), i === 0 ? begin : ', ');
      rewrite(arg, kind, context, leaf);
      cursor = arg.getEnd();
    });
    replace(cursor, node.getEnd(), finish);
    return true;
  }

  function rewrite(node, kind, context, leaf) {
    const n = unwrap(node);
    if (isString(n)) {
      if (translatable(n.text) && !consumed.has(n) && !(context.endsWith('()') && SINK_SKIP.test(n.text))) {
        consumed.add(n);
        const trimmed = n.text.trim();
        const lead = n.text.slice(0, n.text.indexOf(trimmed));
        const tail = n.text.slice(lead.length + trimmed.length);
        record(trimmed, n, kind, context);
        used.add(NAMES.text);
        mark(n);
        const call = `${NAMES.text}(${q(keyed(trimmed))})`;
        const full = lead || tail ? `(${lead ? `${q(lead)} + ` : ''}${call}${tail ? ` + ${q(tail)}` : ''})` : call;
        replace(n.getStart(sf), n.getEnd(), full);
      }
      return;
    }
    if (ts.isTemplateExpression(n)) {
      if (!consumed.has(n)) {
        const strings = [n.head.text, ...n.templateSpans.map((s) => s.literal.text)];
        const args = n.templateSpans.map((s) => s.expression);
        if (emitTemplate(n, strings, args, kind, context, true)) return;
        consumed.add(n);
        args.forEach((arg) => rewrite(arg, kind, context, leaf));
      }
      return;
    }
    if (ts.isConditionalExpression(n)) {
      rewrite(n.whenTrue, kind, context, leaf);
      rewrite(n.whenFalse, kind, context, leaf);
      return;
    }
    if (ts.isBinaryExpression(n)) {
      const op = n.operatorToken.kind;
      if (op === ts.SyntaxKind.AmpersandAmpersandToken) { rewrite(n.right, kind, context, leaf); return; }
      if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) {
        rewrite(n.left, kind, context, leaf);
        rewrite(n.right, kind, context, leaf);
        return;
      }
      if (op === ts.SyntaxKind.CommaToken) { rewrite(n.right, kind, context, leaf); return; }
      if (op === ts.SyntaxKind.PlusToken) {
        const parts = flattenConcat(n);
        if (parts.length === 1 && leaf && !/^[-\d.\s+]+$/.test(n.getText(sf))) {
          const rank = depthCounter += 1;
          used.add(NAMES.pattern);
          mark(node);
          open(node.getStart(sf), `${NAMES.pattern}(`, rank);
          close(node.getEnd(), ')', rank);
          return;
        }
        if (parts.length > 1) {
          const strings = [''];
          const args = [];
          for (const part of parts) {
            const u = unwrap(part);
            if (isString(u)) strings[strings.length - 1] += u.text;
            else if (ts.isTemplateExpression(u)) {
              strings[strings.length - 1] += u.head.text;
              for (const span of u.templateSpans) { args.push(span.expression); strings.push(span.literal.text); }
            } else { args.push(part); strings.push(''); }
          }
          if (args.length === 0) {
            const whole = strings[0].trim();
            if (whole === strings[0] && translatable(whole)) {
              parts.forEach((p) => consumed.add(unwrap(p)));
              consumed.add(n);
              record(whole, n, kind, context);
              used.add(NAMES.text);
              mark(n);
              replace(n.getStart(sf), n.getEnd(), `${NAMES.text}(${q(whole)})`);
            }
            return;
          }
          if (translatable(strings.map((s, i) => s + (i < args.length ? `{${i}}` : '')).join(''))) {
            parts.forEach((p) => { const u = unwrap(p); if (isString(u) || ts.isTemplateExpression(u)) consumed.add(u); });
            emitTemplate(n, strings, args, kind, context, true);
            return;
          }
        }
      }
      return;
    }
    if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) || ts.isJsxFragment(n)) return;
    if (leaf) wrapLeaf(node);
  }

  function itemsOf(children) {
    return children.map((child) => {
      if (ts.isJsxText(child)) return { kind: 'text', node: child, text: cookJsxText(child.text), start: child.pos, end: child.end };
      if (ts.isJsxExpression(child)) {
        if (!child.expression) return { kind: 'empty', node: child, start: child.getStart(sf), end: child.end };
        const u = unwrap(child.expression);
        if (isString(u)) return { kind: 'text', node: child, literal: u, text: u.text, start: child.getStart(sf), end: child.end };
        const call = ts.isCallExpression(u) ? calleeName(u) : '';
        if (child.dotDotDotToken || /^(map|flatMap|filter|reduce|createPortal)$/.test(call) || (ts.isIdentifier(u) && u.text === 'children') || (ts.isPropertyAccessExpression(u) && u.name.text === 'children')) {
          return { kind: 'block', node: child, start: child.getStart(sf), end: child.end };
        }
        return { kind: containsJsx(u) || ts.isArrowFunction(u) || ts.isFunctionExpression(u) ? 'node' : 'value', icon: ICON_LEAF.test(leafName(u)), node: child, expr: child.expression, start: child.getStart(sf), end: child.end };
      }
      const tag = tagName(child);
      const host = isHost(tag);
      const inline = ts.isJsxFragment(child) ? false : host ? INLINE_TAGS.has(tag) : /^[A-Z]/.test(tag);
      return { kind: inline ? 'el' : 'block', node: child, tag, edge: EDGE_TAGS.has(tag), start: child.getStart(sf), end: child.end };
    });
  }

  function insideCode(node) {
    for (let p = node; p; p = p.parent) {
      if (ts.isJsxElement(p) && CODE_TAGS.has(tagName(p))) return true;
      if (ts.isFunctionLike(p) && looksLikeComponent(componentOf(p))) return false;
    }
    return false;
  }

  function processRun(run, parentTag) {
    const lettered = (it) => it.kind === 'text' && translatable(it.text);
    let first = run.findIndex(lettered);
    if (first < 0) return new Set();
    let last = run.length - 1;
    while (!lettered(run[last])) last -= 1;
    const extends_ = (it) => (it.kind === 'value' && !it.icon) || it.kind === 'text' || it.kind === 'empty' || (it.kind === 'el' && it.edge);
    while (first > 0 && extends_(run[first - 1])) first -= 1;
    while (last < run.length - 1 && extends_(run[last + 1])) last += 1;
    const blank = (it) => it.kind === 'empty' || (it.kind === 'text' && !it.text.trim());
    while (blank(run[first])) first += 1;
    while (blank(run[last])) last -= 1;
    const items = run.slice(first, last + 1).filter((it) => it.kind !== 'empty' && !(it.kind === 'text' && it.text === ''));
    const args = items.filter((it) => it.kind !== 'text');
    let message = '';
    let i = 0;
    for (const it of items) {
      if (it.kind === 'text') message += it.text;
      else { message += `{${i}}`; i += 1; }
    }
    const trimmed = message.trim();
    const lead = message.slice(0, message.indexOf(trimmed));
    const tail = message.slice(lead.length + trimmed.length);
    if (!translatable(trimmed)) return new Set();
    const helper = args.length ? NAMES.node : NAMES.text;
    used.add(helper);
    record(trimmed, run[first].node, 'ui', `<${parentTag || 'fragment'}>`);
    mark(run[first].node);
    const begin = `${lead ? `{${q(lead)}}` : ''}{${helper}(${q(keyed(trimmed))}`;
    const finish = `)}${tail ? `{${q(tail)}}` : ''}`;
    const start = run[first].start;
    const end = run[last].end;
    let cursor = start;
    let prefix = begin;
    for (const it of args) {
      const from = it.expr ? it.expr.getStart(sf) : it.start;
      const to = it.expr ? it.expr.getEnd() : it.end;
      replace(cursor, from, `${prefix}, `);
      prefix = '';
      if (it.expr) rewrite(it.expr, 'ui', `<${parentTag}>`, true);
      cursor = to;
    }
    replace(cursor, end, `${prefix}${finish}`);
    const done = new Set(run.slice(first, last + 1));
    for (const it of done) {
      if (it.literal) consumed.add(it.literal);
    }
    return done;
  }

  function processChildren(parent, children) {
    const parentTag = tagName(parent);
    if (CODE_TAGS.has(parentTag) || insideCode(parent)) return;
    const items = itemsOf(children);
    let run = [];
    const flush = () => {
      if (!run.length) return;
      const done = processRun(run, parentTag);
      for (const it of run) {
        if (done.has(it)) continue;
        if (it.expr) rewrite(it.expr, 'ui', `<${parentTag}>`, true);
        else if (it.literal) rewrite(it.literal, 'ui', `<${parentTag}>`, true);
      }
      run = [];
    };
    for (const it of items) {
      if (it.kind === 'block') { flush(); continue; }
      run.push(it);
    }
    flush();
  }

  function processAttribute(attr) {
    const name = attr.name.getText(sf);
    const element = attr.parent.parent;
    const tag = element.tagName.getText(sf);
    const host = isHost(tag);
    const allowed = host ? TEXT_ATTRIBUTES.has(name) || (name === 'label' && (tag === 'optgroup' || tag === 'option')) : TEXT_ATTRIBUTES.has(name) || COMPONENT_TEXT_ATTRIBUTE.test(name);
    if (!allowed || !attr.initializer) return;
    const context = `${tag}.${name}`;
    if (ts.isStringLiteral(attr.initializer)) {
      const text = decodeEntities(attr.initializer.getText(sf).slice(1, -1));
      consumed.add(attr.initializer);
      const trimmed = text.trim();
      if (!translatable(trimmed)) return;
      if (!host && !TEXT_ATTRIBUTES.has(name) && /^[a-z][a-zA-Z0-9-]*$/.test(trimmed)) { consumed.delete(attr.initializer); return; }
      record(trimmed, attr, 'ui', context);
      used.add(NAMES.text);
      mark(attr);
      replace(attr.initializer.getStart(sf), attr.initializer.getEnd(), `{${NAMES.text}(${q(keyed(trimmed))})}`);
      return;
    }
    if (ts.isJsxExpression(attr.initializer) && attr.initializer.expression) rewrite(attr.initializer.expression, 'ui', context, host);
  }

  function rewriteTemplates(node, context) {
    const n = unwrap(node);
    if (ts.isTemplateExpression(n)) { rewrite(n, 'ui', context, true); return; }
    if (ts.isConditionalExpression(n)) { rewriteTemplates(n.whenTrue, context); rewriteTemplates(n.whenFalse, context); return; }
    if (ts.isBinaryExpression(n)) {
      const op = n.operatorToken.kind;
      if (op === ts.SyntaxKind.PlusToken) { rewrite(n, 'ui', context, true); return; }
      if (op === ts.SyntaxKind.BarBarToken || op === ts.SyntaxKind.QuestionQuestionToken) { rewriteTemplates(n.left, context); rewriteTemplates(n.right, context); return; }
      if (op === ts.SyntaxKind.AmpersandAmpersandToken) rewriteTemplates(n.right, context);
    }
  }

  function processDefinition(node) {
    const names = ts.isVariableDeclaration(node) ? DEFINED_VARIABLE : DEFINED_TEXT;
    if (!node.initializer || !ts.isIdentifier(node.name) || !names.test(node.name.text) || !DEFINED_FILES.test(fileName)) return;
    for (let p = node.parent; p; p = p.parent) if (ts.isFunctionLike(p)) { rewriteTemplates(node.initializer, `${ts.isVariableDeclaration(node) ? 'const' : 'prop'} ${node.name.text}`); return; }
  }

  function processSink(call) {
    const name = calleeName(call);
    if (!SINKS.has(name)) return;
    const handle = (arg) => {
      const u = unwrap(arg);
      if (isString(u) && SINK_SKIP.test(u.text)) return;
      if (ts.isObjectLiteralExpression(u)) {
        for (const p of u.properties) if (ts.isPropertyAssignment(p) && /^(title|message|body|detail|label|text|confirmLabel|cancelLabel|placeholder|description|okLabel|hint)$/.test(p.name.getText(sf))) handle(p.initializer);
        return;
      }
      rewrite(arg, 'ui', `${name}()`, true);
    };
    if (name === 'confirm' || name === 'prompt' || name === 'alert' || name === 'toast') {
      if (!call.arguments.length) return;
    }
    (name === 'showInputDialog' ? call.arguments.slice(0, 2) : call.arguments).forEach(handle);
  }

  function processLocale(node) {
    const inject = (args, closeParen) => {
      const first = args[0];
      if (!first) { open(closeParen, `${NAMES.locale}()`, 0); used.add(NAMES.locale); return; }
      const u = unwrap(first);
      if (ts.isIdentifier(u) && u.text === 'undefined') { replace(first.getStart(sf), first.getEnd(), `${NAMES.locale}()`); used.add(NAMES.locale); }
      else if (isString(u) && /^en(-|$)/.test(u.text)) { replace(first.getStart(sf), first.getEnd(), `${NAMES.locale}(${q(u.text)})`); consumed.add(u); used.add(NAMES.locale); }
      else if (ts.isArrayLiteralExpression(u) && !u.elements.length) { replace(first.getStart(sf), first.getEnd(), `${NAMES.locale}()`); used.add(NAMES.locale); }
    };
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && LOCALE_METHODS.has(node.expression.name.text)) inject(node.arguments, node.getEnd() - 1);
    else if ((ts.isNewExpression(node) || ts.isCallExpression(node)) && ts.isPropertyAccessExpression(node.expression) && node.expression.expression.getText(sf) === 'Intl' && LOCALE_CLASSES.has(node.expression.name.text)) inject(node.arguments ?? [], node.getEnd() - 1);
  }

  function processDomWrite(node) {
    if (!ts.isBinaryExpression(node) || node.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return;
    if (!ts.isPropertyAccessExpression(node.left)) return;
    const prop = node.left.name.text;
    const target = node.left.expression.getText(sf);
    if (!['textContent', 'innerText', 'ariaLabel'].includes(prop) && !(prop === 'title' && /^(el|button|node|document|doc|element|anchor|btn)$/.test(target)) && !(prop === 'placeholder' && /^(el|input|node|element)$/.test(target))) return;
    const u = unwrap(node.right);
    if (isString(u) && /[{};]/.test(u.text) && /:/.test(u.text)) return;
    rewrite(node.right, 'ui', `${target}.${prop}`, false);
  }

  (function visit(node) {
    if (ts.isJsxElement(node) || ts.isJsxFragment(node)) processChildren(node, [...node.children]);
    else if (ts.isJsxAttribute(node)) processAttribute(node);
    if (ts.isCallExpression(node)) { processSink(node); processLocale(node); }
    else if (ts.isNewExpression(node)) processLocale(node);
    else if (ts.isBinaryExpression(node)) processDomWrite(node);
    else if (ts.isPropertyAssignment(node) || ts.isVariableDeclaration(node)) processDefinition(node);
    ts.forEachChild(node, visit);
  })(sf);

  for (const [, deps] of memoCalls) {
    used.add(NAMES.version);
    const text = deps.elements.length && !deps.elements.hasTrailingComma ? `, ${NAMES.version}()` : `${NAMES.version}()`;
    close(deps.getEnd() - 1, text, 0);
  }

  for (const fn of componentMarks) {
    used.add(NAMES.use);
    if (ts.isBlock(fn.body)) open(fn.body.getStart(sf) + 1, `${NAMES.use}();`, -1);
    else {
      open(fn.body.getStart(sf), `{${NAMES.use}();return (`, -2);
      close(fn.body.getEnd(), ');}', -2);
    }
  }

  return { sf, edits, messages, used, consumed };
}

export function applyEdits(code, edits, MagicString) {
  const s = new MagicString(code);
  const inserts = new Map();
  const ranges = [];
  for (const e of edits) {
    if (e.type === 'replace') {
      if (e.start === e.end) {
        if (!inserts.has(e.start)) inserts.set(e.start, []);
        inserts.get(e.start).push({ ...e, order: 1 });
      } else ranges.push(e);
    } else {
      if (!inserts.has(e.start)) inserts.set(e.start, []);
      inserts.get(e.start).push({ ...e, order: e.type === 'close' ? 0 : 2 });
    }
  }
  ranges.sort((a, b) => a.start - b.start || a.end - b.end);
  for (let i = 1; i < ranges.length; i += 1) {
    if (ranges[i].start < ranges[i - 1].end) throw new Error(`Overlapping edits at ${ranges[i].start}: ${JSON.stringify(ranges[i - 1])} ${JSON.stringify(ranges[i])}`);
  }
  for (const r of ranges) s.update(r.start, r.end, r.text);
  for (const [pos, list] of inserts) {
    list.sort((a, b) => {
      if (a.order !== b.order) return a.order - b.order;
      if (a.order === 0) return b.rank - a.rank;
      if (a.order === 2) return a.rank - b.rank;
      return 0;
    });
    s.appendLeft(pos, list.map((e) => e.text).join(''));
  }
  return s;
}

export function candidateStrings(result, fileName) {
  const { sf, consumed } = result;
  const out = [];
  const line = (node) => sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
  const NON_TEXT_ATTRIBUTE = /^(className|style|id|key|ref|type|role|href|src|d|fill|stroke|viewBox|points|transform|htmlFor|target|rel|value|defaultValue|kind|variant|tone|size|icon|glyph|accept|autoComplete|inputMode|method|data-.*|aria-(live|controls|labelledby|describedby|haspopup|current|orientation|relevant|autocomplete|sort|owns)|x|y|cx|cy|r|rx|ry|width|height|x1|x2|y1|y2|offset|stopColor|strokeLinecap|strokeLinejoin|preserveAspectRatio|gradientUnits|dangerouslySetInnerHTML|on[A-Z].*)$/;
  const NON_TEXT_CALL = /^(includes|startsWith|endsWith|test|match|matchAll|split|join|replace|replaceAll|indexOf|lastIndexOf|querySelector|querySelectorAll|closest|matches|getElementById|getElementsByClassName|addEventListener|removeEventListener|dispatchEvent|invoke|emit|listen|getItem|setItem|removeItem|getAttribute|setAttribute|removeAttribute|hasAttribute|createElement|createElementNS|matchMedia|digest|importKey|generateKey|deriveKey|deriveBits|getContext|require|log|warn|error|debug|info|trace|group|time|timeEnd|mark|measure|markStartup|on|once|off|send|postMessage|setProperty|getPropertyValue|getComputedStyle|RegExp|Symbol|URL|Worker|Blob|CustomEvent|Event|isolationLog|launchLog|lazyPanel|has|get|set|delete|exec|compile|keymap|define|of|mark|set|localeCompare)$/;
  (function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isTypeNode(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) return;
    if (ts.isTaggedTemplateExpression(node)) return;
    if (ts.isJsxAttribute(node) && NON_TEXT_ATTRIBUTE.test(node.name.getText(sf))) return;
    if (isString(node) || ts.isTemplateExpression(node)) {
      if (consumed.has(node)) { if (ts.isTemplateExpression(node)) ts.forEachChild(node, visit); return; }
      const template = ts.isTemplateExpression(node);
      let text = template ? node.head.text + node.templateSpans.map((s, i) => `{${i}}${s.literal.text}`).join('') : node.text;
      let top = node;
      while (top.parent && (ts.isParenthesizedExpression(top.parent) || ts.isAsExpression(top.parent) || ts.isConditionalExpression(top.parent) || (ts.isBinaryExpression(top.parent) && [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken, ts.SyntaxKind.AmpersandAmpersandToken].includes(top.parent.operatorToken.kind)))) {
        if (ts.isConditionalExpression(top.parent) && top.parent.condition === top) break;
        top = top.parent;
      }
      const p = node.parent;
      const compared = ts.isBinaryExpression(p) && [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken, ts.SyntaxKind.EqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsToken, ts.SyntaxKind.InKeyword].includes(p.operatorToken.kind);
      const caseLabel = ts.isCaseClause(p) && p.expression === node;
      const propName = ts.isPropertyAssignment(p) && p.name === node;
      const elementKey = ts.isElementAccessExpression(p) && p.argumentExpression === node;
      const enumMember = ts.isEnumMember(p);
      if (!compared && !caseLabel && !propName && !elementKey && !enumMember) {
        const owner = top.parent;
        let context = ts.SyntaxKind[owner.kind];
        let blocked = false;
        if (ts.isPropertyAssignment(owner)) context = `prop ${owner.name.getText(sf)}`;
        else if (ts.isVariableDeclaration(owner)) context = `const ${owner.name.getText(sf).slice(0, 40)}`;
        else if (ts.isJsxAttribute(owner) || (ts.isJsxExpression(owner) && ts.isJsxAttribute(owner.parent))) {
          const a = ts.isJsxAttribute(owner) ? owner : owner.parent;
          if (NON_TEXT_ATTRIBUTE.test(a.name.getText(sf))) blocked = true;
          context = `attr ${a.parent.parent.tagName.getText(sf)}.${a.name.getText(sf)}`;
        } else if (ts.isCallExpression(owner) || ts.isNewExpression(owner)) {
          const callee = calleeName(owner) || owner.expression.getText(sf).slice(0, 40);
          context = `${ts.isNewExpression(owner) ? 'new ' : ''}${callee}()`;
          if (NON_TEXT_CALL.test(callee) && owner !== top) blocked = true;
        } else if (ts.isReturnStatement(owner)) context = 'return';
        else if (ts.isArrayLiteralExpression(owner)) {
          let g = owner.parent;
          while (g && !ts.isVariableDeclaration(g) && !ts.isPropertyAssignment(g) && !ts.isCallExpression(g) && g.parent) g = g.parent;
          context = `array in ${g && (ts.isVariableDeclaration(g) || ts.isPropertyAssignment(g)) ? g.name.getText(sf).slice(0, 40) : g && ts.isCallExpression(g) ? `${calleeName(g)}()` : ''}`;
          if (g && ts.isCallExpression(g) && NON_TEXT_CALL.test(calleeName(g))) blocked = true;
        }
        if (!blocked) {
          let fn = node.parent;
          while (fn && !(ts.isFunctionLike(fn) && (fn.name || (fn.parent && ts.isVariableDeclaration(fn.parent))))) fn = fn.parent;
          const fnName = fn ? (fn.name?.getText(sf) ?? fn.parent.name.getText(sf)) : '';
          out.push({ text, template, context, fn: fnName.slice(0, 40), line: line(node), module: !fn });
        }
      }
      if (template) ts.forEachChild(node, visit);
      return;
    }
    if (ts.isBinaryExpression(node) && consumed.has(node)) return;
    ts.forEachChild(node, visit);
  })(sf);
  return out;
}
