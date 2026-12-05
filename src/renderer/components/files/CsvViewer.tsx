import React, { useMemo, useState } from 'react';
import { Table, Code2, ArrowUpDown } from 'lucide-react';
import { CodeEditor } from './CodeEditor';
import {useAutomationView,viewerChoice,viewerNumber} from '../../lib/automation-view';

interface CsvViewerProps {
  filePath?: string;
  content: string;
  onChange?: (value: string) => void;
  onSave?: () => void;
  readOnly?: boolean;
}

function parseCSV(text: string): string[][] {
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    const nextChar = text[i + 1];

    if (inQuotes) {
      if (char === '"' && nextChar === '"') {
        currentField += '"';
        i++;
      } else if (char === '"') {
        inQuotes = false;
      } else {
        currentField += char;
      }
    } else {
      if (char === '"') {
        inQuotes = true;
      } else if (char === ',') {
        currentRow.push(currentField);
        currentField = '';
      } else if (char === '\n' || (char === '\r' && nextChar === '\n')) {
        currentRow.push(currentField);
        currentField = '';
        rows.push(currentRow);
        currentRow = [];
        if (char === '\r') i++;
      } else {
        currentField += char;
      }
    }
  }

  if (currentField || currentRow.length > 0) {
    currentRow.push(currentField);
    rows.push(currentRow);
  }

  return rows;
}

export const CsvViewer: React.FC<CsvViewerProps> = ({ content, onChange, onSave, readOnly, filePath }) => {
  const [viewMode, setViewMode] = useState<'table' | 'raw'>('table');
  const [sortCol, setSortCol] = useState<number | null>(null);
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  useAutomationView(filePath,'csv',{mode:viewMode,sortCol,sortDir},{mode:v=>setViewMode(viewerChoice(v,['table','raw'])),sort_column:v=>setSortCol(v===null?null:viewerNumber(v,0,Math.max(0,(parseCSV(content)[0]?.length??0)-1))),sort_direction:v=>setSortDir(viewerChoice(v,['asc','desc']))},content);

  const rows = useMemo(() => parseCSV(content), [content]);
  const headers = rows[0] || [];
  const dataRows = rows.slice(1);

  const sortedRows = useMemo(() => {
    if (sortCol === null) return dataRows;
    return [...dataRows].sort((a, b) => {
      const va = a[sortCol] || '';
      const vb = b[sortCol] || '';
      const numA = parseFloat(va);
      const numB = parseFloat(vb);
      if (!isNaN(numA) && !isNaN(numB)) {
        return sortDir === 'asc' ? numA - numB : numB - numA;
      }
      return sortDir === 'asc' ? va.localeCompare(vb) : vb.localeCompare(va);
    });
  }, [dataRows, sortCol, sortDir]);

  const handleSort = (col: number) => {
    if (sortCol === col) {
      setSortDir(d => d === 'asc' ? 'desc' : 'asc');
    } else {
      setSortCol(col);
      setSortDir('asc');
    }
  };

  if (viewMode === 'raw') {
    return (
      <div className="csv-viewer">
        <div className="csv-toolbar">
          <button className={`csv-toolbar-btn active`} onClick={() => setViewMode('table')}>
            <Table size={14} /> Table
          </button>
          <button className={`csv-toolbar-btn`}>
            <Code2 size={14} /> Raw
          </button>
          <span className="csv-toolbar-info">{dataRows.length} rows, {headers.length} columns</span>
        </div>
        <CodeEditor automationPath={filePath} content={content} language="text" onChange={onChange} onSave={onSave} readOnly={readOnly} />
      </div>
    );
  }

  return (
    <div className="csv-viewer">
      <div className="csv-toolbar">
        <div className="csv-toolbar-group">
          <button className={`csv-toolbar-btn ${viewMode === 'table' ? 'active' : ''}`} onClick={() => setViewMode('table')}>
            <Table size={14} /> <span>Table</span>
          </button>
          <button className={`csv-toolbar-btn ${(viewMode as string) === 'raw' ? 'active' : ''}`} onClick={() => setViewMode('raw')}>
            <Code2 size={14} /> <span>Raw</span>
          </button>
        </div>
        <span className="csv-toolbar-info">{dataRows.length} rows, {headers.length} columns</span>
      </div>

      <div className="csv-table-container">
        <table className="csv-table">
          <thead>
            <tr>
              <th className="csv-row-num">#</th>
              {headers.map((h, i) => (
                <th key={i} onClick={() => handleSort(i)} className="csv-header-cell">
                  <span>{h}</span>
                  {sortCol === i && (
                    <ArrowUpDown size={10} className={`csv-sort-icon ${sortDir}`} />
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sortedRows.map((row, ri) => (
              <tr key={ri}>
                <td className="csv-row-num">{ri + 1}</td>
                {headers.map((_, ci) => (
                  <td key={ci} className="csv-cell" title={row[ci] || ''}>
                    {row[ci] || ''}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
