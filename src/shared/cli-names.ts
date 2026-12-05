import { getAgentCli } from './agent-clis';

export type CliNameMap = Record<string, string | undefined>;

export const CLI_NAME_MAX = 40;

export function cliDisplayName(id: string, names?: CliNameMap | null, fallback?: string): string {
  const custom = names?.[id];
  if (typeof custom === 'string' && custom.trim()) return custom.trim();
  const cli = getAgentCli(id);
  if (cli) return cli.name;
  const spare = fallback?.trim();
  return spare || id;
}

export function isCliRenamed(id: string, names?: CliNameMap | null): boolean {
  const custom = names?.[id];
  if (typeof custom !== 'string' || !custom.trim()) return false;
  const cli = getAgentCli(id);
  return !cli || custom.trim() !== cli.name;
}

export function renamePatch(id: string, name: string): { cliNames: Record<string, string> } {
  const trimmed = name.trim().slice(0, CLI_NAME_MAX);
  const cli = getAgentCli(id);
  const value = !trimmed || (cli && trimmed === cli.name) ? '' : trimmed;
  return { cliNames: { [id]: value } };
}

export function liveCliNames(names?: CliNameMap | null): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [id, value] of Object.entries(names ?? {})) {
    if (typeof value === 'string' && value.trim()) out[id] = value.trim();
  }
  return out;
}
