
const SCREEN_OPTION = /(?:^|[\s"'])--no-alt-screen(?:$|[\s"'])|tui\.alternate_screen\s*=/;
const VALUE_OPTIONS = new Set(['-c','--config','-m','--model','-p','--profile','-s','--sandbox','-a','--ask-for-approval','-C','--cd','--add-dir','--enable','--disable','-i','--image','--remote','--remote-auth-token-env']);
const NON_INTERACTIVE = new Set(['exec','e','review','app-server','exec-server','login','logout','mcp','plugin','completion','update','doctor','sandbox','debug','apply','a','cloud','features','help','agents','queue','archive','delete','migrate-rollouts','unarchive','remote-control','app']);

function supportsNoDaemon(version: string | undefined): boolean {
  const match = version?.match(/^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/);
  return !!match && (Number(match[1]) > 0 || Number(match[2]) >= 157);
}

export function codexTerminalArgs(args: readonly string[], version?: string): string[] {
  if (args.some(arg => ['-h','--help','-V','--version'].includes(arg))) return [...args];
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '--') break;
    if (VALUE_OPTIONS.has(arg)) { index++; continue; }
    if (arg.startsWith('-')) continue;
    if (NON_INTERACTIVE.has(arg)) return [...args];
    break;
  }
  const defaults: string[] = [];
  if (!args.some(arg => SCREEN_OPTION.test(arg))) defaults.push('--no-alt-screen');
  if (supportsNoDaemon(version) && !args.some(arg => arg === '--no-daemon' || /^--remote(?:=|$)/.test(arg))) defaults.push('--no-daemon');
  return [...defaults, ...args];
}

export function codexTerminalCommand(command: string, version?: string): string {
  let result = SCREEN_OPTION.test(command) ? command : command + ' --no-alt-screen';
  if (supportsNoDaemon(version) && !/(?:^|[\s"'])--(?:no-daemon|remote)(?:$|[\s"'=])/.test(command)) result += ' --no-daemon';
  return result;
}
