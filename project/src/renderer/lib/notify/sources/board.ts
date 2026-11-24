import type { BoardStatus, BoardTask } from '../../../../shared/types';
import { noteUserAction, raise } from '../centre';
import { boardAddedPhrase, boardMovePhrase, oneLine } from '../phrasing';


const POLL_MS = 15_000;

let watchedProject: string | null = null;

let previous = new Map<string, { status: BoardStatus; title: string }>();

let seeded = false;

export function watchBoardProject(projectId: string | null): void {
  if (projectId === watchedProject) return;
  watchedProject = projectId;
  previous = new Map();
  seeded = false;
}

export function noteBoardUserAction(taskId: string): void {
  noteUserAction('board', taskId);
}

type Visible = () => boolean;

async function poll(boardOnScreen: Visible): Promise<void> {
  const projectId = watchedProject;
  if (!projectId) return;
  if (typeof document !== 'undefined' && !document.hasFocus()) return;
  if (boardOnScreen()) return;

  let tasks: BoardTask[];
  try {
    tasks = await window.spalestudio.boardTasksGet(projectId);
  } catch {
    return;
  }
  if (watchedProject !== projectId || !Array.isArray(tasks)) return;

  const next = new Map<string, { status: BoardStatus; title: string }>();
  for (const t of tasks) next.set(t.id, { status: t.status, title: t.title });

  if (!seeded) {
    previous = next;
    seeded = true;
    return;
  }

  for (const [id, now] of next) {
    const before = previous.get(id);

    if (!before) {
      const phrase = boardAddedPhrase();
      raise({
        source: 'board',
        kind: phrase.kind,
        subject: id,
        actor: oneLine(now.title, 60),
        predicate: phrase.predicate,
        target: { surface: 'board', entityId: id },
        collapseNoun: 'tasks',
      });
      continue;
    }

    if (before.status === now.status) continue;
    const phrase = boardMovePhrase(now.status);
    if (!phrase) continue;
    raise({
      source: 'board',
      kind: phrase.kind,
      subject: id,
      actor: oneLine(now.title, 60),
      predicate: phrase.predicate,
      target: { surface: 'board', entityId: id },
      collapseNoun: 'tasks',
    });
  }

  previous = next;
}

export function wireBoardNotifications(boardOnScreen: Visible): () => void {
  const timer = setInterval(() => { void poll(boardOnScreen); }, POLL_MS);
  return () => clearInterval(timer);
}
