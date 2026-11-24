import React, { useState, useMemo, useEffect, useRef } from 'react';
import { Eye, Code2, Columns, WrapText } from 'lucide-react';
import { marked } from 'marked';
import hljs from 'highlight.js/lib/core';
import javascript from 'highlight.js/lib/languages/javascript';
import typescript from 'highlight.js/lib/languages/typescript';
import xml from 'highlight.js/lib/languages/xml';
import css from 'highlight.js/lib/languages/css';
import json from 'highlight.js/lib/languages/json';
import python from 'highlight.js/lib/languages/python';
import cpp from 'highlight.js/lib/languages/cpp';
import c from 'highlight.js/lib/languages/c';
import java from 'highlight.js/lib/languages/java';
import sql from 'highlight.js/lib/languages/sql';
import yaml from 'highlight.js/lib/languages/yaml';
import markdownLang from 'highlight.js/lib/languages/markdown';
import bash from 'highlight.js/lib/languages/bash';
import shell from 'highlight.js/lib/languages/shell';
import plaintext from 'highlight.js/lib/languages/plaintext';
import { CodeEditor } from './CodeEditor';
import { escapeHtml, renderMarkdown } from '../../lib/sanitize-html';
import {useAutomationView,viewerChoice,viewerBoolean} from '../../lib/automation-view';

interface MarkdownViewerProps {
  filePath?: string;
  content: string;
  onChange?: (value: string) => void;
  onSave?: () => void;
  readOnly?: boolean;
}

hljs.registerLanguage('javascript', javascript);
hljs.registerLanguage('typescript', typescript);
hljs.registerLanguage('xml', xml);
hljs.registerLanguage('css', css);
hljs.registerLanguage('json', json);
hljs.registerLanguage('python', python);
hljs.registerLanguage('cpp', cpp);
hljs.registerLanguage('c', c);
hljs.registerLanguage('java', java);
hljs.registerLanguage('sql', sql);
hljs.registerLanguage('yaml', yaml);
hljs.registerLanguage('markdown', markdownLang);
hljs.registerLanguage('bash', bash);
hljs.registerLanguage('shell', shell);
hljs.registerLanguage('plaintext', plaintext);

hljs.registerAliases(['scss', 'less'], { languageName: 'css' });
hljs.registerAliases(['mdx'], { languageName: 'markdown' });

marked.use({
  renderer: {
    code({ text, lang }: { text: string; lang?: string }) {
      if (lang && hljs.getLanguage(lang)) {
        try {
          const highlighted = hljs.highlight(text, { language: lang, ignoreIllegals: true }).value;
          return `<pre class="md-code-block"><code class="hljs language-${escapeHtml(lang)}">${highlighted}</code></pre>`;
        } catch { }
      }
      return `<pre class="md-code-block"><code>${escapeHtml(text)}</code></pre>`;
    },
  },
});

type ViewMode = 'preview' | 'raw' | 'split';

export const MarkdownViewer: React.FC<MarkdownViewerProps> = ({
  filePath,
  content,
  onChange,
  onSave,
  readOnly = false,
}) => {
  const [viewMode, setViewMode] = useState<ViewMode>(readOnly ? 'preview' : 'split');
  const [wordWrap, setWordWrap] = useState(true);
  useAutomationView(filePath,'markdown',{mode:viewMode,wordWrap},{mode:v=>setViewMode(viewerChoice(v,['raw','preview','split'])),word_wrap:v=>setWordWrap(viewerBoolean(v))},content);
  const previewRef = useRef<HTMLDivElement>(null);

  const renderedHtml = useMemo(() => renderMarkdown(content), [content]);

  useEffect(() => {
    const el = previewRef.current;
    if (!el) return;

    const handleClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      const link = target.closest('a');
      if (link) {
        e.preventDefault();
        const href = link.getAttribute('href');
        if (!href || href === '#') return;
        try {
          const u = new URL(href, window.location.href);
          if (u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'mailto:') {
            window.open(href, '_blank', 'noopener,noreferrer');
          }
        } catch { }
      }
    };

    el.addEventListener('click', handleClick);
    return () => el.removeEventListener('click', handleClick);
  }, [renderedHtml]);

  return (
    <div className="md-viewer">
      <div className="md-toolbar">
        <div className="md-toolbar-group">
          <button
            className={`md-toolbar-btn ${viewMode === 'preview' ? 'active' : ''}`}
            onClick={() => setViewMode('preview')}
            title="Preview"
          >
            <Eye size={14} />
            <span>Preview</span>
          </button>
          <button
            className={`md-toolbar-btn ${viewMode === 'raw' ? 'active' : ''}`}
            onClick={() => setViewMode('raw')}
            title="Source"
          >
            <Code2 size={14} />
            <span>Source</span>
          </button>
          <button
            className={`md-toolbar-btn ${viewMode === 'split' ? 'active' : ''}`}
            onClick={() => setViewMode('split')}
            title="Split View"
          >
            <Columns size={14} />
            <span>Split</span>
          </button>
        </div>
        {(viewMode === 'raw' || viewMode === 'split') && (
          <div className="md-toolbar-group">
            <button
              className={`md-toolbar-btn ${wordWrap ? 'active' : ''}`}
              onClick={() => setWordWrap(!wordWrap)}
              title="Word Wrap"
            >
              <WrapText size={14} />
            </button>
          </div>
        )}
      </div>

      <div className={`md-content md-${viewMode}`}>
        {(viewMode === 'raw' || viewMode === 'split') && (
          <div className="md-editor-pane">
            <CodeEditor
              automationPath={filePath}
              content={content}
              language="markdown"
              readOnly={readOnly}
              onChange={onChange}
              onSave={onSave}
              wordWrap={wordWrap}
            />
          </div>
        )}
        {(viewMode === 'preview' || viewMode === 'split') && (
          <div
            ref={previewRef}
            className="md-preview"
            dangerouslySetInnerHTML={{ __html: renderedHtml }}
          />
        )}
      </div>
    </div>
  );
};
