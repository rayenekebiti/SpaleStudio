import { joinPath, namesBelow, reals, relativePath, within, type ProjectFolder } from './remote-files';

type Params = Record<string, unknown>;
type Method = (p: Params, conn: number) => Promise<unknown> | unknown;

const LOG_LIMIT = 50;
const LOG_MOST = 500;
const PATHS_MOST = 1_000;
const MESSAGE_MOST = 20_000;

const str = (value: unknown, most = 20_000): string => (typeof value === 'string' ? value.slice(0, most) : '');

interface Repo { root: string; real: string }

/** The repository that holds the folder, as the window's Git panel finds it; null when there is none. */
async function repoOf(folder: ProjectFolder): Promise<Repo | null> {
  const found = await window.spalestudio.gitDiscoverRepository(folder.path);
  if (!found?.isRepository || !found.repoRoot) return null;
  const [place] = await reals([found.repoRoot]);
  if (!place?.real) return null;
  // A repository kept in the home folder or at a drive's root would stage, discard and switch everything in it.
  if (place.wide) throw new Error('The Git repository around that folder is a whole drive or home folder; Git is not run on it from another computer.');
  return { root: found.repoRoot, real: place.real };
}

async function needRepo(folder: ProjectFolder): Promise<Repo> {
  const repo = await repoOf(folder);
  if (!repo) throw new Error('That folder is not in a Git repository.');
  return repo;
}

/**
 * Paths of git.* are the repository's own: relative to its root, as git.status and every other Git result names
 * them. When the folder is the repository's root, which is the usual case, that is the same as relative to the
 * folder. Each must still lead to a place inside the folder.
 */
async function gitPaths(folder: ProjectFolder, repo: Repo, list: unknown): Promise<string[]> {
  if (!Array.isArray(list) || !list.length) throw new Error('paths is a list of paths as git.status names them.');
  if (list.length > PATHS_MOST) throw new Error('At most 1000 paths at a time.');
  const rels = list.map((item: unknown) => {
    const rel = relativePath(item);
    if (!rel) throw new Error('Name each file: a path as git.status names it.');
    return rel;
  });
  const places = await reals(rels.map((rel) => joinPath(repo.root, rel)));
  if (places.some((place) => !place.real || !within(place.real, folder.real))) throw new Error('That path leads out of the folder.');
  return rels;
}

// Git reads [ in a path as a pattern that also matches other files; such a path is said to Git as itself.
const literal = (rel: string): string => (rel.includes('[') ? `:(literal)${rel}` : rel);

const BRANCH_NAME = /^(?!-)(?!.*\.\.)(?!.*@\{)(?!.*\/\/)(?!\/)(?!.*[/.]$)[^\x00-\x20~^:?*[\\\x7f]+$/;
function branchName(value: unknown): string {
  const name = str(value, 250).trim();
  if (!name || name === '@' || !BRANCH_NAME.test(name) || name.split('/').some((part) => part.startsWith('.') || part.endsWith('.lock'))) {
    throw new Error('That is not a name Git takes for a branch.');
  }
  return name;
}

export function remoteGitMethods(helpers: { folder: (value: unknown) => Promise<ProjectFolder> }): Record<string, Method> {
  const app = () => window.spalestudio;
  const withRepo = async (p: Params) => {
    const folder = await helpers.folder(p.folder);
    return { folder, repo: await needRepo(folder) };
  };
  return {
    'git.status': async (p) => {
      const repo = await repoOf(await helpers.folder(p.folder));
      if (!repo) return { repo: null, status: null };
      return { repo: repo.root, status: await app().gitGetStatus(repo.root) };
    },

    'git.diff': async (p) => {
      const { folder, repo } = await withRepo(p);
      const [path] = await gitPaths(folder, repo, [p.path]);
      return { diff: await app().gitGetDiff(repo.root, path, p.staged === true) };
    },

    'git.diffText': async (p) => {
      const { folder, repo } = await withRepo(p);
      // Without paths it is the folder's changes: all of them when the folder is the repository's root.
      const below = namesBelow(folder.real, repo.real) ?? [];
      const paths = p.paths === undefined || p.paths === null ? (below.length ? [relativeFrom(folder.real, below.length)] : []) : await gitPaths(folder, repo, p.paths);
      return app().gitGetDiffText(repo.root, { staged: p.staged === true, paths });
    },

    'git.log': async (p) => {
      const { repo } = await withRepo(p);
      const limit = typeof p.limit === 'number' && Number.isInteger(p.limit) && p.limit > 0 ? Math.min(p.limit, LOG_MOST) : LOG_LIMIT;
      return { commits: await app().gitGetLog(repo.root, limit) };
    },

    'git.commitDetail': async (p) => {
      const { repo } = await withRepo(p);
      const oid = str(p.oid, 200).trim();
      if (!oid) throw new Error('Say which commit: its hash from git.log.');
      return app().gitGetCommit(repo.root, oid);
    },

    'git.branches': async (p) => {
      const { repo } = await withRepo(p);
      return { branches: await app().gitGetBranches(repo.root) };
    },

    'git.stage': async (p) => {
      const { folder, repo } = await withRepo(p);
      if (p.paths === 'all') {
        // The window's Stage all for the repository's root; for a folder below it, everything in that folder only.
        const below = namesBelow(folder.real, repo.real) ?? [];
        return below.length ? app().gitAdd(repo.root, [literal(relativeFrom(folder.real, below.length))]) : app().gitAddAll(repo.root);
      }
      return app().gitAdd(repo.root, (await gitPaths(folder, repo, p.paths)).map(literal));
    },

    'git.unstage': async (p) => {
      const { folder, repo } = await withRepo(p);
      return app().gitUnstage(repo.root, (await gitPaths(folder, repo, p.paths)).map(literal));
    },

    'git.discard': async (p) => {
      const { folder, repo } = await withRepo(p);
      return app().gitDiscard(repo.root, (await gitPaths(folder, repo, p.paths)).map(literal));
    },

    'git.commit': async (p) => {
      const { repo } = await withRepo(p);
      const message = str(p.message, MESSAGE_MOST).trim();
      if (!message) throw new Error('A commit needs a message.');
      return app().gitCommit(repo.root, message);
    },

    'git.push': async (p) => {
      if (p.force === true) throw new Error('A forced push is not done from another computer.');
      const { repo } = await withRepo(p);
      return app().gitPush(repo.root, false);
    },

    'git.pull': async (p) => app().gitPull((await withRepo(p)).repo.root),

    'git.fetch': async (p) => app().gitFetch((await withRepo(p)).repo.root),

    'git.switch': async (p) => {
      const { repo } = await withRepo(p);
      const name = str(p.branch, 250).trim();
      // Only a branch Git lists: `git checkout` given a file's name would throw away that file's changes instead.
      const branches = await app().gitGetBranches(repo.root);
      const known = branches.some((branch) => branch.name === name || (branch.isRemote && branch.name.slice(branch.name.indexOf('/') + 1) === name));
      if (!name || !known) throw new Error('There is no branch of that name. git.branches lists them.');
      return app().gitSwitchBranch(repo.root, name);
    },

    'git.createBranch': async (p) => {
      const { repo } = await withRepo(p);
      return app().gitCreateBranch(repo.root, branchName(p.name), p.checkout === true);
    },
  };
}

/** The last `count` names of `path`, as written there, joined with `/`. */
function relativeFrom(path: string, count: number): string {
  return path.split(/[\\/]+/).filter(Boolean).slice(-count).join('/');
}
