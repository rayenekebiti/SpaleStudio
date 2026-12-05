import { setAgentCliNameOverrides } from '../../shared/agent-clis';
import { liveCliNames, type CliNameMap } from '../../shared/cli-names';
import { renamePatch } from '../../shared/cli-names';
import { useSettingsStore } from '../stores/settings-store';

export {
  CLI_NAME_MAX, cliDisplayName, isCliRenamed, liveCliNames, renamePatch,
  type CliNameMap,
} from '../../shared/cli-names';

const NO_NAMES: CliNameMap = {};

export function useCliNames(): CliNameMap {
  return useSettingsStore((s) => s.settings.cliNames ?? NO_NAMES);
}

export async function renameCli(id: string, name: string): Promise<void> {
  await useSettingsStore.getState().updateSettings(renamePatch(id, name));
}

let wired = false;
function wire(): void {
  if (wired) return;
  wired = true;
  const push = (names: CliNameMap | undefined) => setAgentCliNameOverrides(liveCliNames(names));
  push(useSettingsStore.getState().settings.cliNames);
  useSettingsStore.subscribe((state) => push(state.settings.cliNames));
}
wire();

declare module '../../shared/types' {
  interface AppSettings {
    cliNames?: Record<string, string>;
  }
}
