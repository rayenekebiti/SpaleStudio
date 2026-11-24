import React, { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import { Code2, Eye, Columns, RefreshCw } from 'lucide-react';
import { CodeEditor } from './CodeEditor';
import {useAutomationView,viewerChoice} from '../../lib/automation-view';

interface HtmlPreviewProps {
  content: string;
  filePath: string;
  readOnly?: boolean;
  onChange?: (content: string) => void;
  onSave?: () => void;
}

type ViewMode = 'code' | 'preview' | 'split';

function resolveLocalPaths(html: string, basePath: string): string {
  const normalizedBase = basePath.replace(/\\/g, '/').replace(/\/?$/, '/');

  return html.replace(
    /((?:src|href)\s*=\s*["'])([^"']+)(["'])/gi,
    (match, prefix: string, url: string, suffix: string) => {
      const trimmed = url.trim();

      if (
        trimmed.startsWith('http://') ||
        trimmed.startsWith('https://') ||
        trimmed.startsWith('data:') ||
        trimmed.startsWith('//') ||
        trimmed.startsWith('mailto:') ||
        trimmed.startsWith('#') ||
        trimmed.startsWith('file://')
      ) {
        return match;
      }

      const absolutePath = normalizedBase + trimmed.replace(/\\/g, '/');
      return `${prefix}file://${absolutePath}${suffix}`;
    }
  );
}

export const HtmlPreview: React.FC<HtmlPreviewProps> = ({
  content,
  filePath,
  readOnly = false,
  onChange,
  onSave,
}) => {
  const [viewMode, setViewMode] = useState<ViewMode>('split');
  useAutomationView(filePath,'html',{mode:viewMode},{mode:v=>setViewMode(viewerChoice(v,['code','preview','split']))},content);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [previewHtml, setPreviewHtml] = useState<string>('');

  const basePath = useMemo(() => {
    const normalized = filePath.replace(/\\/g, '/');
    const lastSlash = normalized.lastIndexOf('/');
    return lastSlash >= 0 ? normalized.substring(0, lastSlash) : normalized;
  }, [filePath]);

  const resolvedContent = useMemo(() => {
    return resolveLocalPaths(content, basePath);
  }, [content, basePath]);

  useEffect(() => {
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }

    debounceTimerRef.current = setTimeout(() => {
      setPreviewHtml(resolvedContent);
    }, 500);

    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
    };
  }, [resolvedContent]);

  useEffect(() => {
    setPreviewHtml(resolveLocalPaths(content, basePath));
  }, []);

  const handleRefresh = useCallback(() => {
    setPreviewHtml('');
    requestAnimationFrame(() => {
      setPreviewHtml(resolveLocalPaths(content, basePath));
    });
  }, [content, basePath]);

  const renderCodeEditor = () => (
    <CodeEditor
      automationPath={filePath}
      content={content}
      language="html"
      readOnly={readOnly}
      onChange={onChange}
      onSave={onSave}
    />
  );

  const renderPreview = () => (
    <div className="hp-preview-pane">
      <div className="hp-preview-header">
        <span className="hp-preview-label">Preview</span>
        <button
          className="hp-refresh-btn"
          onClick={handleRefresh}
          title="Refresh preview"
        >
          <RefreshCw size={12} />
        </button>
      </div>
      <iframe
        ref={iframeRef}
        className="hp-iframe"
        sandbox="allow-scripts"
        srcDoc={previewHtml}
        title="HTML Preview"
      />
    </div>
  );

  return (
    <div className="hp-container">
      <div className="hp-toolbar">
        <div className="hp-toolbar-group">
          <button
            className={`hp-mode-btn ${viewMode === 'code' ? 'active' : ''}`}
            onClick={() => setViewMode('code')}
            title="Code"
          >
            <Code2 size={14} />
            <span>Code</span>
          </button>
          <button
            className={`hp-mode-btn ${viewMode === 'preview' ? 'active' : ''}`}
            onClick={() => setViewMode('preview')}
            title="Preview"
          >
            <Eye size={14} />
            <span>Preview</span>
          </button>
          <button
            className={`hp-mode-btn ${viewMode === 'split' ? 'active' : ''}`}
            onClick={() => setViewMode('split')}
            title="Split View"
          >
            <Columns size={14} />
            <span>Split</span>
          </button>
        </div>
      </div>

      <div className="hp-content">
        {viewMode === 'code' && (
          <div className="hp-code-pane">
            {renderCodeEditor()}
          </div>
        )}

        {viewMode === 'preview' && renderPreview()}

        {viewMode === 'split' && (
          <div className="hp-split">
            <div className="hp-code-pane">
              {renderCodeEditor()}
            </div>
            <div className="hp-divider" />
            {renderPreview()}
          </div>
        )}
      </div>
    </div>
  );
};
