import type React from "react";
import { ChevronDown, type LucideIcon } from "lucide-react";

export function Disclosure({
  title,
  icon: Icon,
  count,
  children,
  defaultOpen = false,
  className = ""
}: {
  title: string;
  icon?: LucideIcon;
  count?: number;
  children: React.ReactNode;
  defaultOpen?: boolean;
  className?: string;
}): React.JSX.Element {
  return (
    <details
      className={`ui-disclosure ${className}`}
      open={defaultOpen || undefined}
      role="region"
      aria-label={title}
    >
      <summary>
        {Icon ? <Icon size={17} aria-hidden="true" /> : null}
        <span>{title}</span>
        {count !== undefined ? <span className="disclosure-count">{count}</span> : null}
        <ChevronDown className="disclosure-chevron" size={16} aria-hidden="true" />
      </summary>
      <div className="ui-disclosure-content">{children}</div>
    </details>
  );
}
