import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  ChevronLeft, ChevronRight, ZoomIn, ZoomOut, Maximize2,
  ExternalLink, Presentation, Loader, AlertCircle, Rows3,
} from 'lucide-react';
import { formatFileSize } from './ViewerRegistry';
import { useAutomationView, viewerNumber, viewerBoolean } from '../../lib/automation-view';


interface PptxRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  fontSize?: number;
  color?: string;
  fontFamily?: string;
}

interface PptxParagraph {
  runs: PptxRun[];
  align?: 'left' | 'center' | 'right' | 'justify';
  bulletChar?: string;
  level?: number;
}

interface PptxElement {
  type: 'text' | 'image' | 'shape';
  x: number;
  y: number;
  width: number;
  height: number;
  paragraphs?: PptxParagraph[];
  imageSrc?: string;
  fill?: string;
  borderColor?: string;
  rotation?: number;
}

interface PptxSlide {
  index: number;
  elements: PptxElement[];
  background?: string;
}

interface PptxPresentation {
  slideWidth: number;
  slideHeight: number;
  slides: PptxSlide[];
  title?: string;
  slideCount: number;
}

interface PowerPointViewerProps {
  content: string;
  filePath: string;
  fileSize: number;
}


const EMU_PER_PT = 12700;
const NS_A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const NS_P = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NS_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';


async function parsePptx(base64: string): Promise<PptxPresentation> {
  const JSZip = (await import('jszip')).default;

  const binaryString = atob(base64);
  const bytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }

  const zip = await JSZip.loadAsync(bytes.buffer);

  const presXml = await zip.file('ppt/presentation.xml')?.async('text');
  if (!presXml) throw new Error('Invalid PPTX: missing presentation.xml');

  const parser = new DOMParser();
  const presDoc = parser.parseFromString(presXml, 'application/xml');

  const sldSzEl = presDoc.getElementsByTagNameNS(NS_P, 'sldSz')[0]
    || presDoc.querySelector('sldSz');
  const slideWidthEmu = parseInt(sldSzEl?.getAttribute('cx') || '9144000', 10);
  const slideHeightEmu = parseInt(sldSzEl?.getAttribute('cy') || '6858000', 10);

  const sldIdEls = presDoc.getElementsByTagNameNS(NS_P, 'sldId');
  const slideRIds: string[] = [];
  for (let i = 0; i < sldIdEls.length; i++) {
    const rId = sldIdEls[i].getAttributeNS(NS_R, 'id') || sldIdEls[i].getAttribute('r:id') || '';
    if (rId) slideRIds.push(rId);
  }

  const presRelsXml = await zip.file('ppt/_rels/presentation.xml.rels')?.async('text');
  const rIdToTarget = new Map<string, string>();
  if (presRelsXml) {
    const relsDoc = parser.parseFromString(presRelsXml, 'application/xml');
    const relEls = relsDoc.getElementsByTagName('Relationship');
    for (let i = 0; i < relEls.length; i++) {
      const id = relEls[i].getAttribute('Id') || '';
      const target = relEls[i].getAttribute('Target') || '';
      rIdToTarget.set(id, target);
    }
  }

  let slideFiles: string[] = [];
  if (slideRIds.length > 0 && rIdToTarget.size > 0) {
    slideFiles = slideRIds
      .map(rId => rIdToTarget.get(rId))
      .filter(Boolean)
      .map(t => t!.startsWith('/') ? t!.slice(1) : `ppt/${t}`);
  }

  if (slideFiles.length === 0) {
    const slidePattern = /^ppt\/slides\/slide(\d+)\.xml$/;
    const found: { path: string; num: number }[] = [];
    zip.forEach((path) => {
      const m = path.match(slidePattern);
      if (m) found.push({ path, num: parseInt(m[1], 10) });
    });
    found.sort((a, b) => a.num - b.num);
    slideFiles = found.map(f => f.path);
  }

  const slides: PptxSlide[] = [];
  for (let si = 0; si < slideFiles.length; si++) {
    const slidePath = slideFiles[si];
    const slideXml = await zip.file(slidePath)?.async('text');
    if (!slideXml) continue;

    const slideFileName = slidePath.split('/').pop() || '';
    const slideDir = slidePath.substring(0, slidePath.lastIndexOf('/'));
    const relsPath = `${slideDir}/_rels/${slideFileName}.rels`;
    const slideRelsXml = await zip.file(relsPath)?.async('text');
    const slideRelMap = new Map<string, string>();
    if (slideRelsXml) {
      const rDoc = parser.parseFromString(slideRelsXml, 'application/xml');
      const rels = rDoc.getElementsByTagName('Relationship');
      for (let i = 0; i < rels.length; i++) {
        slideRelMap.set(
          rels[i].getAttribute('Id') || '',
          rels[i].getAttribute('Target') || ''
        );
      }
    }

    const slideDoc = parser.parseFromString(slideXml, 'application/xml');
    const elements: PptxElement[] = [];

    let bgColor: string | undefined;
    const bgEl = slideDoc.getElementsByTagNameNS(NS_P, 'bg')[0];
    if (bgEl) {
      const srgb = bgEl.getElementsByTagNameNS(NS_A, 'srgbClr')[0];
      if (srgb) bgColor = `#${srgb.getAttribute('val') || 'ffffff'}`;
    }

    const spTree = slideDoc.getElementsByTagNameNS(NS_P, 'spTree')[0]
      || slideDoc.querySelector('spTree');
    if (!spTree) {
      slides.push({ index: si, elements, background: bgColor });
      continue;
    }

    const processNode = async (node: Element) => {
      const tagLocal = node.localName;

      const xfrm = node.getElementsByTagNameNS(NS_A, 'xfrm')[0]
        || node.querySelector('xfrm');
      if (!xfrm) return;

      const off = xfrm.getElementsByTagNameNS(NS_A, 'off')[0]
        || xfrm.querySelector('off');
      const ext = xfrm.getElementsByTagNameNS(NS_A, 'ext')[0]
        || xfrm.querySelector('ext');
      if (!off || !ext) return;

      const x = parseInt(off.getAttribute('x') || '0', 10);
      const y = parseInt(off.getAttribute('y') || '0', 10);
      const cx = parseInt(ext.getAttribute('cx') || '0', 10);
      const cy = parseInt(ext.getAttribute('cy') || '0', 10);

      const xPct = (x / slideWidthEmu) * 100;
      const yPct = (y / slideHeightEmu) * 100;
      const wPct = (cx / slideWidthEmu) * 100;
      const hPct = (cy / slideHeightEmu) * 100;

      const rotation = parseInt(xfrm.getAttribute('rot') || '0', 10) / 60000;

      let fill: string | undefined;
      const solidFill = node.querySelector('spPr > solidFill > srgbClr')
        || node.getElementsByTagNameNS(NS_A, 'srgbClr')[0];
      const spPr = node.querySelector('spPr') || node.getElementsByTagNameNS(NS_A, 'spPr')[0];
      if (spPr) {
        const sf = spPr.querySelector('solidFill');
        if (sf) {
          const clr = sf.querySelector('srgbClr');
          if (clr) fill = `#${clr.getAttribute('val') || ''}`;
        }
      }

      if (tagLocal === 'pic') {
        const blipFill = node.getElementsByTagNameNS(NS_P, 'blipFill')[0]
          || node.querySelector('blipFill');
        const blip = blipFill?.getElementsByTagNameNS(NS_A, 'blip')[0]
          || blipFill?.querySelector('blip');
        const embedId = blip?.getAttributeNS(NS_R, 'embed')
          || blip?.getAttribute('r:embed') || '';

        let imageSrc: string | undefined;
        if (embedId && slideRelMap.has(embedId)) {
          const imgTarget = slideRelMap.get(embedId)!;
          const imgPath = imgTarget.startsWith('/')
            ? imgTarget.slice(1)
            : `${slideDir}/${imgTarget}`.replace(/\/\.\.\//g, '/');
          const normalizedPath = imgPath.replace(/\\/g, '/');
          const imgFile = zip.file(normalizedPath);
          if (imgFile) {
            const imgData = await imgFile.async('base64');
            const ext = normalizedPath.split('.').pop()?.toLowerCase() || 'png';
            const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg'
              : ext === 'png' ? 'image/png'
              : ext === 'gif' ? 'image/gif'
              : ext === 'svg' ? 'image/svg+xml'
              : ext === 'emf' ? 'image/x-emf'
              : ext === 'wmf' ? 'image/x-wmf'
              : `image/${ext}`;
            imageSrc = `data:${mime};base64,${imgData}`;
          }
        }

        elements.push({
          type: 'image',
          x: xPct, y: yPct, width: wPct, height: hPct,
          imageSrc,
          rotation,
        });
      } else if (tagLocal === 'sp' || tagLocal === 'grpSp') {
        const txBody = node.getElementsByTagNameNS(NS_A, 'txBody')[0]
          || node.querySelector('txBody');

        const paragraphs: PptxParagraph[] = [];
        if (txBody) {
          const pEls = txBody.getElementsByTagNameNS(NS_A, 'p');
          for (let pi = 0; pi < pEls.length; pi++) {
            const pEl = pEls[pi];
            if (pEl.parentElement !== txBody) continue;

            const pPr = pEl.getElementsByTagNameNS(NS_A, 'pPr')[0];
            let align: PptxParagraph['align'];
            const algn = pPr?.getAttribute('algn');
            if (algn === 'ctr') align = 'center';
            else if (algn === 'r') align = 'right';
            else if (algn === 'just') align = 'justify';

            const level = parseInt(pPr?.getAttribute('lvl') || '0', 10);

            let bulletChar: string | undefined;
            const buChar = pPr?.getElementsByTagNameNS(NS_A, 'buChar')[0];
            if (buChar) bulletChar = buChar.getAttribute('char') || undefined;
            const buAutoNum = pPr?.getElementsByTagNameNS(NS_A, 'buAutoNum')[0];
            if (buAutoNum) bulletChar = '';

            const runs: PptxRun[] = [];
            const rEls = pEl.getElementsByTagNameNS(NS_A, 'r');
            for (let ri = 0; ri < rEls.length; ri++) {
              const rEl = rEls[ri];
              if (rEl.parentElement !== pEl) continue;

              const tEl = rEl.getElementsByTagNameNS(NS_A, 't')[0];
              const text = tEl?.textContent || '';
              if (!text) continue;

              const rPr = rEl.getElementsByTagNameNS(NS_A, 'rPr')[0];
              const bold = rPr?.getAttribute('b') === '1';
              const italic = rPr?.getAttribute('i') === '1';
              const underline = rPr?.getAttribute('u') === 'sng';
              const szAttr = rPr?.getAttribute('sz');
              const fontSize = szAttr ? parseInt(szAttr, 10) / 100 : undefined;

              let color: string | undefined;
              const srgb = rPr?.getElementsByTagNameNS(NS_A, 'srgbClr')[0];
              if (srgb) color = `#${srgb.getAttribute('val')}`;

              const latin = rPr?.getElementsByTagNameNS(NS_A, 'latin')[0];
              const fontFamily = latin?.getAttribute('typeface') || undefined;

              runs.push({ text, bold, italic, underline, fontSize, color, fontFamily });
            }

            const fldEls = pEl.getElementsByTagNameNS(NS_A, 'fld');
            for (let fi = 0; fi < fldEls.length; fi++) {
              const fld = fldEls[fi];
              if (fld.parentElement !== pEl) continue;
              const tEl = fld.getElementsByTagNameNS(NS_A, 't')[0];
              if (tEl?.textContent) runs.push({ text: tEl.textContent });
            }

            if (runs.length > 0 || bulletChar !== undefined) {
              paragraphs.push({ runs, align, bulletChar, level });
            }
          }
        }

        const hasText = paragraphs.some(p => p.runs.length > 0);
        if (hasText || fill) {
          elements.push({
            type: fill && !hasText ? 'shape' : 'text',
            x: xPct, y: yPct, width: wPct, height: hPct,
            paragraphs: hasText ? paragraphs : undefined,
            fill,
            rotation,
          });
        }
      }
    };

    const children = spTree.children;
    for (let i = 0; i < children.length; i++) {
      await processNode(children[i]);
    }

    slides.push({ index: si, elements, background: bgColor });
  }

  let title: string | undefined;
  if (slides.length > 0) {
    for (const el of slides[0].elements) {
      if (el.paragraphs) {
        const text = el.paragraphs.map(p => p.runs.map(r => r.text).join('')).join(' ').trim();
        if (text.length > 0 && text.length < 200) {
          title = text;
          break;
        }
      }
    }
  }

  return {
    slideWidth: slideWidthEmu / EMU_PER_PT,
    slideHeight: slideHeightEmu / EMU_PER_PT,
    slides,
    title,
    slideCount: slides.length,
  };
}


const SlideCanvas: React.FC<{
  slide: PptxSlide;
  slideWidth: number;
  slideHeight: number;
  className?: string;
  isThumbnail?: boolean;
}> = ({ slide, slideWidth, slideHeight, className, isThumbnail }) => {
  const aspect = slideWidth / slideHeight;

  return (
    <div
      className={`pptx-slide-canvas ${className || ''}`}
      style={{
        aspectRatio: `${aspect}`,
        background: slide.background || '#ffffff',
        position: 'relative',
        overflow: 'hidden',
      }}
    >
      {slide.elements.map((el, i) => (
        <SlideElement key={i} element={el} isThumbnail={isThumbnail} />
      ))}
    </div>
  );
};

const SlideElement: React.FC<{
  element: PptxElement;
  isThumbnail?: boolean;
}> = ({ element, isThumbnail }) => {
  const style: React.CSSProperties = {
    position: 'absolute',
    left: `${element.x}%`,
    top: `${element.y}%`,
    width: `${element.width}%`,
    height: `${element.height}%`,
    overflow: 'hidden',
    transform: element.rotation ? `rotate(${element.rotation}deg)` : undefined,
  };

  if (element.fill) {
    style.backgroundColor = element.fill;
  }

  if (element.type === 'image' && element.imageSrc) {
    return (
      <div style={style}>
        <img
          src={element.imageSrc}
          alt=""
          style={{ width: '100%', height: '100%', objectFit: 'contain', display: 'block' }}
          draggable={false}
        />
      </div>
    );
  }

  if (element.type === 'shape' && !element.paragraphs) {
    return <div style={style} />;
  }

  if (element.paragraphs) {
    const scale = isThumbnail ? 0.25 : 1;
    return (
      <div style={{ ...style, display: 'flex', flexDirection: 'column', justifyContent: 'flex-start' }}>
        {element.paragraphs.map((p, pi) => (
          <div
            key={pi}
            style={{
              textAlign: p.align || 'left',
              paddingLeft: p.level ? `${p.level * 1.5}em` : undefined,
              lineHeight: 1.3,
            }}
          >
            {p.bulletChar !== undefined && (
              <span style={{ marginRight: '0.5em' }}>{p.bulletChar || '\u2022'}</span>
            )}
            {p.runs.map((r, ri) => (
              <span
                key={ri}
                style={{
                  fontWeight: r.bold ? 700 : undefined,
                  fontStyle: r.italic ? 'italic' : undefined,
                  textDecoration: r.underline ? 'underline' : undefined,
                  fontSize: r.fontSize ? `${r.fontSize * scale}pt` : undefined,
                  color: r.color || undefined,
                  fontFamily: r.fontFamily
                    ? `"${r.fontFamily}", var(--font-sans)`
                    : undefined,
                }}
              >
                {r.text}
              </span>
            ))}
          </div>
        ))}
      </div>
    );
  }

  return null;
};


export const PowerPointViewer: React.FC<PowerPointViewerProps> = ({
  content,
  filePath,
  fileSize,
}) => {
  const [pres, setPres] = useState<PptxPresentation | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [currentSlide, setCurrentSlide] = useState(0);
  const [zoom, setZoom] = useState(100);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const mainRef = useRef<HTMLDivElement>(null);
  const slideListRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setCurrentSlide(0);

    parsePptx(content)
      .then(data => {
        if (!cancelled) {
          setPres(data);
          setLoading(false);
        }
      })
      .catch(err => {
        if (!cancelled) {
          setError(err?.message || 'Failed to parse presentation');
          setLoading(false);
        }
      });

    return () => { cancelled = true; };
  }, [content]);

  const goTo = useCallback((idx: number) => {
    if (!pres) return;
    const clamped = Math.max(0, Math.min(idx, pres.slides.length - 1));
    setCurrentSlide(clamped);
  }, [pres]);

  const prev = useCallback(() => goTo(currentSlide - 1), [goTo, currentSlide]);
  const next = useCallback(() => goTo(currentSlide + 1), [goTo, currentSlide]);

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); prev(); }
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown' || e.key === ' ') { e.preventDefault(); next(); }
      if (e.key === 'Home') { e.preventDefault(); goTo(0); }
      if (e.key === 'End') { e.preventDefault(); goTo(pres ? pres.slides.length - 1 : 0); }
    };
    const el = mainRef.current;
    el?.addEventListener('keydown', handler);
    return () => el?.removeEventListener('keydown', handler);
  }, [prev, next, goTo, pres]);

  useEffect(() => {
    const el = slideListRef.current?.querySelector('.pptx-thumb.active');
    el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [currentSlide]);

  const fitToWindow = useCallback(() => setZoom(100), []);

  useAutomationView(filePath, 'powerpoint', {
    page: pres?.slides.length ? currentSlide + 1 : 0,
    totalPages: pres?.slides.length ?? 0,
    zoomPercent: zoom,
    sidebar: sidebarOpen,
    loading,
    error,
  }, !loading && !error && pres?.slides.length ? {
    page: value => goTo(viewerNumber(value, 1, pres.slides.length) - 1),
    zoom_percent: value => setZoom(viewerNumber(value, 25, 300)),
    sidebar: value => setSidebarOpen(viewerBoolean(value)),
    fit: () => fitToWindow(),
  } : {}, content);

  const handleOpenExternal = () => window.spalestudio.fsOpenExternal(filePath);

  if (loading) {
    return (
      <div className="pptx-viewer">
        <div className="pptx-loading">
          <Loader size={28} className="pptx-spinner" />
          <span>Parsing presentation...</span>
        </div>
      </div>
    );
  }

  if (error || !pres) {
    return (
      <div className="pptx-viewer">
        <div className="pptx-error">
          <AlertCircle size={36} />
          <h3>Cannot open presentation</h3>
          <p>{error || 'Unknown error'}</p>
          <p className="pptx-error-note">
            Note: Legacy .ppt format is not supported for in-app preview.
            Only .pptx (Office Open XML) files can be displayed.
          </p>
          <button className="btn btn-primary btn-sm" onClick={handleOpenExternal}>
            <ExternalLink size={14} /> Open Externally
          </button>
        </div>
      </div>
    );
  }

  const slide = pres.slides[currentSlide];
  const fileName = filePath.split(/[/\\]/).pop() || 'Presentation';

  return (
    <div className="pptx-viewer" ref={mainRef} tabIndex={0}>
      <div className="pptx-toolbar">
        <div className="pptx-toolbar-left">
          <button
            className={`pptx-toolbar-btn ${sidebarOpen ? 'active' : ''}`}
            onClick={() => setSidebarOpen(!sidebarOpen)}
            title="Toggle slide list"
          >
            <Rows3 size={14} />
          </button>
          <div className="pptx-toolbar-divider" />
          <Presentation size={14} style={{ opacity: 0.5 }} />
          <span className="pptx-toolbar-title" title={pres.title || fileName}>
            {pres.title || fileName}
          </span>
          <span className="pptx-toolbar-meta">{formatFileSize(fileSize)}</span>
        </div>

        <div className="pptx-toolbar-center">
          <button className="pptx-toolbar-btn" onClick={prev} disabled={currentSlide === 0} title="Previous slide">
            <ChevronLeft size={16} />
          </button>
          <span className="pptx-toolbar-counter">
            {currentSlide + 1} / {pres.slideCount}
          </span>
          <button className="pptx-toolbar-btn" onClick={next} disabled={currentSlide >= pres.slideCount - 1} title="Next slide">
            <ChevronRight size={16} />
          </button>
        </div>

        <div className="pptx-toolbar-right">
          <button className="pptx-toolbar-btn" onClick={() => setZoom(z => Math.max(25, z - 25))} title="Zoom out">
            <ZoomOut size={14} />
          </button>
          <span className="pptx-toolbar-zoom">{zoom}%</span>
          <button className="pptx-toolbar-btn" onClick={() => setZoom(z => Math.min(300, z + 25))} title="Zoom in">
            <ZoomIn size={14} />
          </button>
          <button className="pptx-toolbar-btn" onClick={fitToWindow} title="Fit to window">
            <Maximize2 size={14} />
          </button>
          <div className="pptx-toolbar-divider" />
          <button className="pptx-toolbar-btn" onClick={handleOpenExternal} title="Open externally">
            <ExternalLink size={14} />
          </button>
        </div>
      </div>

      <div className="pptx-body">
        {sidebarOpen && (
          <div className="pptx-sidebar" ref={slideListRef}>
            {pres.slides.map((s, i) => (
              <button
                key={i}
                className={`pptx-thumb ${i === currentSlide ? 'active' : ''}`}
                onClick={() => goTo(i)}
              >
                <span className="pptx-thumb-num">{i + 1}</span>
                <div className="pptx-thumb-preview">
                  <SlideCanvas
                    slide={s}
                    slideWidth={pres.slideWidth}
                    slideHeight={pres.slideHeight}
                    isThumbnail
                  />
                </div>
              </button>
            ))}
          </div>
        )}

        <div className="pptx-main">
          <div
            className="pptx-slide-wrapper"
            style={{ transform: `scale(${zoom / 100})`, transformOrigin: 'center center' }}
          >
            {slide && (
              <SlideCanvas
                slide={slide}
                slideWidth={pres.slideWidth}
                slideHeight={pres.slideHeight}
                className="pptx-slide-main"
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
