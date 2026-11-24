import React from 'react';
import { FileQuestion, ExternalLink, FolderOpen, Copy, File } from 'lucide-react';
import { formatFileSize } from './ViewerRegistry';
import { getFileIcon } from './file-icons';

interface UnsupportedViewerProps {
  filePath: string;
  extension: string;
  fileSize: number;
}

export const UnsupportedViewer: React.FC<UnsupportedViewerProps> = ({
  filePath,
  extension,
  fileSize,
}) => {
  const fileName = filePath.split(/[/\\]/).pop() || 'Unknown file';
  const icon = getFileIcon(fileName, extension);

  return (
    <div className="unsupported-viewer">
      <div className="unsupported-content">
        <div className="unsupported-icon" style={{ color: icon.color }}>
          <FileQuestion size={56} />
        </div>
        <h3 className="unsupported-title">Preview not available</h3>
        <p className="unsupported-desc">
          This file type ({extension || 'unknown'}) cannot be previewed in SpaleStudio.
        </p>

        <div className="unsupported-meta">
          <div className="unsupported-meta-row">
            <File size={14} />
            <span className="unsupported-meta-label">Name</span>
            <span className="unsupported-meta-value">{fileName}</span>
          </div>
          <div className="unsupported-meta-row">
            <span className="unsupported-meta-label">Extension</span>
            <span className="unsupported-meta-value">{extension || 'none'}</span>
          </div>
          <div className="unsupported-meta-row">
            <span className="unsupported-meta-label">Size</span>
            <span className="unsupported-meta-value">{formatFileSize(fileSize)}</span>
          </div>
          <div className="unsupported-meta-row">
            <span className="unsupported-meta-label">Path</span>
            <span className="unsupported-meta-value unsupported-meta-path">{filePath}</span>
          </div>
        </div>

        <div className="unsupported-actions">
          <button
            className="btn btn-primary btn-sm"
            onClick={() => window.spalestudio.fsOpenExternal(filePath)}
          >
            <ExternalLink size={14} /> Open Externally
          </button>
          <button
            className="btn btn-secondary btn-sm"
            onClick={() => window.spalestudio.fsReveal(filePath)}
          >
            <FolderOpen size={14} /> Reveal in Folder
          </button>
          <button
            className="btn btn-secondary btn-sm"
            onClick={() => navigator.clipboard.writeText(filePath)}
          >
            <Copy size={14} /> Copy Path
          </button>
        </div>
      </div>
    </div>
  );
};
