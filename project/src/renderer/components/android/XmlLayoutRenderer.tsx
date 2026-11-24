import React, { useMemo } from 'react';


interface XmlNode {
  tag: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text?: string;
}


function parseXml(xml: string): XmlNode | null {
  xml = xml.replace(/<\?xml[^?]*\?>/g, '').replace(/<!--[\s\S]*?-->/g, '').trim();

  const nodes = parseNodes(xml, 0);
  return nodes.length > 0 ? nodes[0] : null;
}

function parseNodes(xml: string, startPos: number): XmlNode[] {
  const nodes: XmlNode[] = [];
  let pos = startPos;

  while (pos < xml.length) {
    while (pos < xml.length && /\s/.test(xml[pos])) pos++;
    if (pos >= xml.length || xml[pos] !== '<') break;

    if (xml[pos + 1] === '/') break;

    const tagStart = pos;
    pos++;

    let tagName = '';
    while (pos < xml.length && !/[\s/>]/.test(xml[pos])) {
      tagName += xml[pos];
      pos++;
    }

    if (!tagName) break;

    const attrs: Record<string, string> = {};
    while (pos < xml.length) {
      while (pos < xml.length && /\s/.test(xml[pos])) pos++;
      if (xml[pos] === '/' || xml[pos] === '>') break;

      let attrName = '';
      while (pos < xml.length && !/[\s=]/.test(xml[pos])) {
        attrName += xml[pos];
        pos++;
      }

      while (pos < xml.length && /[\s=]/.test(xml[pos])) pos++;

      if (xml[pos] === '"') {
        pos++;
        let attrValue = '';
        while (pos < xml.length && xml[pos] !== '"') {
          attrValue += xml[pos];
          pos++;
        }
        pos++;
        attrs[attrName] = attrValue;
      }
    }

    const selfClosing = xml[pos] === '/';
    if (selfClosing) pos++;
    pos++;

    const node: XmlNode = { tag: tagName, attrs, children: [] };

    if (!selfClosing) {
      node.children = parseNodes(xml, pos);

      const closingTag = `</${tagName}>`;
      const closeIdx = xml.indexOf(closingTag, pos);
      if (closeIdx !== -1) {
        const contentBetween = xml.substring(pos, closeIdx).trim();
        if (contentBetween && !contentBetween.startsWith('<')) {
          node.text = contentBetween;
        }
        pos = closeIdx + closingTag.length;
      } else {
        pos = xml.length;
      }
    }

    nodes.push(node);
  }

  return nodes;
}


function dpToPx(value: string): string {
  const match = value.match(/^(\d+(?:\.\d+)?)(dp|dip|sp|px)?$/);
  if (!match) return value;
  const num = parseFloat(match[1]);
  const unit = match[2] || 'dp';
  if (unit === 'px') return `${num}px`;
  return `${num}px`;
}

function parseAndroidColor(color: string): string {
  if (color.startsWith('#')) {
    if (color.length === 9) {
      const a = parseInt(color.slice(1, 3), 16) / 255;
      return `rgba(${parseInt(color.slice(3, 5), 16)}, ${parseInt(color.slice(5, 7), 16)}, ${parseInt(color.slice(7, 9), 16)}, ${a.toFixed(2)})`;
    }
    return color;
  }
  if (color.startsWith('@color/') || color.startsWith('@android:color/')) {
    const name = color.split('/')[1];
    const colorMap: Record<string, string> = {
      'white': '#FFFFFF', 'black': '#000000',
      'transparent': 'transparent',
      'primary': '#6750A4', 'primary_dark': '#3700B3',
      'accent': '#03DAC5', 'background': '#121212',
      'surface': '#1E1E1E', 'error': '#CF6679',
      'on_primary': '#FFFFFF', 'on_background': '#E0E0E0',
      'darker_gray': '#AAAAAA', 'holo_blue_light': '#33B5E5',
    };
    return colorMap[name] || '#888888';
  }
  if (color.startsWith('?attr/') || color.startsWith('?android:attr/')) {
    return 'inherit';
  }
  return color;
}

function resolveLayoutDimension(value: string | undefined): string {
  if (!value) return 'auto';
  if (value === 'match_parent' || value === 'fill_parent') return '100%';
  if (value === 'wrap_content') return 'auto';
  if (value === '0dp' || value === '0') return '0';
  return dpToPx(value);
}

function resolveGravity(gravity: string | undefined): React.CSSProperties {
  if (!gravity) return {};
  const parts = gravity.split('|');
  const style: React.CSSProperties = {};

  for (const p of parts) {
    switch (p.trim()) {
      case 'center': style.display = 'flex'; style.justifyContent = 'center'; style.alignItems = 'center'; break;
      case 'center_horizontal': style.display = 'flex'; style.justifyContent = 'center'; break;
      case 'center_vertical': style.display = 'flex'; style.alignItems = 'center'; break;
      case 'start': case 'left': style.textAlign = 'left'; break;
      case 'end': case 'right': style.textAlign = 'right'; break;
      case 'top': style.alignSelf = 'flex-start'; break;
      case 'bottom': style.alignSelf = 'flex-end'; break;
    }
  }
  return style;
}


function shortTag(tag: string): string {
  const parts = tag.split('.');
  return parts[parts.length - 1];
}


function attr(node: XmlNode, name: string): string | undefined {
  return node.attrs[`android:${name}`]
    || node.attrs[`app:${name}`]
    || node.attrs[name];
}


interface RenderContext {
  darkMode: boolean;
  depth: number;
}

function renderNode(node: XmlNode, ctx: RenderContext, key: number): React.ReactNode {
  const tag = shortTag(node.tag);
  const width = resolveLayoutDimension(attr(node, 'layout_width'));
  const height = resolveLayoutDimension(attr(node, 'layout_height'));

  const baseStyle: React.CSSProperties = {
    width: width,
    height: height,
    boxSizing: 'border-box',
  };

  const margin = attr(node, 'layout_margin');
  const marginTop = attr(node, 'layout_marginTop');
  const marginBottom = attr(node, 'layout_marginBottom');
  const marginStart = attr(node, 'layout_marginStart') || attr(node, 'layout_marginLeft');
  const marginEnd = attr(node, 'layout_marginEnd') || attr(node, 'layout_marginRight');
  if (margin) baseStyle.margin = dpToPx(margin);
  if (marginTop) baseStyle.marginTop = dpToPx(marginTop);
  if (marginBottom) baseStyle.marginBottom = dpToPx(marginBottom);
  if (marginStart) baseStyle.marginLeft = dpToPx(marginStart);
  if (marginEnd) baseStyle.marginRight = dpToPx(marginEnd);

  const padding = attr(node, 'padding');
  const paddingTop = attr(node, 'paddingTop');
  const paddingBottom = attr(node, 'paddingBottom');
  const paddingStart = attr(node, 'paddingStart') || attr(node, 'paddingLeft');
  const paddingEnd = attr(node, 'paddingEnd') || attr(node, 'paddingRight');
  if (padding) baseStyle.padding = dpToPx(padding);
  if (paddingTop) baseStyle.paddingTop = dpToPx(paddingTop);
  if (paddingBottom) baseStyle.paddingBottom = dpToPx(paddingBottom);
  if (paddingStart) baseStyle.paddingLeft = dpToPx(paddingStart);
  if (paddingEnd) baseStyle.paddingRight = dpToPx(paddingEnd);

  const bg = attr(node, 'background');
  if (bg) {
    const color = parseAndroidColor(bg);
    if (color !== 'inherit') baseStyle.background = color;
  }

  const visibility = attr(node, 'visibility');
  if (visibility === 'gone') return null;
  if (visibility === 'invisible') baseStyle.visibility = 'hidden';

  const elevation = attr(node, 'elevation');
  if (elevation) {
    const px = parseInt(dpToPx(elevation));
    if (!isNaN(px)) baseStyle.boxShadow = `0 ${px}px ${px * 2}px rgba(0,0,0,0.2)`;
  }

  const gravity = resolveGravity(attr(node, 'gravity'));

  const fg = ctx.darkMode ? '#E0E0E0' : '#212121';
  const bgColor = ctx.darkMode ? '#121212' : '#FAFAFA';
  const surfaceColor = ctx.darkMode ? '#1E1E2E' : '#FFFFFF';
  const primaryColor = ctx.darkMode ? '#BB86FC' : '#6750A4';

  const childCtx = { ...ctx, depth: ctx.depth + 1 };
  const children = node.children.map((c, i) => renderNode(c, childCtx, i));

  switch (tag) {
    case 'ConstraintLayout':
    case 'CoordinatorLayout':
    case 'FrameLayout':
      return (
        <div key={key} style={{ ...baseStyle, position: 'relative', ...gravity }} data-tag={tag}>
          {children}
        </div>
      );

    case 'LinearLayout': {
      const orientation = attr(node, 'orientation') || 'vertical';
      return (
        <div key={key} style={{
          ...baseStyle,
          display: 'flex',
          flexDirection: orientation === 'horizontal' ? 'row' : 'column',
          ...gravity,
        }} data-tag={tag}>
          {children}
        </div>
      );
    }

    case 'RelativeLayout':
      return (
        <div key={key} style={{ ...baseStyle, position: 'relative', ...gravity }} data-tag={tag}>
          {children}
        </div>
      );

    case 'ScrollView':
    case 'NestedScrollView':
    case 'HorizontalScrollView':
      return (
        <div key={key} style={{
          ...baseStyle,
          overflow: 'auto',
          ...gravity,
        }} data-tag={tag}>
          {children}
        </div>
      );

    case 'CardView':
    case 'MaterialCardView':
      return (
        <div key={key} style={{
          ...baseStyle,
          background: surfaceColor,
          borderRadius: dpToPx(attr(node, 'cardCornerRadius') || '12dp'),
          boxShadow: '0 2px 8px rgba(0,0,0,0.15)',
          overflow: 'hidden',
          ...gravity,
        }} data-tag={tag}>
          {children}
        </div>
      );

    case 'AppBarLayout':
      return (
        <div key={key} style={{
          ...baseStyle,
          background: surfaceColor,
          boxShadow: '0 2px 4px rgba(0,0,0,0.1)',
          ...gravity,
        }} data-tag={tag}>
          {children}
        </div>
      );

    case 'Toolbar':
    case 'MaterialToolbar':
      return (
        <div key={key} style={{
          ...baseStyle,
          height: height === 'auto' ? '56px' : height,
          display: 'flex',
          alignItems: 'center',
          padding: '0 16px',
          background: surfaceColor,
          color: fg,
          fontSize: '18px',
          fontWeight: 500,
          ...gravity,
        }} data-tag={tag}>
          {attr(node, 'title') || 'Toolbar'}
        </div>
      );

    case 'TextView': {
      const text = attr(node, 'text') || node.text || '';
      const textSize = attr(node, 'textSize');
      const textColor = attr(node, 'textColor');
      const textStyle = attr(node, 'textStyle');
      const displayText = text.startsWith('@string/') ? text.split('/')[1] : text;

      return (
        <span key={key} style={{
          ...baseStyle,
          display: 'inline-block',
          color: textColor ? parseAndroidColor(textColor) : fg,
          fontSize: textSize ? dpToPx(textSize) : '14px',
          fontWeight: textStyle?.includes('bold') ? 'bold' : 'normal',
          fontStyle: textStyle?.includes('italic') ? 'italic' : 'normal',
          ...gravity,
        }} data-tag={tag}>
          {displayText}
        </span>
      );
    }

    case 'Button':
    case 'MaterialButton': {
      const text = attr(node, 'text') || 'BUTTON';
      const displayText = text.startsWith('@string/') ? text.split('/')[1].toUpperCase() : text;
      return (
        <button key={key} style={{
          ...baseStyle,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '10px 24px',
          background: primaryColor,
          color: '#FFFFFF',
          border: 'none',
          borderRadius: '24px',
          fontSize: '14px',
          fontWeight: 600,
          letterSpacing: '0.5px',
          cursor: 'default',
          minHeight: '40px',
          ...gravity,
        }} data-tag={tag}>
          {displayText}
        </button>
      );
    }

    case 'ImageView': {
      const src = attr(node, 'src') || attr(node, 'srcCompat');
      return (
        <div key={key} style={{
          ...baseStyle,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          background: ctx.darkMode ? '#2D2D3D' : '#E0E0E0',
          borderRadius: '8px',
          minWidth: width === 'auto' ? '48px' : undefined,
          minHeight: height === 'auto' ? '48px' : undefined,
          color: ctx.darkMode ? '#888' : '#999',
          fontSize: '11px',
          ...gravity,
        }} data-tag={tag}>
          {src ? src.split('/').pop() : '🖼'}
        </div>
      );
    }

    case 'EditText':
    case 'TextInputEditText': {
      const hint = attr(node, 'hint') || 'Enter text...';
      const displayHint = hint.startsWith('@string/') ? hint.split('/')[1] : hint;
      return (
        <div key={key} style={{
          ...baseStyle,
          padding: '12px 16px',
          borderBottom: `2px solid ${primaryColor}`,
          background: 'transparent',
          color: fg,
          fontSize: '14px',
          opacity: 0.6,
          minHeight: '48px',
          display: 'flex',
          alignItems: 'center',
          ...gravity,
        }} data-tag={tag}>
          {displayHint}
        </div>
      );
    }

    case 'TextInputLayout':
      return (
        <div key={key} style={{ ...baseStyle, ...gravity }} data-tag={tag}>
          {children.length > 0 ? children : (
            <div style={{
              padding: '12px 16px',
              borderBottom: `2px solid ${primaryColor}`,
              color: fg,
              fontSize: '14px',
              opacity: 0.6,
            }}>Input</div>
          )}
        </div>
      );

    case 'Switch':
    case 'SwitchMaterial':
      return (
        <div key={key} style={{
          ...baseStyle,
          display: 'flex',
          alignItems: 'center',
          gap: '8px',
          ...gravity,
        }} data-tag={tag}>
          <div style={{
            width: '36px', height: '20px', borderRadius: '10px',
            background: primaryColor, position: 'relative',
          }}>
            <div style={{
              width: '16px', height: '16px', borderRadius: '50%',
              background: '#fff', position: 'absolute', top: '2px', right: '2px',
            }} />
          </div>
          {attr(node, 'text') && <span style={{ color: fg, fontSize: '14px' }}>{attr(node, 'text')}</span>}
        </div>
      );

    case 'CheckBox':
      return (
        <div key={key} style={{
          ...baseStyle,
          display: 'flex', alignItems: 'center', gap: '8px', ...gravity,
        }} data-tag={tag}>
          <div style={{
            width: '18px', height: '18px', border: `2px solid ${primaryColor}`,
            borderRadius: '3px', display: 'flex', alignItems: 'center', justifyContent: 'center',
          }}>
            <span style={{ color: primaryColor, fontSize: '12px' }}>✓</span>
          </div>
          {attr(node, 'text') && <span style={{ color: fg, fontSize: '14px' }}>{attr(node, 'text')}</span>}
        </div>
      );

    case 'RadioButton':
      return (
        <div key={key} style={{
          ...baseStyle,
          display: 'flex', alignItems: 'center', gap: '8px', ...gravity,
        }} data-tag={tag}>
          <div style={{
            width: '18px', height: '18px', border: `2px solid ${primaryColor}`,
            borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center',
          }}>
            <div style={{ width: '10px', height: '10px', borderRadius: '50%', background: primaryColor }} />
          </div>
          {attr(node, 'text') && <span style={{ color: fg, fontSize: '14px' }}>{attr(node, 'text')}</span>}
        </div>
      );

    case 'RadioGroup':
      return (
        <div key={key} style={{
          ...baseStyle,
          display: 'flex',
          flexDirection: (attr(node, 'orientation') || 'vertical') === 'horizontal' ? 'row' : 'column',
          gap: '8px', ...gravity,
        }} data-tag={tag}>
          {children}
        </div>
      );

    case 'ProgressBar':
      return (
        <div key={key} style={{
          ...baseStyle,
          height: '4px',
          background: ctx.darkMode ? '#333' : '#E0E0E0',
          borderRadius: '2px',
          overflow: 'hidden',
          ...gravity,
        }} data-tag={tag}>
          <div style={{
            width: '60%', height: '100%', background: primaryColor,
            borderRadius: '2px',
          }} />
        </div>
      );

    case 'RecyclerView':
      return (
        <div key={key} style={{
          ...baseStyle,
          display: 'flex',
          flexDirection: 'column',
          gap: '8px',
          overflow: 'auto',
          ...gravity,
        }} data-tag={tag}>
          {children.length > 0 ? children : (
            <>
              {[1, 2, 3].map(i => (
                <div key={i} style={{
                  padding: '16px', background: surfaceColor,
                  borderRadius: '8px', color: fg, fontSize: '14px', opacity: 0.5,
                }}>
                  List item {i}
                </div>
              ))}
            </>
          )}
        </div>
      );

    case 'FloatingActionButton':
    case 'ExtendedFloatingActionButton':
      return (
        <div key={key} style={{
          ...baseStyle,
          width: tag === 'ExtendedFloatingActionButton' ? 'auto' : '56px',
          height: '56px',
          borderRadius: tag === 'ExtendedFloatingActionButton' ? '28px' : '50%',
          background: primaryColor,
          color: '#FFFFFF',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          boxShadow: '0 4px 12px rgba(0,0,0,0.3)',
          fontSize: '24px',
          padding: tag === 'ExtendedFloatingActionButton' ? '0 20px' : '0',
          position: 'absolute',
          bottom: '16px',
          right: '16px',
          ...gravity,
        }} data-tag={tag}>
          {tag === 'ExtendedFloatingActionButton'
            ? (attr(node, 'text') || 'Action')
            : '+'}
        </div>
      );

    case 'BottomNavigationView':
    case 'NavigationBarView':
      return (
        <div key={key} style={{
          ...baseStyle,
          height: '56px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-around',
          background: surfaceColor,
          borderTop: `1px solid ${ctx.darkMode ? '#333' : '#E0E0E0'}`,
          ...gravity,
        }} data-tag={tag}>
          {['Home', 'Search', 'Profile'].map((label, i) => (
            <div key={i} style={{
              display: 'flex', flexDirection: 'column', alignItems: 'center',
              gap: '2px', color: i === 0 ? primaryColor : (ctx.darkMode ? '#888' : '#999'),
              fontSize: '11px',
            }}>
              <div style={{ width: '24px', height: '24px', borderRadius: '12px',
                background: i === 0 ? (ctx.darkMode ? 'rgba(187,134,252,0.15)' : 'rgba(103,80,164,0.12)') : 'transparent',
                display: 'flex', alignItems: 'center', justifyContent: 'center',
              }}>●</div>
              {label}
            </div>
          ))}
        </div>
      );

    case 'Divider':
    case 'View': {
      const h = height !== 'auto' ? height : '1px';
      return (
        <div key={key} style={{
          ...baseStyle,
          height: h,
          background: bg ? parseAndroidColor(bg) : (ctx.darkMode ? '#333' : '#E0E0E0'),
          ...gravity,
        }} data-tag={tag} />
      );
    }

    case 'Space':
      return <div key={key} style={baseStyle} />;

    case 'include':
      return (
        <div key={key} style={{
          ...baseStyle, padding: '8px', border: `1px dashed ${ctx.darkMode ? '#555' : '#CCC'}`,
          borderRadius: '4px', color: ctx.darkMode ? '#888' : '#999', fontSize: '11px',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
        }}>
          include: {attr(node, 'layout')?.split('/').pop() || '?'}
        </div>
      );

    default:
      return (
        <div key={key} style={{ ...baseStyle, ...gravity }} data-tag={tag}>
          {children.length > 0 ? children : (
            <span style={{ color: ctx.darkMode ? '#666' : '#BBB', fontSize: '11px' }}>
              &lt;{tag}&gt;
            </span>
          )}
        </div>
      );
  }
}


interface XmlLayoutRendererProps {
  xml: string;
  darkMode?: boolean;
  width?: number;
  height?: number;
}

export const XmlLayoutRenderer: React.FC<XmlLayoutRendererProps> = ({
  xml,
  darkMode = true,
  width = 412,
  height = 800,
}) => {
  const rendered = useMemo(() => {
    if (!xml) return null;
    try {
      const root = parseXml(xml);
      if (!root) return null;
      return renderNode(root, { darkMode, depth: 0 }, 0);
    } catch (e) {
      console.error('[XmlLayoutRenderer] Parse error:', e);
      return null;
    }
  }, [xml, darkMode]);

  if (!rendered) {
    return (
      <div className="empty" style={{ width: '100%', height: '100%' }}>
        <div className="empty-icon" style={{ fontSize: 'var(--text-2xl)' }}>📱</div>
        <div className="empty-title">Nothing to preview yet</div>
        <div className="empty-desc">
          Open an Android layout XML file, or fix the markup below — the preview
          redraws as soon as the file parses.
        </div>
      </div>
    );
  }

  return (
    <div style={{
      width: '100%',
      height: '100%',
      overflow: 'auto',
      background: darkMode ? '#121212' : '#FAFAFA',
      color: darkMode ? '#E0E0E0' : '#212121',
      fontFamily: "'Roboto', 'Segoe UI', system-ui, sans-serif",
    }}>
      {rendered}
    </div>
  );
};
