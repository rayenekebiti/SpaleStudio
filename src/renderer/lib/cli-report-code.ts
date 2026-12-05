const CODES: Record<string, number> = { claude: 1, codex: 2, gemini: 3, opencode: 4, cursor: 5, cline: 6, 'qwen-coder': 7,
  copilot: 8, kimi: 9, aider: 10, droid: 11, 'grok-build': 12, antigravity: 13 };

export const cliReportCode = (cliId: string): number => CODES[cliId] ?? 99;
