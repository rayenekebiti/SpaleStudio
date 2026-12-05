const REFUSALS: Array<[RegExp, number]> = [
  [/Swarm CLI directory differs from its installed profile/, 1],
  [/Swarm helper directory changed/, 2],
  [/Swarm CLI profile differs from its resolved launch/, 3],
  [/Swarm executable paths must be absolute/, 4],
];
const INTERPRETERS: Array<[RegExp, number]> = [
  [/^cmd(\.exe)?$/, 2], [/^powershell(\.exe)?$/, 3], [/^pwsh(\.exe)?$/, 4], [/^node(\.exe)?$/, 5],
];
const SCRIPT_EXTENSIONS: Record<string, number> = { exe: 1, cmd: 2, bat: 3, ps1: 4, js: 5, mjs: 6 };
const WRAPPER_PREFIXES: Record<number, string[]> = {
  2: ['/d', '/s', '/c'],
  3: ['-ExecutionPolicy', 'Bypass', '-NoProfile', '-File'],
  4: ['-ExecutionPolicy', 'Bypass', '-NoProfile', '-File'],
};
const leafName = (path: string) => path.slice(Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/')) + 1);
const parentDir = (path: string) => {
  const cut = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'));
  return cut > 0 ? path.slice(0, cut) : undefined;
};
const sameDir = (a: string | undefined, b: string | undefined) => !!a && !!b
  && a.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase() === b.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();

export function swarmRefusalFacts(reason: string, executable: string | undefined,
  args: readonly string[] | undefined, extraPath: readonly string[] | undefined): Record<string, number> | undefined {
  const refusal = REFUSALS.find(([pattern]) => pattern.test(reason))?.[1];
  if (!refusal) return undefined;
  const list = args ?? [];
  const kind = executable ? INTERPRETERS.find(([p]) => p.test(leafName(executable).toLowerCase()))?.[1] ?? 1 : 0;
  const script = kind >= 2 && list.length ? list[list.length - 1] : undefined;
  const extension = (script ?? executable ?? '').match(/\.([A-Za-z0-9]+)$/)?.[1]?.toLowerCase();
  const prefix = WRAPPER_PREFIXES[kind];
  const wrapperMatched = prefix && list.length === prefix.length + 1 && prefix.every((word, i) => list[i] === word) ? 1 : 0;
  const declared = extraPath?.[1];
  return {
    swarmRefusal: refusal,
    swarmLauncherKind: kind,
    swarmScriptExt: extension ? SCRIPT_EXTENSIONS[extension] ?? 7 : 0,
    swarmArgCount: Math.min(list.length, 64),
    swarmWrapperMatched: wrapperMatched,
    swarmCliDirMatched: (sameDir(declared, script && parentDir(script)) ? 1 : 0)
      + (sameDir(declared, executable && parentDir(executable)) ? 2 : 0),
    swarmPathCount: extraPath?.length ?? 0,
  };
}
