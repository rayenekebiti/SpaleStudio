import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  ZoomIn, ZoomOut, ChevronLeft, ChevronRight, Maximize2,
  AlertCircle, RefreshCw, ExternalLink, FolderOpen,
} from 'lucide-react';
import * as pdfjsLib from 'pdfjs-dist';
import {useAutomationView,viewerChoice,viewerNumber} from '../../lib/automation-view';
// @ts-ignore — Vite raw import for worker source
import pdfjsWorkerRaw from 'pdfjs-dist/build/pdf.worker.min.mjs?raw';

const workerBlob = new Blob([pdfjsWorkerRaw], { type: 'application/javascript' });
pdfjsLib.GlobalWorkerOptions.workerSrc = URL.createObjectURL(workerBlob);


interface PdfViewerProps {
  content: string;
  filePath: string;
}

export const PdfViewer: React.FC<PdfViewerProps> = ({ content, filePath }) => {
  const [pdf, setPdf] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [totalPages, setTotalPages] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [fitMode, setFitMode] = useState<'width' | 'page'>('width');
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  useAutomationView(filePath,'pdf',{page:currentPage,totalPages,zoomPercent:Math.round(zoom*100),fit:fitMode,loading,error},{page:v=>setCurrentPage(viewerNumber(v,1,totalPages)),zoom_percent:v=>setZoom(viewerNumber(v,25,400)/100),fit:v=>setFitMode(viewerChoice(v,['width','page']))},content);

  useEffect(() => {
    let cancelled = false;

    const loadPdf = async () => {
      setLoading(true);
      setError(null);
      try {
        const data = Uint8Array.from(atob(content), c => c.charCodeAt(0));
        const loadingTask = pdfjsLib.getDocument({ data });
        const pdfDoc = await loadingTask.promise;
        if (cancelled) return;
        setPdf(pdfDoc);
        setTotalPages(pdfDoc.numPages);
        setCurrentPage(1);
      } catch (err: any) {
        if (!cancelled) setError(err.message || 'Unknown error loading PDF');
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    loadPdf();
    return () => { cancelled = true; };
  }, [content]);

  const renderPage = useCallback(async () => {
    if (!pdf || !canvasRef.current || !containerRef.current) return;

    try {
      const page = await pdf.getPage(currentPage);
      const canvas = canvasRef.current;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const containerWidth = containerRef.current.clientWidth - 48;
      const containerHeight = containerRef.current.clientHeight - 48;
      const viewport = page.getViewport({ scale: 1 });

      let scale: number;
      if (fitMode === 'width') {
        scale = containerWidth / viewport.width;
      } else {
        const scaleX = containerWidth / viewport.width;
        const scaleY = containerHeight / viewport.height;
        scale = Math.min(scaleX, scaleY);
      }

      scale *= zoom;

      const scaledViewport = page.getViewport({ scale });
      const pixelRatio = window.devicePixelRatio || 1;

      canvas.width = scaledViewport.width * pixelRatio;
      canvas.height = scaledViewport.height * pixelRatio;
      canvas.style.width = `${scaledViewport.width}px`;
      canvas.style.height = `${scaledViewport.height}px`;

      ctx.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);

      await page.render({
        canvasContext: ctx,
        viewport: scaledViewport,
      }).promise;
    } catch (err) {
      console.error('PDF render error:', err);
    }
  }, [pdf, currentPage, zoom, fitMode]);

  useEffect(() => {
    renderPage();
  }, [renderPage]);

  useEffect(() => {
    if (!containerRef.current) return;
    const observer = new ResizeObserver(() => renderPage());
    observer.observe(containerRef.current);
    return () => observer.disconnect();
  }, [renderPage]);

  const handlePrevPage = () => setCurrentPage(p => Math.max(1, p - 1));
  const handleNextPage = () => setCurrentPage(p => Math.min(totalPages, p + 1));
  const handleZoomIn = () => setZoom(z => Math.min(z * 1.25, 5));
  const handleZoomOut = () => setZoom(z => Math.max(z / 1.25, 0.25));
  const handleFitToggle = () => {
    setFitMode(m => m === 'width' ? 'page' : 'width');
    setZoom(1);
  };

  const handleRetry = () => {
    setPdf(null);
    setError(null);
    setLoading(true);
    setTimeout(() => {
      const data = Uint8Array.from(atob(content), c => c.charCodeAt(0));
      pdfjsLib.getDocument({ data }).promise.then(pdfDoc => {
        setPdf(pdfDoc);
        setTotalPages(pdfDoc.numPages);
        setCurrentPage(1);
        setLoading(false);
      }).catch((err: any) => {
        setError(err.message || 'Unknown error');
        setLoading(false);
      });
    }, 100);
  };

  if (loading) {
    return (
      <div className="pdf-viewer">
        <div className="pdf-loading">Loading PDF...</div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="pdf-viewer">
        <div className="pdf-error-panel">
          <AlertCircle size={40} className="pdf-error-icon" />
          <h3 className="pdf-error-title">Unable to load PDF</h3>
          <p className="pdf-error-message">{error}</p>
          <div className="pdf-error-actions">
            <button className="btn btn-primary" onClick={handleRetry}>
              <RefreshCw size={14} /> Retry
            </button>
            <button className="btn btn-secondary" onClick={() => window.spalestudio.fsOpenExternal(filePath)}>
              <ExternalLink size={14} /> Open Externally
            </button>
            <button className="btn btn-secondary" onClick={() => window.spalestudio.fsReveal(filePath)}>
              <FolderOpen size={14} /> Reveal in Folder
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="pdf-viewer">
      <div className="pdf-toolbar">
        <div className="pdf-toolbar-group">
          <button className="pdf-toolbar-btn" onClick={handlePrevPage} disabled={currentPage <= 1}>
            <ChevronLeft size={14} />
          </button>
          <span className="pdf-toolbar-page">
            <input
              type="number"
              className="pdf-page-input"
              value={currentPage}
              onChange={e => {
                const p = parseInt(e.target.value);
                if (p >= 1 && p <= totalPages) setCurrentPage(p);
              }}
              min={1}
              max={totalPages}
            />
            <span>/ {totalPages}</span>
          </span>
          <button className="pdf-toolbar-btn" onClick={handleNextPage} disabled={currentPage >= totalPages}>
            <ChevronRight size={14} />
          </button>
        </div>
        <div className="pdf-toolbar-group">
          <button className="pdf-toolbar-btn" onClick={handleZoomOut}>
            <ZoomOut size={14} />
          </button>
          <span className="pdf-toolbar-zoom">{Math.round(zoom * 100)}%</span>
          <button className="pdf-toolbar-btn" onClick={handleZoomIn}>
            <ZoomIn size={14} />
          </button>
          <button className="pdf-toolbar-btn" onClick={handleFitToggle} title={fitMode === 'width' ? 'Fit Page' : 'Fit Width'}>
            <Maximize2 size={14} />
            <span style={{ fontSize: 11 }}>{fitMode === 'width' ? 'W' : 'P'}</span>
          </button>
        </div>
      </div>

      <div ref={containerRef} className="pdf-container">
        <canvas ref={canvasRef} className="pdf-canvas" />
      </div>
    </div>
  );
};
