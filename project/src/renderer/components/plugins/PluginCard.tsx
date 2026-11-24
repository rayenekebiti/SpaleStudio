import React from 'react';
import { PluginGlyph } from '../../assets/plugins/logos';
import type { Plugin } from './catalogue';
import { ACTION_WORD, connectLine, stateLine, type PluginPlan } from './plugin-install';
import { OpenMark, openMarkKind } from '../layout/open-marks';

const TOOL_CLI: Record<string, string> = { 'claude-code': 'claude' };



function whereTitle(tools: ReadonlyArray<{ id: string; name: string }>, installedIds: readonly string[]): string {
  const on = tools.filter((t) => installedIds.includes(t.id)).map((t) => t.name);
  const off = tools.filter((t) => !installedIds.includes(t.id)).map((t) => t.name);
  if (on.length === 0) return `Not installed on ${off.join(', ')}`;
  return `Installed on ${on.join(', ')}${off.length > 0 ? ` · not on ${off.join(', ')}` : ''}`;
}

export const PluginCard: React.FC<{
  plugin: Plugin;
  plan: PluginPlan;
  installedIn: readonly string[];
  installedIds?: readonly string[];
  tools?: ReadonlyArray<{ id: string; name: string }>;
  onOpen: () => void;
}> = ({ plugin, plan, installedIn, installedIds = [], tools = [], onOpen }) => {
  const state = plan.state;
  const word = plan.actionLabel ?? (state === 'installed' || state === 'elsewhere' ? 'Installed' : ACTION_WORD[plan.action]);
  const second = plan.statusLine ?? (state === 'not-installed' ? plugin.summary : stateLine(state, installedIn));

  return (
    <button
      type="button"
      className="plg-card"
      data-state={state}
      onClick={onOpen}
      title={`${plugin.vendor}\n${plugin.summary}\n${connectLine(plugin)}`}
      aria-label={`${plugin.name} — ${second}`}
    >
      <span className="plg-tile" aria-hidden="true">
        <PluginGlyph logo={plugin.logo} mark={plugin.mark} size={22} />
      </span>
      <span className="plg-copy">
        <strong className="plg-name">{plugin.name}</strong>
        <small className="plg-line">{second}</small>
      </span>
      {tools.length > 0 && (
        <span
          className="plg-where"
          aria-hidden="true"
          title={whereTitle(tools, installedIds)}
        >
          {tools.map((t) => (
            <i key={t.id} data-on={installedIds.includes(t.id) ? 'true' : 'false'}>
              <OpenMark kind={openMarkKind(TOOL_CLI[t.id] ?? t.id)} size={13} />
            </i>
          ))}
        </span>
      )}
      <span className="plg-act" data-state={state}>{word}</span>
    </button>
  );
};
