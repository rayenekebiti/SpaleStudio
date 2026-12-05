export interface FileIconInfo {
  color: string;
  label: string;
}

const EXTENSION_ICONS: Record<string, FileIconInfo> = {
  '.js': { color: '#f7df1e', label: 'JS' },
  '.jsx': { color: '#61dafb', label: 'JSX' },
  '.ts': { color: '#3178c6', label: 'TS' },
  '.tsx': { color: '#3178c6', label: 'TSX' },
  '.mjs': { color: '#f7df1e', label: 'MJS' },
  '.cjs': { color: '#f7df1e', label: 'CJS' },

  '.html': { color: '#e34c26', label: 'HTML' },
  '.css': { color: '#1572b6', label: 'CSS' },
  '.scss': { color: '#c6538c', label: 'SCSS' },
  '.less': { color: '#1d365d', label: 'LESS' },
  '.svg': { color: '#ffb13b', label: 'SVG' },

  '.json': { color: '#a8b1c2', label: 'JSON' },
  '.yaml': { color: '#cb171e', label: 'YAML' },
  '.yml': { color: '#cb171e', label: 'YML' },
  '.xml': { color: '#f16529', label: 'XML' },
  '.toml': { color: '#9c4121', label: 'TOML' },
  '.ini': { color: '#8b949e', label: 'INI' },
  '.env': { color: '#ecd53f', label: 'ENV' },
  '.csv': { color: '#237346', label: 'CSV' },

  '.py': { color: '#3776ab', label: 'PY' },
  '.rb': { color: '#cc342d', label: 'RB' },
  '.go': { color: '#00add8', label: 'GO' },
  '.rs': { color: '#dea584', label: 'RS' },
  '.java': { color: '#b07219', label: 'JAVA' },
  '.kt': { color: '#a97bff', label: 'KT' },
  '.c': { color: '#555555', label: 'C' },
  '.cpp': { color: '#f34b7d', label: 'C++' },
  '.h': { color: '#555555', label: 'H' },
  '.hpp': { color: '#f34b7d', label: 'HPP' },
  '.cs': { color: '#178600', label: 'C#' },
  '.swift': { color: '#f05138', label: 'SWIFT' },
  '.php': { color: '#4f5d95', label: 'PHP' },
  '.sql': { color: '#e38c00', label: 'SQL' },
  '.sh': { color: '#89e051', label: 'SH' },
  '.bash': { color: '#89e051', label: 'BASH' },
  '.ps1': { color: '#012456', label: 'PS1' },
  '.bat': { color: '#c1f12e', label: 'BAT' },
  '.lua': { color: '#000080', label: 'LUA' },
  '.r': { color: '#198ce7', label: 'R' },
  '.dart': { color: '#00b4ab', label: 'DART' },

  '.md': { color: '#083fa1', label: 'MD' },
  '.mdx': { color: '#083fa1', label: 'MDX' },
  '.txt': { color: '#8b949e', label: 'TXT' },
  '.log': { color: '#8b949e', label: 'LOG' },
  '.pdf': { color: '#fb3449', label: 'PDF' },
  '.doc': { color: '#2b579a', label: 'DOC' },
  '.docx': { color: '#2b579a', label: 'DOCX' },
  '.ppt': { color: '#d24726', label: 'PPT' },
  '.pptx': { color: '#d24726', label: 'PPTX' },
  '.xls': { color: '#217346', label: 'XLS' },
  '.xlsx': { color: '#217346', label: 'XLSX' },

  '.png': { color: '#a4c639', label: 'PNG' },
  '.jpg': { color: '#a4c639', label: 'JPG' },
  '.jpeg': { color: '#a4c639', label: 'JPEG' },
  '.gif': { color: '#a4c639', label: 'GIF' },
  '.webp': { color: '#a4c639', label: 'WEBP' },
  '.ico': { color: '#a4c639', label: 'ICO' },
  '.bmp': { color: '#a4c639', label: 'BMP' },

  '.zip': { color: '#e3a21a', label: 'ZIP' },
  '.rar': { color: '#e3a21a', label: 'RAR' },
  '.tar': { color: '#e3a21a', label: 'TAR' },
  '.gz': { color: '#e3a21a', label: 'GZ' },
  '.7z': { color: '#e3a21a', label: '7Z' },
  '.bz2': { color: '#e3a21a', label: 'BZ2' },
  '.xz': { color: '#e3a21a', label: 'XZ' },
  '.iso': { color: '#8b6cc1', label: 'ISO' },
  '.cab': { color: '#e3a21a', label: 'CAB' },
  '.tgz': { color: '#e3a21a', label: 'TGZ' },

  '.lock': { color: '#8b949e', label: 'LOCK' },
  '.gitignore': { color: '#f05032', label: 'GIT' },
  '.dockerignore': { color: '#2496ed', label: 'DOCK' },
  '.dockerfile': { color: '#2496ed', label: 'DOCK' },
};

const FILENAME_ICONS: Record<string, FileIconInfo> = {
  'package.json': { color: '#cb3837', label: 'NPM' },
  'tsconfig.json': { color: '#3178c6', label: 'TS' },
  'vite.config.ts': { color: '#646cff', label: 'VITE' },
  'vite.config.js': { color: '#646cff', label: 'VITE' },
  '.gitignore': { color: '#f05032', label: 'GIT' },
  '.env': { color: '#ecd53f', label: 'ENV' },
  '.env.local': { color: '#ecd53f', label: 'ENV' },
  'dockerfile': { color: '#2496ed', label: 'DOCK' },
  'docker-compose.yml': { color: '#2496ed', label: 'DOCK' },
  'readme.md': { color: '#083fa1', label: 'MD' },
  'license': { color: '#8b949e', label: 'LIC' },
};

export function getFileIcon(fileName: string, extension: string): FileIconInfo {
  const lowerName = fileName.toLowerCase();
  if (FILENAME_ICONS[lowerName]) return FILENAME_ICONS[lowerName];
  const ext = extension.startsWith('.') ? extension : `.${extension}`;
  return EXTENSION_ICONS[ext.toLowerCase()] || { color: '#8b949e', label: ext.replace('.', '').toUpperCase().slice(0, 4) || 'FILE' };
}

export function getFolderColor(name: string): string {
  const specialFolders: Record<string, string> = {
    'src': '#58a6ff',
    'node_modules': '#8b949e',
    '.git': '#f05032',
    'dist': '#e3a21a',
    'build': '#e3a21a',
    'public': '#a4c639',
    'assets': '#a4c639',
    'components': '#61dafb',
    'pages': '#61dafb',
    'styles': '#1572b6',
    'test': '#3fb950',
    'tests': '#3fb950',
    '__tests__': '#3fb950',
    'lib': '#c792ea',
    'utils': '#c792ea',
    'hooks': '#61dafb',
    'stores': '#f7df1e',
    'types': '#3178c6',
    'config': '#a8b1c2',
  };
  return specialFolders[name.toLowerCase()] || 'var(--accent-primary)';
}
