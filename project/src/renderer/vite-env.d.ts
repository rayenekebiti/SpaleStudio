interface ImportMetaEnv {
  readonly DEV: boolean;
  readonly PROD: boolean;
  readonly MODE: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
  glob<T>(pattern: string, options: { query?: string; import?: string; eager: true }): Record<string, T>;
  glob<T>(pattern: string, options: { query?: string; import?: string; eager?: false }): Record<string, () => Promise<T>>;
}
