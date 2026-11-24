import { useFileExplorerStore, type OpenFile } from '../stores/file-explorer-store';
import { useEditorAssistStore } from '../stores/editor-assist-store';

export function adoptFloatingEditors(config: any): OpenFile[] {
  const incoming: unknown = config?.editorFiles;
  if (!Array.isArray(incoming) || incoming.length > 256) throw new Error('The detached editor did not provide its open files.');
  let bytes = 0;
  const paths = new Set<string>();
  const files = incoming.map((value: any): OpenFile => {
    if (!value || typeof value.path !== 'string' || !value.path || paths.has(value.path.toLowerCase())
      || typeof value.name !== 'string' || typeof value.extension !== 'string'
      || typeof value.content !== 'string' || typeof value.originalContent !== 'string'
      || typeof value.encoding !== 'string' || typeof value.isBinary !== 'boolean'
      || typeof value.isReadOnly !== 'boolean' || typeof value.isDirty !== 'boolean'
      || !Number.isFinite(value.size) || !Number.isFinite(value.modifiedAt)) {
      throw new Error('A detached editor buffer could not be transferred safely.');
    }
    paths.add(value.path.toLowerCase());
    bytes += 2 * (value.content.length + value.originalContent.length);
    if (bytes > 32 * 1024 * 1024) throw new Error('These editor buffers are too large to transfer together. Save them before returning the window.');
    return { ...value };
  });
  const existing = useFileExplorerStore.getState().openFiles;
  for (const file of files) {
    const old = existing.find(open => open.path.toLowerCase() === file.path.toLowerCase());
    if (old?.isDirty && old.content !== file.content) throw new Error(`Both windows have different unsaved changes in ${file.name}. Keep both windows open until they are saved.`);
  }
  useFileExplorerStore.setState({
    openFiles: [...existing.filter(file => !paths.has(file.path.toLowerCase())), ...files],
    activeFilePath: files.some(file => file.path === config.activeFilePath) ? config.activeFilePath
      : files[0]?.path ?? useFileExplorerStore.getState().activeFilePath,
  });
  for (const file of files) {
    window.spalestudio.fsWatchFile(file.path);
    const assist = config.editorAssist?.openFor?.[file.path];
    if (typeof assist === 'boolean') useEditorAssistStore.getState().setOpen(file.path, assist);
  }
  if (typeof config.editorAssist?.width === 'number') useEditorAssistStore.getState().setWidth(config.editorAssist.width);
  return files;
}
