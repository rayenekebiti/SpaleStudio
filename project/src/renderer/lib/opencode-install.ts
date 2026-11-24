import { npmAgentInstallCommand, npmAgentInstallScript } from './npm-agent-install';

const opencode = { name: 'OpenCode', bin: 'opencode', installCmd: 'npm i -g opencode-ai@latest' };
export const opencodeInstallScript = (token: string): string => npmAgentInstallScript(opencode, token, true);
export const opencodeInstallCommand = (token: string): string => npmAgentInstallCommand(opencode, token, true);
