import React, { useState, useRef, useCallback, useEffect } from 'react';
import { ZoomIn, ZoomOut, Maximize2, RotateCw, Info, Download } from 'lucide-react';
import { formatFileSize } from './ViewerRegistry';
import {useAutomationView,viewerChoice,viewerNumber,viewerBoolean} from '../../lib/automation-view';

interface ImageViewerProps {
  content: string;
  extension: string;
  filePath: string;
  fileSize: number;
}

export const ImageViewer: React.FC<ImageViewerProps> = ({
  content,
  extension,
  filePath,
  fileSize,
}) => {
  const [zoom, setZoom] = useState(1);
  const [showInfo, setShowInfo] = useState(false);
  const [naturalSize, setNaturalSize] = useState({ width: 0, height: 0 });
  const [bgMode, setBgMode] = useState<'checker' | 'dark' | 'light'>('checker');
  const containerRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);

  const mimeType = getMimeType(extension);
  const isSvg = extension === '.svg' || extension === 'svg';
  const src = isSvg
    ? `data:image/svg+xml;base64,${content}`
    : `data:${mimeType};base64,${content}`;

  const handleZoomIn = () => setZoom(z => Math.min(z * 1.25, 10));
  const handleZoomOut = () => setZoom(z => Math.max(z / 1.25, 0.1));
  const handleFit = useCallback(() => {
    if (!containerRef.current || !naturalSize.width) return;
    const container = containerRef.current.getBoundingClientRect();
    const scaleX = (container.width - 48) / naturalSize.width;
    const scaleY = (container.height - 48) / naturalSize.height;
    setZoom(Math.min(scaleX, scaleY, 1));
  }, [naturalSize]);
  useAutomationView(filePath,'image',{zoomPercent:Math.round(zoom*100),background:bgMode,info:showInfo,...naturalSize},{zoom_percent:v=>setZoom(viewerNumber(v,10,1000)/100),fit:()=>handleFit(),background:v=>setBgMode(viewerChoice(v,['checker','dark','light'])),info:v=>setShowInfo(viewerBoolean(v))},content);

  useEffect(() => {
    handleFit();
  }, [naturalSize, handleFit]);

  const handleImageLoad = (e: React.SyntheticEvent<HTMLImageElement>) => {
    const img = e.currentTarget;
    setNaturalSize({ width: img.naturalWidth, height: img.naturalHeight });
  };

  const handleWheel = useCallback((e: React.WheelEvent) => {
    e.preventDefault();
    const delta = e.deltaY > 0 ? 0.9 : 1.1;
    setZoom(z => Math.max(0.1, Math.min(10, z * delta)));
  }, []);

  return (
    <div className="img-viewer">
      <div className="img-toolbar">
        <div className="img-toolbar-group">
          <button className="img-toolbar-btn" onClick={handleZoomOut} title="Zoom Out">
            <ZoomOut size={14} />
          </button>
          <span className="img-toolbar-zoom">{Math.round(zoom * 100)}%</span>
          <button className="img-toolbar-btn" onClick={handleZoomIn} title="Zoom In">
            <ZoomIn size={14} />
          </button>
          <button className="img-toolbar-btn" onClick={handleFit} title="Fit">
            <Maximize2 size={14} />
          </button>
        </div>
        <div className="img-toolbar-group">
          <button
            className={`img-toolbar-btn ${bgMode === 'checker' ? 'active' : ''}`}
            onClick={() => setBgMode(bgMode === 'checker' ? 'dark' : bgMode === 'dark' ? 'light' : 'checker')}
            title="Toggle Background"
          >
            <RotateCw size={14} />
            <span style={{ fontSize: 11 }}>BG</span>
          </button>
          <button
            className={`img-toolbar-btn ${showInfo ? 'active' : ''}`}
            onClick={() => setShowInfo(!showInfo)}
            title="File Info"
          >
            <Info size={14} />
          </button>
        </div>
      </div>

      <div
        ref={containerRef}
        className={`img-container img-bg-${bgMode}`}
        onWheel={handleWheel}
      >
        <img
          ref={imgRef}
          src={src}
          alt={filePath.split(/[/\\]/).pop() || 'image'}
          className="img-preview"
          style={{
            transform: `scale(${zoom})`,
            transformOrigin: 'center center',
          }}
          onLoad={handleImageLoad}
          draggable={false}
        />
      </div>

      {showInfo && (
        <div className="img-info">
          <div className="img-info-row">
            <span className="img-info-label">Dimensions</span>
            <span className="img-info-value">{naturalSize.width} x {naturalSize.height}</span>
          </div>
          <div className="img-info-row">
            <span className="img-info-label">Size</span>
            <span className="img-info-value">{formatFileSize(fileSize)}</span>
          </div>
          <div className="img-info-row">
            <span className="img-info-label">Type</span>
            <span className="img-info-value">{extension.replace('.', '').toUpperCase()}</span>
          </div>
        </div>
      )}
    </div>
  );
};

function getMimeType(ext: string): string {
  const map: Record<string, string> = {
    '.png': 'image/png',
    'png': 'image/png',
    '.jpg': 'image/jpeg',
    'jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    'jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    'gif': 'image/gif',
    '.webp': 'image/webp',
    'webp': 'image/webp',
    '.svg': 'image/svg+xml',
    'svg': 'image/svg+xml',
    '.bmp': 'image/bmp',
    'bmp': 'image/bmp',
    '.ico': 'image/x-icon',
    'ico': 'image/x-icon',
  };
  return map[ext.toLowerCase()] || 'image/png';
}
