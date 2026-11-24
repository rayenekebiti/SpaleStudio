import type { FileEntry, PickerListing } from '../../shared/types';

export interface ProjectMarker {
  name: string;
  means: string;
}

export type FolderReadingState = 'found' | 'plain' | 'empty' | 'partial' | 'unreadable';

export interface FolderReading {
  state: FolderReadingState;
  markers: ProjectMarker[];
  entries: number;
}

interface NameRule {
  readonly name: string;
  readonly means: string;
  readonly exactCase?: boolean;
}

const MARKERS: readonly NameRule[] = [
  { name: '.git', means: 'git repository' },
  { name: 'package.json', means: 'npm project' },
  { name: 'Cargo.toml', means: 'Rust crate' },
  { name: 'go.mod', means: 'Go module' },
  { name: 'pyproject.toml', means: 'Python project' },
  { name: 'requirements.txt', means: 'Python requirements' },
  { name: 'Pipfile', means: 'Python project' },
  { name: 'setup.py', means: 'Python package' },
  { name: 'setup.cfg', means: 'Python package' },
  { name: 'composer.json', means: 'PHP project' },
  { name: 'Gemfile', means: 'Ruby project' },
  { name: 'pom.xml', means: 'Maven project' },
  { name: 'build.gradle', means: 'Gradle build' },
  { name: 'build.gradle.kts', means: 'Gradle build' },
  { name: 'tsconfig.json', means: 'TypeScript project' },
  { name: 'CMakeLists.txt', means: 'CMake build' },
  { name: 'meson.build', means: 'Meson build' },
  { name: 'Makefile', means: 'make build' },
  { name: 'Dockerfile', means: 'Docker image' },
  { name: 'docker-compose.yml', means: 'Docker services' },
  { name: 'BUILD', means: 'Bazel package', exactCase: true },
  { name: 'WORKSPACE', means: 'Bazel workspace', exactCase: true },
  { name: '.spalecontest', means: 'SpaleStudio workspace' },
  { name: '.claude', means: 'Claude Code settings' },
  { name: 'CLAUDE.md', means: 'Claude Code instructions' },
];

const SUFFIXES: readonly { readonly suffix: string; readonly means: string }[] = [
  { suffix: '.spv', means: 'SpaleStudio project' },
  { suffix: '.sln', means: 'Visual Studio solution' },
  { suffix: '.csproj', means: 'C# project' },
  { suffix: '.xcodeproj', means: 'Xcode project' },
];

export function markersIn(names: readonly string[]): ProjectMarker[] {
  const found: ProjectMarker[] = [];
  const taken = new Set<string>();

  const keep = (name: string, means: string) => {
    const key = name.toLowerCase();
    if (taken.has(key)) return;
    taken.add(key);
    found.push({ name, means });
  };

  for (const rule of MARKERS) {
    const hit = names.find((n) =>
      rule.exactCase ? n === rule.name : n.toLowerCase() === rule.name.toLowerCase(),
    );
    if (hit) keep(hit, rule.means);
  }
  for (const rule of SUFFIXES) {
    const hit = names.find((n) => n.toLowerCase().endsWith(rule.suffix) && n.length > rule.suffix.length);
    if (hit) keep(hit, rule.means);
  }
  return found;
}

interface Listing {
  names: string[];
  partial: boolean;
}

const api = () => window.spalestudio;

async function listNames(path: string): Promise<Listing | null> {
  const a = api();
  if (!a || !path.trim()) return null;

  if (a.fsListNames) {
    try {
      const names = await a.fsListNames(path);
      if (Array.isArray(names)) return { names, partial: false };
    } catch { }
  }

  if (a.fsReadDirectory) {
    try {
      const entries = (await a.fsReadDirectory(path)) as FileEntry[];
      if (Array.isArray(entries)) return { names: entries.map((e) => e.name), partial: false };
    } catch { }
  }

  if (a.pickerListFolders) {
    try {
      const listing = (await a.pickerListFolders(path)) as PickerListing;
      if (listing?.ok) {
        return { names: (listing.folders ?? []).map((f) => f.name), partial: true };
      }
    } catch { }
  }

  return null;
}

export async function readFolder(path: string): Promise<FolderReading> {
  const listing = await listNames(path);
  if (!listing) return { state: 'unreadable', markers: [], entries: 0 };

  const markers = markersIn(listing.names);
  const entries = listing.names.length;
  if (markers.length) return { state: 'found', markers, entries };
  if (listing.partial) return { state: 'partial', markers, entries };
  return { state: entries ? 'plain' : 'empty', markers, entries };
}

export function readingSentence(reading: FolderReading): string {
  switch (reading.state) {
    case 'empty':
      return 'Nothing here yet — an empty folder.';
    case 'plain':
      return reading.entries === 1
        ? 'No project files here — one other file.'
        : `No project files here — ${reading.entries} other files and folders.`;
    case 'partial':
      return 'Only the folders in here could be read.';
    case 'unreadable':
      return 'This folder could not be read.';
    default:
      return '';
  }
}
