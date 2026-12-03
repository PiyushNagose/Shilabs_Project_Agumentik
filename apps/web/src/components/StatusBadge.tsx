import type React from "react";
import { statusLabel } from "../utils/status-label.js";

interface StatusBadgeProps {
  className?: string;
  tone?: "neutral" | "hot" | "warm" | "won" | "lost";
  children: React.ReactNode;
}

export function StatusBadge({
  className,
  tone = "neutral",
  children
}: StatusBadgeProps): React.JSX.Element {
  return (
    <span className={`status-badge status-badge-${tone}${className ? ` ${className}` : ""}`}>
      {typeof children === "string" ? statusLabel(children) : children}
    </span>
  );
}
