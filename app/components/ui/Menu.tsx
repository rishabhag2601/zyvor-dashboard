// Dropdown menu pieces. Open/close state stays with the caller.
export function Menu({ children, style, onMouseLeave }: { children: React.ReactNode; style?: React.CSSProperties; onMouseLeave?: () => void }) {
  return <div role="menu" className="ui-pop ui-menu" style={style} onMouseLeave={onMouseLeave}>{children}</div>;
}

export function MenuItem({ dot, danger, children, className, ...props }: {
  dot?: string;
  danger?: boolean;
} & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button role="menuitem" {...props} className={`ui-menu-item${danger ? " danger" : ""}${className ? ` ${className}` : ""}`}>
      {dot && <span className="dot" style={{ background: dot }} />}
      {children}
    </button>
  );
}

export function MenuSep() {
  return <div className="ui-menu-sep" role="separator" />;
}
