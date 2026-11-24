export type ViewerType =
  | 'code'
  | 'markdown'
  | 'image'
  | 'pdf'
  | 'csv'
  | 'office'
  | 'html-preview'
  | 'video'
  | 'audio'
  | 'zip'
  | 'unsupported';

const VIEWER_MAP: Record<string, ViewerType> = {
  '.js': 'code',
  '.jsx': 'code',
  '.ts': 'code',
  '.tsx': 'code',
  '.mjs': 'code',
  '.cjs': 'code',
  '.html': 'html-preview',
  '.htm': 'html-preview',
  '.css': 'code',
  '.scss': 'code',
  '.less': 'code',
  '.json': 'code',
  '.xml': 'code',
  '.yaml': 'code',
  '.yml': 'code',
  '.toml': 'code',
  '.ini': 'code',
  '.env': 'code',
  '.py': 'code',
  '.rb': 'code',
  '.go': 'code',
  '.rs': 'code',
  '.java': 'code',
  '.kt': 'code',
  '.c': 'code',
  '.cpp': 'code',
  '.h': 'code',
  '.hpp': 'code',
  '.cs': 'code',
  '.swift': 'code',
  '.php': 'code',
  '.sql': 'code',
  '.sh': 'code',
  '.bash': 'code',
  '.ps1': 'code',
  '.bat': 'code',
  '.lua': 'code',
  '.r': 'code',
  '.dart': 'code',
  '.txt': 'code',
  '.log': 'code',
  '.gitignore': 'code',
  '.dockerignore': 'code',
  '.editorconfig': 'code',
  '.lock': 'code',

  '.md': 'markdown',
  '.mdx': 'markdown',

  '.csv': 'csv',
  '.tsv': 'csv',

  '.png': 'image',
  '.jpg': 'image',
  '.jpeg': 'image',
  '.gif': 'image',
  '.webp': 'image',
  '.svg': 'image',
  '.bmp': 'image',
  '.ico': 'image',

  '.pdf': 'pdf',

  '.mp4': 'video',
  '.webm': 'video',
  '.mov': 'video',
  '.ogv': 'video',

  '.mp3': 'audio',
  '.wav': 'audio',
  '.ogg': 'audio',
  '.m4a': 'audio',
  '.flac': 'audio',
  '.aac': 'audio',

  '.zip': 'zip',
  '.7z': 'zip',
  '.rar': 'zip',
  '.tar': 'zip',
  '.gz': 'zip',
  '.bz2': 'zip',
  '.xz': 'zip',
  '.iso': 'zip',
  '.cab': 'zip',
  '.tgz': 'zip',

  '.doc': 'office',
  '.docx': 'office',
  '.ppt': 'office',
  '.pptx': 'office',
  '.xls': 'office',
  '.xlsx': 'office',
};

export function getViewerType(extension: string): ViewerType {
  const ext = extension.startsWith('.') ? extension : `.${extension}`;
  return VIEWER_MAP[ext.toLowerCase()] || 'unsupported';
}

export function isEditable(extension: string): boolean {
  const type = getViewerType(extension);
  return type === 'code' || type === 'markdown' || type === 'csv';
}

export function getLanguageFromExtension(extension: string): string {
  const ext = extension.startsWith('.') ? extension.toLowerCase() : `.${extension.toLowerCase()}`;
  const langMap: Record<string, string> = {
    '.js': 'javascript',
    '.jsx': 'jsx',
    '.ts': 'typescript',
    '.tsx': 'tsx',
    '.mjs': 'javascript',
    '.cjs': 'javascript',
    '.html': 'html',
    '.css': 'css',
    '.scss': 'css',
    '.less': 'css',
    '.json': 'json',
    '.xml': 'xml',
    '.yaml': 'yaml',
    '.yml': 'yaml',
    '.py': 'python',
    '.c': 'cpp',
    '.cpp': 'cpp',
    '.h': 'cpp',
    '.hpp': 'cpp',
    '.java': 'java',
    '.sql': 'sql',
    '.md': 'markdown',
    '.mdx': 'markdown',
    '.sh': 'shell',
    '.bash': 'shell',
  };
  return langMap[ext] || 'text';
}

export function formatFileSize(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(1))} ${sizes[i]}`;
}
