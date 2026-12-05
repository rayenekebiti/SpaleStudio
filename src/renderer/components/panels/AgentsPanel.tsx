import { createQueuedTerminal } from '../../lib/create-terminal-session';
import { resolveAgentCli, buildResourceProfile } from '../../lib/resource-provider';
import React, { useEffect, useRef, useState } from 'react';
import { TerminalPanel } from '../terminal/TerminalPanel';
import { useFileExplorerStore } from '../../stores/file-explorer-store';
import { useSettingsStore } from '../../stores/settings-store';
import { useTerminalStore } from '../../stores/terminal-store';
import { useToastStore } from '../../stores/toast-store';
import { agentDisplayName, getAgentCli } from '../../../shared/agent-clis';
import type { TerminalSession } from '../../../shared/types';

const AGENT_CLI_ID = 'claude';
const DEFAULT_AGENT_NAME = agentDisplayName(AGENT_CLI_ID);

export const AgentsPanel: React.FC = () => {
  const { settings } = useSettingsStore();
  const rootPath = useFileExplorerStore((state) => state.rootPath);
  const addSession = useTerminalStore((state) => state.addSession);
  const removeSession = useTerminalStore((state) => state.removeSession);
  const setActive = useTerminalStore((state) => state.setActive);
  const [session, setSession] = useState<TerminalSession | null>(null);
  const createdSessionIdRef = useRef<string | null>(null);
  const closedRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();

    const startAgentTerminal = async () => {
      const cwd =
        settings.terminal.defaultCwd?.trim() ||
        rootPath?.trim() ||
        await window.spalestudio.getHomePath();

      const res = await resolveAgentCli(AGENT_CLI_ID);
      if (cancelled || closedRef.current) return;
      if ('error' in res) {
        const hint = getAgentCli(AGENT_CLI_ID)?.installHint;
        useToastStore.getState().addToast(
          'error',
          `${DEFAULT_AGENT_NAME} CLI not found — install it or add it to PATH.`
          + (hint ? ` Install with: ${hint}` : ''),
        );
        return;
      }

      const terminal = await createQueuedTerminal({
        cwd,
        name: DEFAULT_AGENT_NAME,
        shell: settings.terminal.defaultShell || undefined,
        launch: { file: res.file, args: res.args },
        logInput: settings.agentLog?.enabled !== false,
        agentLabel: DEFAULT_AGENT_NAME,
        cliId: AGENT_CLI_ID,
        resourceProfile: buildResourceProfile(AGENT_CLI_ID,res,cwd,'interactive'),
        autoConfirmTrust: true,
      }, {signal:controller.signal});

      if (cancelled || closedRef.current) {
        window.spalestudio.terminalClose(terminal.id);
        return;
      }

      terminal.type = 'agent';
      terminal.agentAvatar = undefined;
      terminal.cliId = AGENT_CLI_ID;
      terminal.autoAccept = false;

      addSession(terminal, true);
      setActive(terminal.id);
      createdSessionIdRef.current = terminal.id;
      setSession(terminal);
    };

    startAgentTerminal().catch((err) => {
      console.error('[SpaleStudio] Failed to start agent terminal:', err);
    });

    return () => {
      cancelled = true;
      controller.abort();
      if (createdSessionIdRef.current) {
        removeSession(createdSessionIdRef.current);
        createdSessionIdRef.current = null;
      }
    };
  }, [
    addSession,
    removeSession,
    rootPath,
    setActive,
    settings.terminal.defaultCwd,
    settings.terminal.defaultShell,
  ]);

  if (!session || closedRef.current) {
    return null;
  }

  return (
    <TerminalPanel
      session={session}
      onRequestNewTerminal={() => {}}
      onFloatingClose={() => {
        closedRef.current = true;
        if (createdSessionIdRef.current) {
          removeSession(createdSessionIdRef.current);
          createdSessionIdRef.current = null;
        }
        setSession(null);
      }}
    />
  );
};
