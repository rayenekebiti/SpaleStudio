import { createContext, createElement, Fragment, useContext, useSyncExternalStore, type ReactNode } from 'react';

export const SOURCE_LANGUAGE = 'en';
export const DEFAULT_LANGUAGE = 'zh-CN';
export const SYSTEM_LANGUAGE = 'system';

export interface LanguageInfo {
  code: string;
  name: string;
  english: string;
}

export type Messages = Record<string, string>;
export type MessageLoader = (code: string) => Promise<Messages | undefined>;

interface Pattern {
  source: string;
  regex: RegExp;
  letters: number;
  endings: boolean[];
}

const CACHE_LIMIT = 6000;
const PATTERN_TEXT_LIMIT = 700;
const PATTERN_DEPTH = 2;
const STRONG_PATTERN = 7;
const GAP = String.fromCharCode(0);

const languages = new Map<string, LanguageInfo>([[SOURCE_LANGUAGE, { code: SOURCE_LANGUAGE, name: 'English', english: 'English' }]]);
const loaders: MessageLoader[] = [];
const loaded = new Map<string, Promise<Messages>>();
const listeners = new Set<() => void>();

let active = SOURCE_LANGUAGE;
let version = 0;
let request = 0;
let exact = new Map<string, string>();
let anchors: Map<string, Pattern[]> | null = null;
let cache = new Map<string, string>();

const reset = () => {
  anchors = null;
  cache = new Map();
};

const publish = () => {
  version += 1;
  for (const listener of [...listeners]) listener();
};

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function registerLanguages(list: LanguageInfo[]): void {
  for (const info of list) languages.set(info.code, info);
}

export function availableLanguages(): LanguageInfo[] {
  return [...languages.values()];
}

export function isLanguage(code: unknown): code is string {
  return typeof code === 'string' && languages.has(code);
}

export function systemLanguage(): string {
  const wanted = typeof navigator === 'undefined' ? [] : navigator.languages?.length ? navigator.languages : [navigator.language];
  for (const tag of wanted) {
    if (!tag) continue;
    if (languages.has(tag)) return tag;
    const primary = tag.split('-')[0].toLowerCase();
    for (const code of languages.keys()) if (code.split('-')[0].toLowerCase() === primary) return code;
  }
  return SOURCE_LANGUAGE;
}

export function resolveLanguage(preference: unknown): string {
  if (preference === SYSTEM_LANGUAGE) return systemLanguage();
  if (isLanguage(preference)) return preference;
  return isLanguage(DEFAULT_LANGUAGE) ? DEFAULT_LANGUAGE : SOURCE_LANGUAGE;
}

async function load(code: string): Promise<Messages> {
  if (code === SOURCE_LANGUAGE) return {};
  const known = loaded.get(code);
  if (known) return known;
  const reading = Promise.all(loaders.map((loader) => loader(code))).then((parts) => Object.assign({}, ...parts.filter(Boolean)) as Messages);
  loaded.set(code, reading);
  reading.catch(() => { if (loaded.get(code) === reading) loaded.delete(code); });
  return reading;
}

function adopt(code: string, messages: Messages): void {
  active = code;
  exact = new Map(Object.entries(messages));
  reset();
  if (typeof document !== 'undefined') {
    document.documentElement.lang = code;
    paintStyleText();
  }
  publish();
}

export async function activateLanguage(code: string): Promise<boolean> {
  const wanted = isLanguage(code) ? code : SOURCE_LANGUAGE;
  const mine = request += 1;
  let messages: Messages;
  try {
    messages = await load(wanted);
  } catch {
    return false;
  }
  if (mine !== request) return false;
  if (wanted === active && (wanted === SOURCE_LANGUAGE || exact.size === Object.keys(messages).length)) return true;
  adopt(wanted, messages);
  return true;
}

export async function registerMessages(loader: MessageLoader): Promise<void> {
  loaders.push(loader);
  loaded.clear();
  if (active === SOURCE_LANGUAGE) return;
  const code = active;
  try {
    const messages = await load(code);
    if (active === code) adopt(code, messages);
  } catch {
    loaded.delete(code);
  }
}

const styleText = new Map<string, string>();

export function registerStyleText(entries: Record<string, string>): void {
  for (const [variable, source] of Object.entries(entries)) styleText.set(variable, source);
  if (typeof document !== 'undefined') paintStyleText();
}

function paintStyleText(): void {
  for (const [variable, source] of styleText) {
    if (active === SOURCE_LANGUAGE) document.documentElement.style.removeProperty(variable);
    else document.documentElement.style.setProperty(variable, JSON.stringify(exact.get(source) ?? source));
  }
}

export const activeLanguage = (): string => active;
export const languageVersion = (): number => version;
export const onLanguageChange = subscribe;

export function useLanguage(): string {
  return useSyncExternalStore(subscribe, activeLanguage, activeLanguage);
}

const LanguageContext = createContext(0);

export function LanguageProvider({ children }: { children?: ReactNode }) {
  const value = useSyncExternalStore(subscribe, languageVersion, languageVersion);
  return createElement(LanguageContext.Provider, { value }, children);
}

const CONTEXT_MARK = '##';

function bare(source: string): string {
  const at = source.lastIndexOf(CONTEXT_MARK);
  return at > 0 ? source.slice(0, at) : source;
}

function lookup(source: string): string {
  if (active === SOURCE_LANGUAGE) return bare(source);
  const own = exact.get(source);
  if (own !== undefined) return own;
  const plain = bare(source);
  return exact.get(plain) ?? plain;
}

const fill = (template: string, args: readonly unknown[], show: (value: unknown) => string): string =>
  template.replace(/\{(\d+)\}/g, (whole, index) => (Number(index) < args.length ? show(args[Number(index)]) : whole));

export function __i18nText(source: string, ...args: unknown[]): string {
  const template = lookup(source);
  return args.length ? fill(template, args, (value) => `${value as string}`) : template;
}

const isInline = (value: unknown): boolean =>
  value === null || value === undefined || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint';

const inlineText = (value: unknown): string => (value === null || value === undefined || typeof value === 'boolean' ? '' : String(value));

export function __i18nNode(source: string, ...args: unknown[]): ReactNode {
  const template = lookup(source);
  if (args.every(isInline)) return fill(template, args, inlineText);
  const parts = template.split(/(\{\d+\})/).filter((part) => part !== '').map((part) => {
    const index = /^\{(\d+)\}$/.exec(part);
    return index && Number(index[1]) < args.length ? args[Number(index[1])] as ReactNode : part;
  });
  return createElement(Fragment, null, ...parts);
}

export function __i18nValue<T>(value: T): T {
  if (active === SOURCE_LANGUAGE || typeof value !== 'string') return value;
  return (exact.get(value) ?? value) as T;
}

function compile(source: string): { regex: RegExp; literal: string; letters: number; endings: boolean[] } | null {
  let body = '';
  let literal = '';
  let cursor = 0;
  const endings: boolean[] = [];
  for (const m of source.matchAll(/\{\d+\}/g)) {
    const before = source.slice(cursor, m.index);
    body += before.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    literal += before + GAP;
    endings.push(/[A-Za-z]$/.test(before));
    body += /[A-Za-z]$/.test(before) ? '([A-Za-z]{0,3}?)' : '([\\s\\S]*?)';
    cursor = (m.index ?? 0) + m[0].length;
  }
  const rest = source.slice(cursor);
  body += rest.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  literal += rest;
  const letters = (literal.match(/[A-Za-z]/g) ?? []).length;
  if (letters < 2) return null;
  return { regex: new RegExp(`^${body}$`), literal, letters, endings };
}

function patternIndex(): Map<string, Pattern[]> {
  if (anchors) return anchors;
  const built = new Map<string, Pattern[]>();
  for (const source of exact.keys()) {
    if (!/\{\d+\}/.test(source)) continue;
    const compiled = compile(source);
    if (!compiled) continue;
    let anchor = '';
    let plural = false;
    for (const m of compiled.literal.matchAll(/[A-Za-z]{2,}/g)) {
      const at = m.index ?? 0;
      if (compiled.literal[at - 1] === GAP || m[0].length <= anchor.length) continue;
      anchor = m[0];
      plural = compiled.literal[at + m[0].length] === GAP;
    }
    if (!anchor) continue;
    const pattern = { source, regex: compiled.regex, letters: compiled.letters, endings: compiled.endings };
    for (const key of plural ? [anchor, `${anchor}s`, `${anchor}es`] : [anchor]) {
      const list = built.get(key) ?? [];
      list.push(pattern);
      built.set(key, list);
    }
  }
  for (const list of built.values()) list.sort((a, b) => b.letters - a.letters);
  anchors = built;
  return built;
}

const plainArgument = (value: string): boolean => /^[\d.,:%+\-–−\s]*$/.test(value);

function matchPattern(text: string, depth: number): string | null {
  if (text.length > PATTERN_TEXT_LIMIT) return null;
  const index = patternIndex();
  let best: { pattern: Pattern; groups: string[] } | null = null;
  for (const word of new Set(text.match(/[A-Za-z]{2,}/g) ?? [])) {
    for (const pattern of index.get(word) ?? []) {
      if (best && best.pattern.letters >= pattern.letters) break;
      const match = pattern.regex.exec(text);
      if (!match) continue;
      const groups = match.slice(1);
      if (pattern.letters < STRONG_PATTERN && !groups.every((group, i) => pattern.endings[i] || plainArgument(group))) continue;
      best = { pattern, groups };
      break;
    }
  }
  if (!best) return null;
  const template = exact.get(best.pattern.source);
  if (template === undefined) return null;
  const order = [...best.pattern.source.matchAll(/\{(\d+)\}/g)].map((m) => Number(m[1]));
  const values: string[] = [];
  best.groups.forEach((group, i) => { values[order[i]] = depth > 0 ? translate(group, depth - 1) : group; });
  return fill(template, values, (value) => value as string);
}

function translate(text: string, depth: number): string {
  if (!/[A-Za-z]{2}/.test(text)) return text;
  const known = exact.get(text);
  if (known !== undefined) return known;
  if (/^[a-z]/.test(text) && text.length <= 40) {
    const capital = exact.get(text[0].toUpperCase() + text.slice(1));
    if (capital !== undefined) return capital;
  }
  const matched = matchPattern(text, depth);
  if (matched !== null) return matched;
  const pieces = text.split(/( · | — | \| |\n)/);
  if (pieces.length > 1 && depth > 0) {
    const out = pieces.map((piece) => (piece.trim() ? translate(piece, depth - 1) : piece));
    if (out.some((piece, i) => piece !== pieces[i])) return out.join('');
  }
  const trimmed = text.trim();
  if (trimmed !== text) {
    const inner = exact.get(trimmed);
    if (inner !== undefined) return text.replace(trimmed, () => inner);
  }
  return text;
}

export function __i18nPattern<T>(value: T): T {
  if (active === SOURCE_LANGUAGE || typeof value !== 'string') return value;
  const hit = cache.get(value);
  if (hit !== undefined) return hit as T;
  const out = translate(value, PATTERN_DEPTH);
  if (cache.size >= CACHE_LIMIT) cache.clear();
  cache.set(value, out);
  return out as T;
}

export function __i18nUse(): void {
  try {
    useContext(LanguageContext);
  } catch {
    return;
  }
}

export const __i18nVersion = (): number => version;

export function __i18nLocale(fallback?: string): string | undefined {
  return active === SOURCE_LANGUAGE ? fallback : active;
}

export function textMatches(text: string, query: string): boolean {
  const wanted = query.trim().toLowerCase();
  if (text.toLowerCase().includes(wanted)) return true;
  return active !== SOURCE_LANGUAGE && __i18nPattern(text).toLowerCase().includes(wanted);
}

export { __i18nText as tr, __i18nPattern as translateText, __i18nValue as translateValue };
