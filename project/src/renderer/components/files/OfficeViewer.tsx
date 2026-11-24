import React, { useState, useEffect } from 'react';
import { FileText, ExternalLink, Download, AlertCircle, Table, Presentation } from 'lucide-react';
import { sanitizeHtml } from '../../lib/sanitize-html';
import { formatFileSize } from './ViewerRegistry';
import { PowerPointViewer } from './PowerPointViewer';
import { useAutomationView, viewerChoice } from '../../lib/automation-view';

interface OfficeViewerProps {
  content: string;
  extension: string;
  filePath: string;
  fileSize: number;
}

export const OfficeViewer: React.FC<OfficeViewerProps> = ({
  content,
  extension,
  filePath,
  fileSize,
}) => {
  const ext = extension.startsWith('.') ? extension : `.${extension}`;
  const isPptx = ext === '.pptx';

  if (isPptx) {
    return <PowerPointViewer content={content} filePath={filePath} fileSize={fileSize} />;
  }

  return <OfficeDocViewer content={content} extension={extension} filePath={filePath} fileSize={fileSize} />;
};


const OfficeDocViewer: React.FC<OfficeViewerProps> = ({
  content,
  extension,
  filePath,
  fileSize,
}) => {
  const [renderedContent, setRenderedContent] = useState<string | null>(null);
  const [sheetData, setSheetData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const ext = extension.startsWith('.') ? extension : `.${extension}`;
  const isDocx = ext === '.docx' || ext === '.doc';
  const isXlsx = ext === '.xlsx' || ext === '.xls';
  const isPptx = ext === '.pptx' || ext === '.ppt';

  useAutomationView(isXlsx ? undefined : filePath, 'office-document', {
    format: ext, loading, error, readOnly: true,
  }, {}, content);

  useEffect(() => {
    let cancelled = false;

    const loadContent = async () => {
      setLoading(true);
      setError(null);

      try {
        const binaryString = atob(content);
        const bytes = new Uint8Array(binaryString.length);
        for (let i = 0; i < binaryString.length; i++) {
          bytes[i] = binaryString.charCodeAt(i);
        }
        const arrayBuffer = bytes.buffer;

        if (isDocx) {
          const mammoth = await import('mammoth');
          const result = await mammoth.convertToHtml({ arrayBuffer });
          if (!cancelled) {
            setRenderedContent(sanitizeHtml(result.value));
          }
        } else if (isXlsx) {
          const ExcelJS = (await import('exceljs')).default;
          const workbook = new ExcelJS.Workbook();
          await workbook.xlsx.load(arrayBuffer);
          const sheetNames: string[] = [];
          const sheets: Record<string, any[]> = {};
          workbook.eachSheet((ws) => {
            sheetNames.push(ws.name);
            const rows: any[][] = [];
            ws.eachRow({ includeEmpty: true }, (row) => {
              const cells: any[] = [];
              const values = Array.isArray(row.values) ? row.values.slice(1) : [];
              for (const v of values) {
                if (v && typeof v === 'object' && 'richText' in (v as any)) {
                  cells.push((v as any).richText.map((rt: any) => rt.text).join(''));
                } else if (v && typeof v === 'object' && 'text' in (v as any)) {
                  cells.push((v as any).text);
                } else if (v && typeof v === 'object' && 'result' in (v as any)) {
                  cells.push((v as any).result);
                } else {
                  cells.push(v ?? null);
                }
              }
              rows.push(cells);
            });
            sheets[ws.name] = rows;
          });
          if (!cancelled) setSheetData({ names: sheetNames, sheets });
        } else if (isPptx) {
          if (!cancelled) setError('PowerPoint preview is not available in-app. Use "Open Externally" to view this file.');
        } else if (ext === '.doc' || ext === '.xls' || ext === '.ppt') {
          if (!cancelled) setError(`Legacy ${ext} format preview is limited. Use "Open Externally" for best results.`);
        }
      } catch (err: any) {
        if (!cancelled) setError(`Failed to render: ${err.message}`);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    loadContent();
    return () => { cancelled = true; };
  }, [content, extension]);

  const handleOpenExternal = () => {
    window.spalestudio.fsOpenExternal(filePath);
  };

  const handleReveal = () => {
    window.spalestudio.fsReveal(filePath);
  };

  if (loading) {
    return (
      <div className="office-viewer">
        <div className="office-loading">Loading document...</div>
      </div>
    );
  }

  if (isDocx && renderedContent) {
    return (
      <div className="office-viewer">
        <div className="office-toolbar">
          <div className="office-toolbar-group">
            <FileText size={14} />
            <span>Word Document</span>
            <span className="office-toolbar-size">{formatFileSize(fileSize)}</span>
          </div>
          <div className="office-toolbar-group">
            <button className="office-toolbar-btn" onClick={handleOpenExternal}>
              <ExternalLink size={14} /> Open Externally
            </button>
          </div>
        </div>
        <div className="office-content office-docx">
          <div
            className="office-docx-body"
            dangerouslySetInnerHTML={{ __html: renderedContent }}
          />
        </div>
      </div>
    );
  }

  if (isXlsx && sheetData) {
    return <SpreadsheetView data={sheetData} filePath={filePath} fileSize={fileSize} onOpenExternal={handleOpenExternal} />;
  }

  return (
    <div className="office-viewer">
      <div className="office-fallback">
        <div className="office-fallback-icon">
          {isDocx && <FileText size={48} />}
          {isXlsx && <Table size={48} />}
          {isPptx && <Presentation size={48} />}
          {!isDocx && !isXlsx && !isPptx && <FileText size={48} />}
        </div>
        {error && (
          <div className="office-fallback-msg">
            <AlertCircle size={16} />
            <span>{error}</span>
          </div>
        )}
        <div className="office-fallback-info">
          <p className="office-fallback-name">{filePath.split(/[/\\]/).pop()}</p>
          <p className="office-fallback-meta">{ext.toUpperCase().replace('.', '')} Document &middot; {formatFileSize(fileSize)}</p>
        </div>
        <div className="office-fallback-actions">
          <button className="btn btn-primary btn-sm" onClick={handleOpenExternal}>
            <ExternalLink size={14} /> Open Externally
          </button>
          <button className="btn btn-secondary btn-sm" onClick={handleReveal}>
            Reveal in Folder
          </button>
        </div>
      </div>
    </div>
  );
};


const SpreadsheetView: React.FC<{
  data: { names: string[]; sheets: Record<string, any[]> };
  filePath: string;
  fileSize: number;
  onOpenExternal: () => void;
}> = ({ data, filePath, fileSize, onOpenExternal }) => {
  const [activeSheet, setActiveSheet] = useState(data.names[0]);
  const selectedSheet = data.names.includes(activeSheet) ? activeSheet : data.names[0];
  const rows = data.sheets[selectedSheet] || [];
  const headers = rows[0] || [];
  const dataRows = rows.slice(1);

  useAutomationView(filePath, 'spreadsheet', {
    sheet: selectedSheet ?? null, sheets: data.names, rows: dataRows.length,
    columns: headers.length, displayedRows: Math.min(1000, dataRows.length), readOnly: true,
  }, data.names.length ? {
    sheet: value => setActiveSheet(viewerChoice(value, data.names)),
  } : {}, data);

  return (
    <div className="office-viewer">
      <div className="office-toolbar">
        <div className="office-toolbar-group">
          <Table size={14} />
          <span>Spreadsheet</span>
          <span className="office-toolbar-size">{formatFileSize(fileSize)}</span>
        </div>
        <div className="office-toolbar-group">
          <button className="office-toolbar-btn" onClick={onOpenExternal}>
            <ExternalLink size={14} /> Open Externally
          </button>
        </div>
      </div>

      {data.names.length > 1 && (
        <div className="office-sheet-tabs">
          {data.names.map(name => (
            <button
              key={name}
              className={`office-sheet-tab ${selectedSheet === name ? 'active' : ''}`}
              onClick={() => setActiveSheet(name)}
            >
              {name}
            </button>
          ))}
        </div>
      )}

      <div className="csv-table-container">
        <table className="csv-table">
          <thead>
            <tr>
              <th className="csv-row-num">#</th>
              {(headers as any[]).map((h: any, i: number) => (
                <th key={i} className="csv-header-cell">{String(h ?? '')}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {dataRows.slice(0, 1000).map((row: any[], ri: number) => (
              <tr key={ri}>
                <td className="csv-row-num">{ri + 1}</td>
                {(headers as any[]).map((_: any, ci: number) => (
                  <td key={ci} className="csv-cell">{String(row[ci] ?? '')}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {dataRows.length > 1000 && (
          <div className="csv-truncated">Showing first 1,000 of {dataRows.length} rows</div>
        )}
      </div>
    </div>
  );
};
