import { PROTECTED_HELPERS } from './helper-protected';
import {
  OPENCODE_PLUGIN_MARKER,
  rawClaudeHookScript,
  rawCodexNotifyScript,
  rawMailScript,
  rawNotifyScript,
  rawOpencodePluginScript,
  rawSwarmScript,
} from './helper-raw';

export { OPENCODE_PLUGIN_MARKER };

export function claudeHookScript(): string {
  return PROTECTED_HELPERS['swarm/claudeHookScript'] ?? rawClaudeHookScript();
}

export function mailScript(): string {
  return PROTECTED_HELPERS['swarm/mailScript'] ?? rawMailScript();
}

export function swarmScript(): string {
  return PROTECTED_HELPERS['swarm/swarmScript'] ?? rawSwarmScript();
}

export function codexNotifyScript(): string {
  return PROTECTED_HELPERS['swarm/codexNotifyScript'] ?? rawCodexNotifyScript();
}

export function notifyScript(): string {
  return PROTECTED_HELPERS['swarm/notifyScript'] ?? rawNotifyScript();
}

export function opencodePluginScript(): string {
  return PROTECTED_HELPERS['swarm/opencodePluginScript'] ?? rawOpencodePluginScript();
}

export function shWrapper(name: string): string {
  return `#!/bin/sh
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
"\${SPALESTUDIO_WSL_NODE:-node}" "$SCRIPT_DIR/${name}.cjs" "$@"
`;
}

export function cmdWrapper(name: string): string {
  return `@echo off\r\nnode "%~dp0${name}.cjs" %*\r\n`;
}
