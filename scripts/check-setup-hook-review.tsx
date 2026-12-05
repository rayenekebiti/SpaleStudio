import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SetupHookReview } from '../src/renderer/components/addons/SetupHookReview';
import { HOOK_ADDONS, HOOK_BUNDLE_REVISION, type HookAddonSnapshot } from '../src/shared/addons';

const snapshot: HookAddonSnapshot = {
  schema: 1, bundleRevision: HOOK_BUNDLE_REVISION, available: true, nodeAvailable: true,
  listener: { listening: true }, providers: HOOK_ADDONS.map(row => ({ ...row, capabilities: [...row.capabilities],
    cliAvailable: row.id !== 'opencode', configuration: 'missing', state: row.id === 'opencode' ? 'provider-missing' : 'missing' })),
};
const render = (selected: string[], tools = ['cli:opencode'], state = snapshot) => renderToStaticMarkup(
  <SetupHookReview ids={['claude','codex','opencode']} selected={new Set(selected)} chosenTools={new Set(tools)}
    snapshot={state} busy={[]} disabled={false} activeId={null} phases={{}} errors={{}}
    onToggle={() => {}} onInstall={() => {}} onRemove={() => {}} />,
);
const checkbox = (html: string, name: string) => {
  const match = html.match(new RegExp(`<input[^>]+aria-label="Include ${name} hook"[^>]*>`));
  assert(match, `${name} checkbox must exist`); return match[0];
};
let html = render(['claude','codex','opencode']);
assert.match(html, /Agent hooks · 3 selected/);
assert.match(html, /Included after OpenCode is installed/);
assert.match(checkbox(html,'OpenCode'), /checked/);
assert.doesNotMatch(checkbox(html,'OpenCode'), /disabled/);
assert.doesNotMatch(html, />Download</);
html = render(['claude','opencode']);
assert.doesNotMatch(checkbox(html,'Codex'), /checked|disabled/);
assert.match(html, /Not selected for this setup/);
html = render([], [], { ...snapshot, nodeAvailable: false });
assert.doesNotMatch(checkbox(html,'Claude Code'), /checked|disabled/, 'missing Node must not prevent reselecting a hook');
html = render(['claude'], [], { ...snapshot, providers: snapshot.providers.map(row => row.id === 'claude' ? { ...row, configuration: 'current', state: 'current' } : row) });
assert.match(checkbox(html,'Claude Code'), /checked/);
assert.match(checkbox(html,'Claude Code'), /disabled/);
assert.match(html, /Local integration verified/);
html = render([], [], { ...snapshot, providers: snapshot.providers.map(row => row.id === 'claude' ? { ...row, configuration: 'conflict', state: 'conflict' } : row) });
assert.match(checkbox(html,'Claude Code'), /disabled/, 'conflicting configuration remains protected');
console.log('PASS setup hook Review: shared selection, queued prerequisite, local labels, reselect with missing Node, installed and conflict states');
