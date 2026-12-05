import { AGENT_CLIS, type AgentCli } from './agent-clis';
import { hasVerifiedSetupCliInstaller, type SetupItem, type SetupOutcome, type SetupProgress } from './setup-plan';

export interface SetupRunnerDependencies {
  installCli: (cli: AgentCli, progress: (percent: number, message: string) => void) => Promise<void>;
  installNative: (id: string, progress: (percent: number, message: string) => void) => Promise<{ success: boolean; error?: string }>;
  cancelled: () => boolean;
  progress: (progress: SetupProgress) => void;
}

const NATIVE_TOOLS = new Set(['jdk', 'android-sdk', 'adb', 'usb-driver', 'emulator', 'gradle']);

export interface SetupCliInstall {
  sessionId: string;
  startedAt: number;
  phase: string;
  completionToken?: string;
  error?: string;
}

export function waitForVerifiedSetupInstall<T extends SetupCliInstall>(deps: {
  current: () => T | undefined;
  subscribe: (listener: (install: T | undefined) => void) => () => void;
  start: () => Promise<void>;
  progress: (install: T) => void;
}): Promise<void> {
  return new Promise((resolve, reject) => {
    const before = deps.current();
    const previousFinished = before?.phase === 'done' || before?.phase === 'failed';
    const isPrevious = (install: T) => previousFinished && before &&
      install.sessionId === before.sessionId && install.startedAt === before.startedAt;
    let finished = false;
    let unsubscribe = () => {};
    const finish = (error?: string) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      unsubscribe();
      if (error) reject(new Error(error)); else resolve();
    };
    const timeout = setTimeout(() => finish('Installation could not be verified within 21 minutes. Check its output before retrying.'), 21 * 60_000);
    const observe = (install: T | undefined) => {
      if (!install || finished || isPrevious(install)) return;
      deps.progress(install);
      if (install.phase === 'failed') finish(install.error || 'Installation failed. See the installer output.');
      if (install.phase === 'done') {
        if (!install.completionToken) finish('This installer did not provide a verified completion. Check the installation manually.');
        else finish();
      }
    };
    unsubscribe = deps.subscribe(observe);
    if (before && !previousFinished) observe(before);
    void (async () => {
      try {
        await deps.start();
        const current = deps.current();
        observe(current);
        if (!finished && (!current || isPrevious(current))) finish('The installer could not start. See the installation message, then retry.');
      } catch (error) { finish(error instanceof Error ? error.message : 'The installer could not start.'); }
    })();
  });
}

export async function runSetupToolSequence(items: readonly SetupItem[], deps: SetupRunnerDependencies) {
  const outcomes: SetupOutcome[] = [];
  const failed = new Set<string>();
  for (const [index, item] of items.entries()) {
    if (deps.cancelled()) break;
    const progress = (percent: number, message: string) => deps.progress({
      id: item.id, name: item.name, index: index + 1, total: items.length,
      percent: Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : 0, message,
    });
    progress(0, 'Starting…');
    try {
      const prerequisite = item.needs.find(id => failed.has(id));
      if (prerequisite) throw new Error(`A required tool (${prerequisite}) did not install. Fix it, then retry.`);
      if (!item.installable) throw new Error(item.installNote || 'Install this tool manually, then check again.');
      if (item.id.startsWith('cli:')) {
        const cli = AGENT_CLIS.find(candidate => `cli:${candidate.id}` === item.id);
        if (!cli || !hasVerifiedSetupCliInstaller(cli)) throw new Error('This agent requires a manual installation. Check its installation instructions, then retry.');
        await deps.installCli(cli, progress);
      } else {
        if (!NATIVE_TOOLS.has(item.id)) throw new Error(item.installNote || 'This tool requires a manual installation. Check its installation instructions, then retry.');
        const result = await deps.installNative(item.id, progress);
        if (!result.success) throw new Error(result.error || 'Installation did not complete.');
      }
      outcomes.push({ id: item.id, name: item.name, ok: true });
      progress(100, 'Installed');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Installation did not complete.';
      failed.add(item.id);
      outcomes.push({ id: item.id, name: item.name, ok: false, error: message });
      progress(0, message);
    }
  }
  return { outcomes, cancelled: deps.cancelled() };
}
