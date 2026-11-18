// Text tabs on one hairline; the active tab is ink/700 with a brass underline.
export default function Tabs<T extends string>({ tabs, value, onChange, labelFor, style }: {
  tabs: readonly T[];
  value: T;
  onChange: (t: T) => void;
  labelFor?: (t: T) => string;
  style?: React.CSSProperties;
}) {
  return (
    <div role="tablist" className="ui-tabs" style={style}>
      {tabs.map((t) => (
        <button key={t} type="button" role="tab" aria-selected={value === t} className="ui-tab" onClick={() => onChange(t)}>
          {labelFor ? labelFor(t) : t}
        </button>
      ))}
    </div>
  );
}
