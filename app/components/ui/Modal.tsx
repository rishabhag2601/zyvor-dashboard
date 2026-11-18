// Modal shell: header (title, sub-line, ✕), scrollable body, footer bar.
// The overlay click and ✕ both call onClose, the panel stops propagation:
// same behaviour as the hand-rolled modals it replaces.
export default function Modal({ title, sub, onClose, footer, children, width = 560, zIndex, bodyStyle }: {
  title: React.ReactNode;
  sub?: React.ReactNode;
  onClose?: () => void;
  footer?: React.ReactNode;
  children: React.ReactNode;
  width?: number | string;
  zIndex?: number;
  bodyStyle?: React.CSSProperties;
}) {
  return (
    <div className="ui-overlay" style={zIndex ? { zIndex } : undefined} onClick={onClose}>
      <div role="dialog" aria-modal="true" className="ui-modal" style={{ width: typeof width === "number" ? `min(${width}px, 96vw)` : width }} onClick={(e) => e.stopPropagation()}>
        <div className="ui-modal-head">
          <div style={{ minWidth: 0 }}>
            <div className="ui-modal-title">{title}</div>
            {sub && <div className="ui-modal-sub">{sub}</div>}
          </div>
          {onClose && <button type="button" className="ui-modal-x" onClick={onClose} aria-label="Close">✕</button>}
        </div>
        <div className="ui-modal-body" style={bodyStyle}>{children}</div>
        {footer && <div className="ui-modal-foot">{footer}</div>}
      </div>
    </div>
  );
}
