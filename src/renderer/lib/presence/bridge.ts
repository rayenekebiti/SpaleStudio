export interface FsTreeFileEvent {
  watchId: string;
  path: string;
  at: number;
  kind: string;
  dropped?: number;
}

declare module '../../../shared/types' {
  interface IpcApi {
    fsWatchTreeFiles?: (
      watchId: string,
      on: boolean,
    ) => Promise<{ success: boolean; files?: boolean; error?: string }>;
    onFsTreeFile?: (cb: (e: FsTreeFileEvent) => void) => () => void;
  }
}
