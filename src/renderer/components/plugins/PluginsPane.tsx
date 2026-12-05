import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { openUrl } from '../../lib/browser/open-url';
import { KindMark } from '../layout/home-marks';
import type { McpServerView, McpSyncResult, McpTool } from '../../../shared/types';
import type { SecureKeyName, SecureKeyStatus } from '../../../shared/secure-keys';
import { CATALOGUE, CATALOGUE_REJECTED, type Plugin } from './catalogue';
import { configuredPlugin, pluginForEntry } from './plugin-configuration';
import {
  desiredEntry, entryMatches, findInstalled, installedIn, installedInIds, isExistingUnrealBridge, listWords, matchesSearch,
  needsKeyFirst, pluginPlan, removalChoices, syncPlan,
  type PluginDiff, type PluginPlan,
} from './plugin-install';
import { PluginCard } from './PluginCard';
import { useFileExplorerStore } from '../../stores/file-explorer-store';
import { PluginInstallSheet } from './PluginInstallSheet';
import { PluginExistingSetup, type ExistingSetupEntry } from './PluginExistingSetup';
import { useSettingsStore } from '../../stores/settings-store';
import './plugins-bridge';

const STYLE_ID = 'spale-plugins-styles';

const stylesheet = `
  .plg-root { display: flex; flex-direction: column; height: 100%; min-height: 0; background: var(--bg-primary); overflow: hidden; }
  .plg-scroll { flex: 1; min-height: 0; overflow-y: auto; overflow-x: hidden; }
  .plg-scroll::-webkit-scrollbar { width: 9px; }
  .plg-scroll::-webkit-scrollbar-track { background: transparent; }
  .plg-scroll::-webkit-scrollbar-thumb { background: var(--scrollbar-thumb); border-radius: 5px; }
  .plg-scroll::-webkit-scrollbar-thumb:hover { background: var(--scrollbar-thumb-hover); }
  .plg-page { max-width: 980px; margin: 0 auto; padding: 26px 30px 56px; }
  @media (max-width: 720px) { .plg-page { padding: 20px 16px 44px; } }

  .plg-head { display: flex; align-items: center; gap: 13px; padding-bottom: 16px; border-bottom: 1px solid var(--border-secondary); }
  .plg-head-mark { width: 34px; height: 34px; flex-shrink: 0; display: grid; place-items: center; border-radius: var(--radius-md); color: var(--text-tertiary); background: var(--bg-tertiary); border: 1px solid var(--border-secondary); }
  .plg-head-text { flex: 1; min-width: 0; }
  .plg-title { margin: 0; font-family: var(--font-display); font-size: 19px; font-weight: 650; letter-spacing: var(--track-tight); color: var(--text-primary); line-height: 1.2; }
  .plg-sub { margin: 3px 0 0; font-size: 12.5px; line-height: 1.45; color: var(--text-tertiary); }

  .plg-find { display: flex; align-items: center; gap: 12px; padding: 15px 0 14px; }
  .plg-input { width: 100%; padding: 8px 12px; border-radius: var(--radius-md); border: 1px solid var(--input-border); background: var(--input-bg); color: var(--input-text); font: inherit; font-size: 12.5px; outline: none; transition: border-color var(--dur-fast) var(--ease-out); }
  .plg-input::placeholder { color: var(--input-placeholder); }
  .plg-input:focus { border-color: var(--accent); }
  .plg-find .plg-input { max-width: 300px; }
  .plg-count { font-size: 11.5px; color: var(--text-quaternary); font-variant-numeric: tabular-nums; white-space: nowrap; }

  .plg-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(360px, 1fr)); gap: 10px 18px; align-items: start; }
  .plg-card { display: flex; align-items: center; gap: 13px; width: 100%; padding: 13px 14px; text-align: left; font: inherit; cursor: pointer; background: var(--bg-secondary); border: 1px solid var(--border-secondary); border-radius: var(--radius-lg); transition: background-color var(--dur-quick) var(--ease-out), border-color var(--dur-quick) var(--ease-out); }
  .plg-card:hover { background: var(--bg-surface); border-color: var(--border-primary); }
  .plg-card:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .plg-tile { width: 40px; height: 40px; flex: none; display: grid; place-items: center; border-radius: var(--radius-md); color: var(--text-tertiary); background: var(--bg-tertiary); border: 1px solid var(--border-subtle); }
  .plg-copy { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
  .plg-name { font-size: 13.5px; font-weight: 600; letter-spacing: var(--track-snug); color: var(--text-primary); line-height: 1.25; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .plg-line { font-size: 11.5px; line-height: 1.35; color: var(--text-tertiary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

  .plg-where { display: flex; flex: none; align-items: center; gap: 3px; margin-right: 6px; }
  .plg-where i { display: inline-flex; align-items: center; justify-content: center; width: 22px; height: 22px; border-radius: 6px; background: var(--bg-surface); border: 1px solid var(--border-secondary); opacity: 0.3; filter: grayscale(1); transition: opacity var(--dur-quick) var(--ease-out); }
  .plg-where i[data-on='true'] { opacity: 1; filter: none; background: var(--accent-muted); border-color: color-mix(in srgb, var(--accent) 35%, var(--border-secondary)); }
  .plg-card:hover .plg-where i { opacity: 0.55; }
  .plg-card:hover .plg-where i[data-on='true'] { opacity: 1; }
  .plg-act { flex: none; padding: 4px 9px; border-radius: var(--radius-sm); font-size: 11.5px; font-weight: 550; letter-spacing: var(--track-snug); color: var(--text-accent); background: var(--accent-muted); }
  .plg-act[data-state='installed'], .plg-act[data-state='elsewhere'] { color: var(--text-quaternary); background: transparent; font-weight: 500; }
  .plg-act[data-state='needs-key'] { color: var(--warning); background: transparent; }
  .plg-card:hover .plg-act[data-state='installed'], .plg-card:hover .plg-act[data-state='elsewhere'] { color: var(--text-tertiary); }

  .plg-do { flex-shrink: 0; white-space: nowrap; height: 28px; padding: 0 13px; border-radius: var(--radius-md); border: 1px solid var(--border-primary); background: var(--bg-tertiary); color: var(--text-primary); font: inherit; font-size: 12.5px; font-weight: 550; cursor: pointer; transition: background-color var(--dur-fast) var(--ease-out), border-color var(--dur-fast) var(--ease-out), color var(--dur-fast) var(--ease-out); }
  .plg-do:hover:not(:disabled) { background: var(--bg-hover); border-color: var(--text-quaternary); }
  .plg-do:disabled { opacity: 0.5; cursor: default; }
  .plg-do--go { border-color: var(--accent); color: var(--text-accent); background: var(--accent-muted); }
  .plg-do--go:hover:not(:disabled) { border-color: var(--accent-hover); color: var(--text-accent); }
  .plg-do:focus-visible, .plg-text:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
  .plg-text { height: 28px; padding: 0 8px; border: 0; border-radius: var(--radius-md); background: none; color: var(--text-tertiary); font: inherit; font-size: 12.5px; cursor: pointer; transition: color var(--dur-fast) var(--ease-out), background-color var(--dur-fast) var(--ease-out); }
  .plg-text:hover:not(:disabled) { color: var(--text-primary); background: var(--bg-hover); }
  .plg-text:disabled { opacity: 0.5; cursor: default; }
  .plg-foot-start { margin-right: auto; }

  .plg-report { margin: 0 0 14px; padding: 13px 15px; border: 1px solid var(--border-secondary); border-radius: var(--radius-lg); background: var(--bg-secondary); }
  .plg-report-head { display: flex; align-items: baseline; gap: 10px; }
  .plg-report-title { flex: 1; min-width: 0; font-size: 12.5px; font-weight: 600; color: var(--text-primary); }
  .plg-report-lines { list-style: none; margin: 9px 0 0; padding: 0; display: flex; flex-direction: column; gap: 5px; }
  .plg-report-lines li { font-size: 12px; line-height: 1.5; color: var(--text-tertiary); }
  .plg-report-lines li b { font-weight: 600; color: var(--text-secondary); margin-right: 7px; }
  .plg-report-lines li[data-bad='true'] { color: var(--danger); }

  .plg-foot { margin-top: 26px; padding-top: 16px; border-top: 1px solid var(--border-secondary); }
  .plg-foot p { margin: 0; font-size: 11.5px; line-height: 1.55; color: var(--text-quaternary); }
  .plg-empty { padding: 42px 0; text-align: center; font-size: 12.5px; color: var(--text-quaternary); }
  .plg-warn { margin: 0 0 14px; font-size: 12px; line-height: 1.55; color: var(--warning); }

  .plg-sheet { max-width: 620px; }
  .plg-setup { margin: 0; padding-left: 19px; color: var(--text-tertiary); font-size: 12px; line-height: 1.65; }
  .plg-setup li + li { margin-top: 5px; }
  .plg-path-field { display: flex; align-items: center; gap: 6px; }
  .plg-select-all { border-bottom: 1px solid var(--border-secondary); margin-bottom: 5px; padding-bottom: 9px; }
  .plg-sheet-body { display: flex; flex-direction: column; gap: 20px; }
  .plg-sheet-foot { justify-content: flex-end; flex-wrap: wrap; }
  .plg-connect { margin: 0; font-size: 12px; line-height: 1.45; color: var(--text-quaternary); }
  .plg-block-head { margin: 0 0 7px; font-size: 12px; font-weight: 600; color: var(--text-primary); }
  .plg-block-sub { margin: 10px 0 5px; font-size: 11.5px; color: var(--text-quaternary); }
  .plg-block-note { margin: 8px 0 0; font-size: 11.5px; line-height: 1.55; color: var(--text-quaternary); }
  .plg-code { margin: 0; padding: 11px 13px; border-radius: var(--radius-md); background: var(--bg-primary); border: 1px solid var(--border-secondary); font-family: var(--font-mono); font-size: 12px; line-height: 1.6; color: var(--text-secondary); white-space: pre-wrap; overflow-wrap: anywhere; }
  .plg-code-was { color: var(--text-quaternary); }
  .plg-writes { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
  .plg-writes li { position: relative; padding-left: 15px; font-size: 12.5px; line-height: 1.55; color: var(--text-tertiary); }
  .plg-writes li::before { content: ''; position: absolute; left: 3px; top: 8px; width: 4px; height: 4px; border-radius: 50%; background: var(--text-quaternary); }
  .plg-note { margin: 0; font-size: 12.5px; line-height: 1.55; color: var(--text-tertiary); }
  .plg-notice { margin: 10px 0 0; font-size: 12.5px; line-height: 1.55; color: var(--warning); }
  .plg-field-label { display: block; margin-bottom: 7px; font-size: 12px; font-weight: 600; color: var(--text-primary); }
  .plg-error { margin: 0; font-size: 12.5px; line-height: 1.55; color: var(--danger); }

  .plg-tools { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 2px; }
  .plg-tool { display: flex; align-items: center; gap: 10px; padding: 7px 8px; border-radius: var(--radius-md); cursor: pointer; transition: background-color var(--dur-fast) var(--ease-out); }
  .plg-tool:hover { background: var(--bg-hover); }
  .plg-tick { width: 14px; height: 14px; flex: none; accent-color: var(--accent); cursor: pointer; }
  .plg-tick:disabled { cursor: default; }
  .plg-tool-mark { flex: none; display: grid; place-items: center; width: 17px; height: 17px; color: var(--text-tertiary); }
  .plg-tool-name { flex: 1; min-width: 0; font-size: 12.5px; color: var(--text-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

  @media (prefers-reduced-motion: reduce) {
    .plg-card, .plg-do, .plg-text, .plg-input, .plg-tool { transition: none; }
  }
`;

const NOT_IN_BUILD = /is not available in this build/i;

async function probeSyncTo(): Promise<boolean> {
  try {
    await window.spalestudio.mcpSyncTo!('', []);
    return true;
  } catch (e) {
    return !NOT_IN_BUILD.test(e instanceof Error ? e.message : String(e));
  }
}

interface ReportLine {
  tool: string;
  text: string;
  bad: boolean;
}

interface Report {
  title: string;
  lines: ReportLine[];
}

function useStylesheet(): void {
  useEffect(() => {
    if (document.getElementById(STYLE_ID)) return;
    const el = document.createElement('style');
    el.id = STYLE_ID;
    el.textContent = stylesheet;
    document.head.appendChild(el);
  }, []);
}

function toolName(tools: McpTool[], id: string): string {
  return tools.find((t) => t.tool === id)?.displayName ?? id;
}

function syncReport(server: string, tools: McpTool[], results: McpSyncResult[], expected: string[], needsKey: string[]): Report {
  const lines: ReportLine[] = expected.map(id => {
    const r = results.find(result => result.tool === id);
    if (!r) return { tool: toolName(tools, id), text: 'No installation result was returned. Check the configuration and try again.', bad: true };
    if (r.error || !r.ok) return { tool: toolName(tools, id), text: r.error ?? 'The configuration could not be updated.', bad: true };
    if (r.skipped || r.written === 0) return { tool: toolName(tools, id), text: r.skippedReason ?? 'Nothing was written. The existing configuration was kept.', bad: true };
    return { tool: toolName(tools, id), text: 'Added to this tool', bad: false };
  });
  if (needsKey.includes(server)) lines.push({ tool: 'Key', text: 'The key could not be resolved. Add it again before retrying.', bad: true });
  const complete = lines.length > 0 && !lines.some(line => line.bad);
  return { title: complete ? `Installed "${server}"` : `Could not finish installing "${server}"`, lines };
}

export const PluginsPane: React.FC = () => {
  useStylesheet();

  const [servers, setServers] = useState<McpServerView[]>([]);
  const [tools, setTools] = useState<McpTool[]>([]);
  const [keys, setKeys] = useState<Record<string, SecureKeyStatus>>({});
  const [canChoose, setCanChoose] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [report, setReport] = useState<Report | null>(null);

  const [sheet, setSheet] = useState<{ plugin: Plugin; diff: PluginDiff; askForKey: boolean } | null>(null);
  const [existingSheet, setExistingSheet] = useState<Plugin | null>(null);
  const [busy, setBusy] = useState(false);
  const [sheetError, setSheetError] = useState<string | null>(null);

  const searchRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    const api = window.spalestudio;
    try {
      const projectRoot = useFileExplorerStore.getState().rootPath ?? undefined;
      const [source, all] = await Promise.all([api.mcpGetSource(), api.mcpReadAll(projectRoot)]);
      setServers(source.parseError ? [] : source.servers);
      setTools(previous => all.tools.map(tool => tool.error ? { ...tool, servers: previous.find(old => old.tool === tool.tool)?.servers ?? tool.servers } : tool));
      setLoadError(source.parseError
        ? `SpaleStudio's mcp.json cannot be read: ${source.parseError}. Nothing here can be installed until that file parses.`
        : all.tools.some(tool => tool.error) ? 'Some tool configurations could not be read. Their last known plugins are kept until they can be checked again.' : null);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e));
    }
    setCanChoose(await probeSyncTo());
    try {
      const withKeys = CATALOGUE.filter((p) => p.key);
      const answers = await Promise.all(withKeys.map(async (p) => {
        const status = await api.spaleSettingsGetKeyStatus(p.key!.name as SecureKeyName);
        return [p.key!.name, status] as const;
      }));
      setKeys(Object.fromEntries(answers));
    } catch { }
    setLoading(false);
  }, []);

  useEffect(() => { void load(); }, [load]);

  const existingUnreal = useMemo(() => {
    const plugin = CATALOGUE.find(p => p.id === 'unreal');
    const entries: ExistingSetupEntry[] = [];
    let hasBridge = false;
    const add = (client: string, entry: McpServerView) => {
      const bridge = isExistingUnrealBridge(entry);
      if (!bridge && (!plugin || !entryMatches(plugin, entry))) return;
      hasBridge ||= bridge;
      entries.push({ client, server: entry.name, enabled: entry.enabled, bridge,
        command: bridge ? entry.command : null, script: bridge ? entry.args[0] : null,
        moreArgs: bridge && entry.args.length > 1, url: bridge ? null : entry.url });
    };
    for (const tool of tools) for (const entry of tool.servers) add(tool.displayName, entry);
    for (const entry of servers) add('SpaleStudio', entry);
    return { hasBridge, entries };
  }, [tools, servers]);

  const where = useMemo(() => {
    const out = new Map<string, string[]>();
    for (const plugin of CATALOGUE) {
      const names = plugin.id === 'unreal' && existingUnreal.hasBridge
        ? tools.filter(t => t.servers.some(s => entryMatches(plugin, s) || isExistingUnrealBridge(s))).map(t => {
          const active = t.servers.some(s => (entryMatches(plugin, s) || isExistingUnrealBridge(s)) && s.enabled);
          return active ? t.displayName : `${t.displayName} (turned off)`;
        }) : installedIn(plugin, tools);
      out.set(plugin.id, names);
    }
    return out;
  }, [tools, existingUnreal]);

  const whereIds = useMemo(() => {
    const out = new Map<string, string[]>();
    for (const plugin of CATALOGUE) out.set(plugin.id, plugin.id === 'unreal' && existingUnreal.hasBridge
      ? tools.filter(t => t.servers.some(s => entryMatches(plugin, s) || isExistingUnrealBridge(s))).map(t => t.tool)
      : installedInIds(plugin, tools));
    return out;
  }, [tools, existingUnreal]);
  const presentTools = useMemo(() => tools.filter((t) => t.present).map((t) => ({ id: t.tool, name: t.displayName })), [tools]);

  const plans = useMemo(() => {
    const out = new Map<string, PluginPlan>();
    for (const plugin of CATALOGUE) {
      const installed = findInstalled(plugin, servers);
      const keySet = plugin.key ? keys[plugin.key.name] === 'set' : true;
      const outside = !installed && (where.get(plugin.id)?.length ?? 0) > 0;
      if (plugin.id === 'unreal' && existingUnreal.hasBridge) {
        const clients = where.get(plugin.id) ?? [];
        const canonical = installed && !isExistingUnrealBridge(installed) ? installed : null;
        const plan = pluginPlan(plugin, canonical, keySet, canChoose, !canonical && clients.length > 0, installedIn(plugin, tools).length);
        out.set(plugin.id, { ...plan, state: plan.state === 'installed' ? 'installed' : 'elsewhere',
          actionLabel: clients.length ? 'Installed' : 'Manage',
          statusLine: clients.length ? `Existing MCP in ${listWords(clients)}` : 'Saved in SpaleStudio; not added to a CLI' });
      } else {
        out.set(plugin.id, pluginPlan(plugin, installed, keySet, canChoose, outside, where.get(plugin.id)?.length ?? 0));
      }
    }
    return out;
  }, [servers, keys, canChoose, where, tools, existingUnreal]);

  const shown = useMemo(() => CATALOGUE.filter((p) => matchesSearch(p, query)), [query]);

  const unkeyed = useMemo(
    () => CATALOGUE.filter((p) => p.key && plans.get(p.id)?.present && keys[p.key.name] !== 'set'),
    [plans, keys],
  );

  const openSheet = useCallback((plugin: Plugin, diff: PluginDiff) => {
    if (plugin.id === 'unreal' && existingUnreal.hasBridge) {
      setSheet(null);
      setExistingSheet(plugin);
      return;
    }
    const keySet = plugin.key ? keys[plugin.key.name] === 'set' : true;
    setSheetError(null);
    setSheet({ plugin: pluginForEntry(plugin, findInstalled(plugin, servers)), diff, askForKey: diff.kind !== 'remove' && needsKeyFirst(plugin, keySet) });
  }, [keys, servers, existingUnreal]);

  const confirm = useCallback(async (keyValue: string | null, chosenTools: string[], values: Record<string, string>) => {
    if (!sheet) return;
    if (sheet.plugin.id === 'unreal' && existingUnreal.hasBridge) {
      setExistingSheet(sheet.plugin);
      setSheet(null);
      return;
    }
    const { diff } = sheet;
    const plugin = diff.kind === 'remove' ? sheet.plugin : configuredPlugin(sheet.plugin, values);
    if (!plugin) { setSheetError('Complete the local setup fields before installing.'); return; }
    const api = window.spalestudio;
    setBusy(true);
    setSheetError(null);
    try {
      if (diff.kind === 'remove') {
        const lines: ReportLine[] = [];
        const held = removalChoices(plugin, tools).map(choice => choice.tool);
        const requested = canChoose ? chosenTools : held;
        let removalFailed = false;
        if (requested.length > 0) {
          try {
            const done = canChoose
              ? await api.mcpRemoveFrom!(plugin.server, requested)
              : await api.mcpRemoveFromAll!(plugin.server);
            for (const id of requested) {
              const r = done.results.find(result => result.tool === id);
              const bad = !r || !r.ok || Boolean(r.error) || !r.removed;
              removalFailed ||= bad;
              lines.push({
                tool: r?.displayName || toolName(tools, id),
                text: r ? r.error ?? (r.removed ? 'Removed' : r.skippedReason ?? 'Left alone') : 'No removal result was returned.',
                bad,
              });
            }
          } catch (e) {
            removalFailed = true;
            const message = e instanceof Error ? e.message : String(e);
            lines.push({ tool: 'Your tools', text: NOT_IN_BUILD.test(message)
              ? 'This version cannot remove the selected copies. Update SpaleStudio and try again. The configuration and key were kept.'
              : message, bad: true });
          }
        }
        const fresh = await api.mcpReadAll(useFileExplorerStore.getState().rootPath ?? undefined);
        const unreadable = fresh.tools.some(tool => tool.error);
        const remaining = installedIn(plugin, fresh.tools);
        const canCleanUp = !removalFailed && !unreadable && remaining.length === 0;
        if (canCleanUp) {
          await api.mcpDeleteSourceServer(plugin.server);
          if (plugin.key) {
            const keyStatus = await api.spaleSettingsDeleteKey(plugin.key.name as SecureKeyName);
            const keyRemoved = keyStatus === 'unset';
            removalFailed ||= !keyRemoved;
            lines.push({ tool: 'Key', text: keyRemoved ? 'Removed from SpaleStudio' : 'The plugin was removed, but deletion of its stored key could not be confirmed.', bad: !keyRemoved });
          }
        } else {
          lines.push({ tool: 'SpaleStudio', text: unreadable
            ? 'The configuration and key were kept because some tool configurations could not be checked.'
            : remaining.length > 0
              ? `Configuration and key kept: ${listWords(remaining)} still ${remaining.length === 1 ? 'has' : 'have'} this plugin.`
              : 'The configuration and key were kept because removal did not finish.', bad: unreadable || removalFailed });
        }
        setReport({ title: removalFailed || unreadable
          ? `Could not finish removing "${plugin.server}"`
          : canCleanUp ? `Removed "${plugin.server}"` : `Removed selected copies of "${plugin.server}"`, lines });
      } else {
        if (plugin.inputs?.length) await api.mcpValidatePluginSetup(plugin.id, values);
        if (keyValue && plugin.key) {
          const status = await api.spaleSettingsSetKey(plugin.key.name as SecureKeyName, keyValue);
          if (status !== 'set') {
            throw new Error('This computer would not store the key. Windows could not encrypt it, so nothing was written anywhere.');
          }
        }
        await api.mcpUpsertSourceServer(plugin.server, desiredEntry(plugin));
        await api.mcpSetSourceServerEnabled(plugin.server, true);

        const plan = syncPlan(
          chosenTools.map((tool) => ({ tool, displayName: tool, chosen: true })),
          canChoose,
        );
        const sync = plan.kind === 'to'
          ? await api.mcpSyncTo!(plugin.server, plan.tools)
          : await api.mcpSyncAll();
        setReport(syncReport(plugin.server, tools, sync.results,
          plan.kind === 'to' ? plan.tools : tools.filter(tool => tool.present).map(tool => tool.tool), 'needsKey' in sync && Array.isArray(sync.needsKey) ? sync.needsKey : []));
      }
      await load();
      setSheet(null);
    } catch (e) {
      setSheetError(e instanceof Error ? e.message : String(e));
      await load();
    } finally {
      setBusy(false);
    }
  }, [sheet, tools, load, canChoose, existingUnreal]);

  const noticeFor = (plugin: Plugin, diff: PluginDiff): string | null => {
    if (!canChoose) {
      return diff.kind === 'remove'
        ? 'This copy of SpaleStudio cannot take it out of one tool without taking it out of them all. Choosing between them needs a newer version.'
        : 'This copy of SpaleStudio cannot write one tool without writing them all, so it goes into every tool listed below. Choosing between them needs a newer version.';
    }
    if (diff.kind !== 'remove' && plans.get(plugin.id)?.state === 'elsewhere') {
      const names = where.get(plugin.id) ?? [];
      return `${listWords(names)} already ${names.length === 1 ? 'has' : 'have'} this server under a name SpaleStudio did not write, so it stays where it is and is managed there.`;
    }
    return null;
  };

  return (
    <div className="plg-root">
      <div className="plg-scroll">
        <div className="plg-page">
          <header className="plg-head">
            <span className="plg-head-mark" aria-hidden="true"><KindMark kind="plugins" size={18} /></span>
            <div className="plg-head-text">
              <h1 className="plg-title">Plugins</h1>
              <p className="plg-sub">Tool servers your coding agents can reach.</p>
            </div>
          </header>

          <div className="plg-find">
            <input
              ref={searchRef}
              className="plg-input"
              type="text"
              value={query}
              placeholder="Search plugins"
              spellCheck={false}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Escape') return;
                e.preventDefault();
                e.stopPropagation();
                setQuery('');
              }}
            />
            <span className="plg-count">
              {query.trim()
                ? `${shown.length} of ${CATALOGUE.length}`
                : `${CATALOGUE.length} in the catalogue`}
            </span>
          </div>

          {loadError && <p className="plg-warn">{loadError}</p>}

          {report && (
            <section className="plg-report">
              <div className="plg-report-head">
                <span className="plg-report-title">{report.title}</span>
                <button type="button" className="plg-text" onClick={() => setReport(null)}>Hide</button>
              </div>
              <ul className="plg-report-lines">
                {report.lines.map((l) => (
                  <li key={`${l.tool}-${l.text}`} data-bad={l.bad}><b>{l.tool}</b>{l.text}</li>
                ))}
              </ul>
            </section>
          )}

          {unkeyed.map((p) => (
            <p className="plg-warn" key={p.id}>
              {p.name} is in your MCP file, but its key is not on this computer — so it is left out
              when SpaleStudio writes your tools' configs.
            </p>
          ))}

          {CATALOGUE_REJECTED.length > 0 && (
            <p className="plg-warn">
              {CATALOGUE_REJECTED.length} catalogue {CATALOGUE_REJECTED.length === 1 ? 'entry was' : 'entries were'} refused
              by the loader and are not shown: {CATALOGUE_REJECTED.map((r) => `${r.id || 'unnamed'} (${r.reason})`).join('; ')}.
            </p>
          )}

          {loading ? (
            <p className="plg-empty">Reading your MCP configuration.</p>
          ) : shown.length === 0 ? (
            <p className="plg-empty">Nothing in the catalogue matches that.</p>
          ) : (
            <div className="plg-grid">
              {shown.map((plugin) => {
                const plan = plans.get(plugin.id);
                if (!plan) return null;
                return (
                  <PluginCard
                    key={plugin.id}
                    plugin={plugin}
                    plan={plan}
                    installedIn={where.get(plugin.id) ?? []}
                    installedIds={whereIds.get(plugin.id) ?? []}
                    tools={presentTools}
                    onOpen={() => openSheet(plugin, plan.diff)}
                  />
                );
              })}
            </div>
          )}

          <footer className="plg-foot">
            <p>
              Plugins connect your coding tools to servers; keys are encrypted in SpaleStudio but may be stored in the selected tools' configuration files.
            </p>
          </footer>
        </div>
      </div>

      {existingSheet && (
        <PluginExistingSetup
          plugin={existingSheet}
          entries={existingUnreal.entries}
          onDone={() => setExistingSheet(null)}
          onOpenSettings={() => { setExistingSheet(null); useSettingsStore.getState().openSettings('mcp'); }}
        />
      )}

      {sheet && (
        <PluginInstallSheet
          plugin={sheet.plugin}
          diff={sheet.diff}
          askForKey={sheet.askForKey}
          tools={tools}
          canChoose={canChoose}
          notice={noticeFor(sheet.plugin, sheet.diff)}
          busy={busy}
          error={sheetError}
          onCancel={() => { if (!busy) { setSheet(null); setSheetError(null); } }}
          onDocs={() => { openUrl(sheet.plugin.docs); }}
          onConfirm={(k, chosen, values) => { void confirm(k, chosen, values); }}
        />
      )}
    </div>
  );
};
