import { AGENT_CLIS, type AgentCli } from './agent-clis';

export function hasVerifiedSetupCliInstaller(cli: Pick<AgentCli, 'id' | 'installCmd'>): boolean {
  return !!cli.installCmd && (cli.id === 'antigravity' ||
    /^npm (?:i|install) -g ((?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*)(?:@latest)?$/.test(cli.installCmd.trim()));
}

export type SetupGroup = 'core' | 'agents' | 'android';

export interface SetupItem {
  id: string;
  name: string;
  group: SetupGroup;
  what: string;
  needs: string[];
  needsInternet: boolean;
  installable: boolean;
  installNote?: string;
  docs?: string;
  downloadMb?: number;
  extra?: boolean;
  recommended?: 'strong';
}

export interface DetectedItem {
  id: string;
  installed: boolean;
  status?: 'installed' | 'missing' | 'unknown';
  version?: string | null;
  path?: string | null;
  problem?: string;
}

export interface PlanStep {
  item: SetupItem;
  chosen: boolean;
  requiredBy?: string;
}

export interface SetupPlan {
  steps: PlanStep[];
  blocked: Array<{ item: SetupItem; reason: string }>;
  alreadyThere: SetupItem[];
  needsInternet: boolean;
  downloadMb: number;
}

export interface SetupEnvironment {
  platform: string;
  online: boolean;
  detected: DetectedItem[];
  locations: { androidSdk: string };
  pathProblems: Array<{ what: string; dir: string }>;
}

export interface SetupProgress {
  id: string;
  name: string;
  percent: number;
  message: string;
  index: number;
  total: number;
}

export interface SetupOutcome {
  id: string;
  name: string;
  ok: boolean;
  error?: string;
}

export function setupCatalog(platform: string = process.platform): SetupItem[] {
  const items: SetupItem[] = [
    {
      id: 'node',
      name: 'Node.js',
      group: 'core',
      what: 'Runs agent tools and includes npm.',
      needs: [],
      needsInternet: true,
      installable: false,
      installNote: 'Install Node.js with npm from nodejs.org, then check again.',
      docs: 'https://nodejs.org/en/download',
      downloadMb: 30,
    },
    {
      id: 'git',
      name: 'Git',
      group: 'core',
      what: 'Version control for your projects.',
      needs: [],
      needsInternet: true,
      installable: false,
      installNote: 'Install Git from git-scm.com, then check again.',
      docs: 'https://git-scm.com/downloads',
      downloadMb: 60,
    },

    ...AGENT_CLIS.map((cli): SetupItem => ({
      id: `cli:${cli.id}`,
      name: cli.name,
      group: 'agents',
      what: cli.tag,
      needs: cli.installCmd && /\bnpm\b/.test(cli.installCmd) ? ['node'] : [],
      needsInternet: true,
      installable: hasVerifiedSetupCliInstaller(cli),
      installNote: !hasVerifiedSetupCliInstaller(cli)
        ? `${cli.name} requires a manual installation. ${cli.installHint}. Then check again.` : undefined,
      docs: cli.installDocs,
      extra: cli.extra,
    })),

    {
      id: 'jdk',
      name: 'Java (JDK 17)',
      group: 'android',
      what: 'Gradle needs it to build Android apps. Nothing else here does.',
      needs: [],
      needsInternet: true,
      installable: true,
      downloadMb: 180,
    },
    {
      id: 'android-sdk',
      name: 'Android SDK command-line tools',
      group: 'android',
      what: 'The package manager for everything else in this section.',
      needs: ['jdk'],
      needsInternet: true,
      installable: true,
      downloadMb: 150,
    },
    {
      id: 'adb',
      name: 'Platform tools (adb)',
      group: 'android',
      what: 'Talks to a phone over USB or Wi-Fi. This is what "device not found" is usually about.',
      needs: ['android-sdk'],
      needsInternet: true,
      installable: true,
      downloadMb: 15,
    },
    ...(platform === 'win32'
      ? [{
        id: 'usb-driver',
        name: 'Google USB driver',
        group: 'android' as const,
        what: 'Windows only. Without it a plugged-in phone shows up as an unknown device and adb never sees it.',
        needs: ['android-sdk'],
        needsInternet: true,
        installable: true,
        downloadMb: 10,
      }]
      : []),
    {
      id: 'emulator',
      name: 'Android emulator',
      group: 'android',
      what: 'Runs a virtual phone on this computer, so you do not need a real one.',
      needs: ['android-sdk'],
      needsInternet: true,
      installable: true,
      downloadMb: 350,
    },
    {
      id: 'system-image',
      name: 'A phone image for the emulator',
      group: 'android',
      what: 'The Android version the emulator actually boots. The emulator is an empty shell without one.',
      needs: ['emulator'],
      needsInternet: true,
      installable: false,
      installNote: 'Choose and install a compatible phone image in the Android SDK manager, then check again.',
      downloadMb: 1500,
    },
    {
      id: 'android-studio',
      name: 'Android Studio',
      group: 'android',
      what: 'The full IDE. Not needed for anything above — SpaleStudio drives the SDK and the emulator directly — but it is what most Android guides assume you have.',
      needs: [],
      needsInternet: true,
      installable: false,
      installNote: 'Install Android Studio from developer.android.com/studio, then check again.',
      docs: 'https://developer.android.com/studio',
      downloadMb: 1200,
      extra: true,
    },
    {
      id: 'gradle',
      name: 'Gradle',
      group: 'android',
      what: 'Builds Android projects. Most projects bring their own wrapper, so this is optional.',
      needs: ['jdk'],
      needsInternet: true,
      installable: true,
      downloadMb: 130,
      extra: true,
    },
  ];

  return items;
}

export function findItem(catalog: SetupItem[], id: string): SetupItem | undefined {
  return catalog.find((i) => i.id === id);
}

export function buildSetupPlan(
  catalog: SetupItem[],
  detected: DetectedItem[],
  chosenIds: string[],
): SetupPlan {
  const present = new Set(detected.filter((d) => d.installed).map((d) => d.id));
  const unknown = new Set(catalog.filter(item => {
    const row = detected.find(d => d.id === item.id);
    return !row || row.status === 'unknown';
  }).map(item => item.id));
  const byId = new Map(catalog.map((i) => [i.id, i]));
  const order = new Map(catalog.map((i, at) => [i.id, at]));

  const chosen = chosenIds.filter((id) => byId.has(id));
  const alreadyThere: SetupItem[] = [];
  const blocked: Array<{ item: SetupItem; reason: string }> = [];
  const steps = new Map<string, PlanStep>();

  const add = (id: string, root: string, seen: Set<string>): boolean => {
    const item = byId.get(id);
    if (!item) return false;
    if (unknown.has(id)) {
      blocked.push({ item, reason: 'Could not verify this installation. Check again before installing.' });
      return false;
    }
    if (present.has(id)) return true;
    if (steps.has(id)) return true;

    if (!item.installable) {
      blocked.push({ item, reason: item.installNote || (item.docs
        ? `SpaleStudio cannot install this one — see ${item.docs}.`
        : 'SpaleStudio cannot install this one.') });
      return false;
    }

    if (seen.has(id)) {
      blocked.push({ item, reason: 'This depends on itself — SpaleStudio cannot work out an order.' });
      return false;
    }
    seen.add(id);

    for (const need of item.needs) {
      const prereq = byId.get(need);
      if (!prereq) continue;
      if (present.has(need)) continue;
      if (unknown.has(need)) { add(need, root, seen); return false; }
      if (!prereq.installable) {
        blocked.push({
          item,
          reason: `Needs ${prereq.name}, which has to be installed by hand${prereq.docs ? ` (${prereq.docs})` : ''}.`,
        });
        return false;
      }
      if (!add(need, root, seen)) return false;
    }

    steps.set(id, { item, chosen: id === root, requiredBy: id === root ? undefined : byId.get(root)?.name });
    return true;
  };

  for (const id of chosen) {
    const item = byId.get(id)!;
    if (present.has(id)) { alreadyThere.push(item); continue; }
    add(id, id, new Set());
  }

  const sorted: PlanStep[] = [];
  const placed = new Set<string>();
  const pending = Array.from(steps.values())
    .sort((a, b) => (order.get(a.item.id) ?? 0) - (order.get(b.item.id) ?? 0));

  let progress = true;
  while (pending.length && progress) {
    progress = false;
    for (let i = 0; i < pending.length; i++) {
      const step = pending[i];
      const ready = step.item.needs.every((n) => placed.has(n) || present.has(n) || !steps.has(n));
      if (!ready) continue;
      sorted.push(step);
      placed.add(step.item.id);
      pending.splice(i, 1);
      i--;
      progress = true;
    }
  }
  sorted.push(...pending);

  return {
    steps: sorted,
    blocked,
    alreadyThere,
    needsInternet: sorted.some((s) => s.item.needsInternet),
    downloadMb: sorted.reduce((sum, s) => sum + (s.item.downloadMb ?? 0), 0),
  };
}

export function defaultSelection(catalog: SetupItem[], detected: DetectedItem[]): string[] {
  const present = new Set(detected.filter((d) => d.installed).map((d) => d.id));
  return catalog.filter(i => i.recommended && !present.has(i.id)
    && detected.some(row => row.id === i.id && row.status !== 'unknown')).map(i => i.id);
}

export function describePlan(plan: SetupPlan): string {
  if (!plan.steps.length) return '';
  const count = plan.steps.length;
  const extra = plan.steps.filter((s) => !s.chosen).length;
  const size = plan.downloadMb >= 1000
    ? `${(plan.downloadMb / 1024).toFixed(1)} GB`
    : `${plan.downloadMb} MB`;
  const tail = plan.downloadMb ? `, about ${size} to download` : '';
  return extra
    ? `${count} things to install (${extra} needed by the others)${tail}`
    : `${count} thing${count === 1 ? '' : 's'} to install${tail}`;
}
