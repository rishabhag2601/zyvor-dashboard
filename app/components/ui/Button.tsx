// Shared button (reskin 2026-11-18). Purely presentational: every native
// button prop (onClick, disabled, title, type…) passes straight through.
export type ButtonVariant = "primary" | "secondary" | "ghost" | "danger-text";

export default function Button({ variant = "secondary", size = "md", icon, className, children, ...props }: {
  variant?: ButtonVariant;
  size?: "md" | "sm";
  icon?: React.ReactNode;
} & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button {...props} className={`ui-btn ui-btn-${variant}${size === "sm" ? " sm" : ""}${className ? ` ${className}` : ""}`}>
      {icon}
      {children}
    </button>
  );
}
