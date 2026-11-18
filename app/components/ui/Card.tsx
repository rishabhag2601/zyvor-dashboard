// Card with an optional header row (title + right-side slot).
export default function Card({ title, right, children, bodyPadding = true, style, className }: {
  title?: React.ReactNode;
  right?: React.ReactNode;
  children?: React.ReactNode;
  bodyPadding?: boolean;
  style?: React.CSSProperties;
  className?: string;
}) {
  return (
    <section className={`ui-card${className ? ` ${className}` : ""}`} style={style}>
      {(title || right) && (
        <div className="ui-card-head">
          {title ? <div className="ui-card-title">{title}</div> : <span />}
          {right}
        </div>
      )}
      {bodyPadding ? <div className="ui-card-body">{children}</div> : children}
    </section>
  );
}
