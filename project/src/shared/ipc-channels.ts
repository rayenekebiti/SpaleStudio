export const IPC = {
  claudeCodeDetect: 'claude-code:detect',
  claudeCodeStatus: 'claude-code:status',
  claudeCodeLaunchTerminal: 'claude-code:launchTerminal',
  claudeCodeSendPrompt: 'claude-code:sendPrompt',

  aiProviderGet: 'aiProvider:get',
  aiProviderSet: 'aiProvider:set',
  aiProviderStatus: 'aiProvider:status',
  aiCompleteCode: 'ai:completeCode',
  aiListModels: 'ai:listModels',
  aiSetModel: 'ai:setModel',
  aiNewModelOffer: 'ai:newModelOffer',
  assistChat: 'assist:chat',

  trayAction: 'tray:action',
  traySetStatus: 'tray:setStatus',
  brandSetTheme: 'brand:setTheme',

  shortcutTriggered: 'shortcut:triggered',
  shortcutSet: 'shortcut:set',
  shortcutCheckConflict: 'shortcut:checkConflict',

  spaleSettingsSetKey: 'spaleSettings:setKey',
  spaleSettingsGetKeyStatus: 'spaleSettings:getKeyStatus',
  spaleSettingsDeleteKey: 'spaleSettings:deleteKey',

  cliResolve: 'cli:resolve',

  terminalContextSummarize: 'terminalContext:summarize',

  agentLogList: 'agentLog:list',
  agentLogRead: 'agentLog:read',
  agentLogDelete: 'agentLog:delete',
  agentLogClearAll: 'agentLog:clearAll',
  agentLogReveal: 'agentLog:reveal',
  agentLogGetDir: 'agentLog:getDir',

  skillsList: 'skills:list',
  skillsWrite: 'skills:write',
  skillsCreate: 'skills:create',
  skillsDelete: 'skills:delete',
  skillsPlacement: 'skills:placement',
} as const;

export type IpcChannel = typeof IPC[keyof typeof IPC];
