import { getAgentCli } from '../../../shared/agent-clis';
import type { AgentCliCapabilities } from '../../../shared/types';
import { agentLaunchOptions, skipPermissionsLaunch } from '../../lib/agent-launch-options';
import { useCliCapsStore } from '../../stores/cli-caps-store';
import type { BudChoice, BudPermission } from './buds';


const CAPS_WAIT_MS = 12_000;

const CANNOT_SET = 'This Bud is set to a model or effort its CLI did not offer, so nothing was started.';
const CANNOT_SKIP = 'This CLI has no way to run without asking, so nothing was started.';

export interface BudOption { id: string; label: string }

const spoken = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

const allOf = (cap: { choices: string[]; suggestions: string[] }): BudOption[] => (
  [...new Set([...cap.choices, ...cap.suggestions])].map((id) => ({ id, label: id }))
);

export function modelOptions(caps: AgentCliCapabilities | null | undefined): BudOption[] {
  if (!caps?.model?.flag) return [];
  const named = caps.chat?.models ?? [];
  return named.length > 0 ? named.map(({ id, label }) => ({ id, label })) : allOf(caps.model);
}

export function effortOptions(caps: AgentCliCapabilities | null | undefined, model: string): BudOption[] {
  const cap = caps?.effort;
  if (!cap?.flag || (cap.via === 'env-config' && !model)) return [];
  const named = caps?.chat?.models ?? [];
  const current = named.find((m) => (model ? m.id === model : m.isDefault)) ?? null;
  if (current) return current.efforts.map(({ id, label }) => ({ id, label: spoken(label) }));
  return allOf(cap).map(({ id, label }) => ({ id, label: spoken(label) }));
}

export function permissionOptions(cliId: string): Array<{ id: BudPermission | ''; label: string }> {
  const cli = getAgentCli(cliId);
  const rows: Array<{ id: BudPermission | ''; label: string }> = [{ id: '', label: 'CLI setting' }];
  if (cli?.manualApproveFlag || cli?.manualApproveEnv || cli?.id === 'claude') rows.push({ id: 'ask', label: 'Ask me' });
  if (skipPermissionsLaunch(cliId)) rows.push({ id: 'full', label: 'Full' });
  return rows;
}

export interface BudLaunch {
  launchArgs?: string[];
  env?: Record<string, string>;
  autoAccept: boolean;
}

const PLAIN = { autoApprove: false, plan: false } as const;

export async function budLaunch(cli: string, choice: BudChoice): Promise<BudLaunch> {
  const { model, effort, permissions } = choice;
  if (!model && !effort && !permissions) return { autoAccept: false };
  const caps = model || effort || permissions === 'ask'
    ? await useCliCapsStore.getState().ensureLoaded(cli, CAPS_WAIT_MS, { final: !!effort })
    : null;
  if ((model && !caps?.model?.flag) || (effort && !caps?.effort?.flag)) throw new Error(CANNOT_SET);
  const full = permissions === 'full' ? skipPermissionsLaunch(cli) : null;
  if (permissions === 'full' && !full) throw new Error(CANNOT_SKIP);

  const plain = agentLaunchOptions(cli, PLAIN, caps);
  const chosen = agentLaunchOptions(cli, { ...PLAIN, model, effort }, caps);
  const added = chosen.args.slice(plain.args.length);
  const addedEnv = Object.fromEntries(Object.entries(chosen.env).filter(([key]) => !(key in plain.env)));

  const mode = full ?? (permissions === 'ask' ? plain : null);
  return {
    launchArgs: [...(mode?.args ?? []), ...added],
    env: { ...(mode?.env ?? {}), ...addedEnv },
    autoAccept: !!full,
  };
}
