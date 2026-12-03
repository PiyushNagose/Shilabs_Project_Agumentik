import type React from "react";
import { Children, isValidElement } from "react";
import { ArrowRight, Check, CheckCheck, MailCheck, Rocket, Send, Sparkles } from "lucide-react";

interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "primary" | "secondary" | "ghost" | "danger";
  size?: "sm" | "md";
  iconOnly?: boolean;
  hoverLabel?: string;
}

function buttonText(children: React.ReactNode): string {
  return Children.toArray(children)
    .map((child) => (typeof child === "string" || typeof child === "number" ? String(child) : ""))
    .join("")
    .trim();
}

function actionFeedback(label: string) {
  if (
    /^(delete|erase|remove|cancel|disconnect|pause|stop|saving|sending|creating|loading|checking|connecting|generating|publishing|approving|running|scheduling)\b/i.test(
      label
    )
  )
    return null;
  if (/^send\b/i.test(label)) return { label: "Move it forward", icon: Send, nextIcon: MailCheck };
  if (/^approve\b/i.test(label))
    return { label: "Ready for next", icon: Check, nextIcon: CheckCheck };
  if (/^publish\b/i.test(label))
    return { label: "Bring it to life", icon: Rocket, nextIcon: Sparkles };
  if (/^save\b/i.test(label)) return { label: "Keep progress", icon: Check, nextIcon: CheckCheck };
  if (/^(create|new|add)\b/i.test(label))
    return { label: "Let's begin", icon: Sparkles, nextIcon: ArrowRight };
  if (/^generate\b/i.test(label))
    return { label: "Find clarity", icon: Sparkles, nextIcon: ArrowRight };
  return { label: "Move forward", icon: ArrowRight, nextIcon: Sparkles };
}

export function Button({
  variant = "secondary",
  size = "md",
  iconOnly = false,
  hoverLabel,
  className,
  type = "button",
  children,
  disabled,
  ...props
}: ButtonProps): React.JSX.Element {
  const feedback = !iconOnly && variant === "primary" ? actionFeedback(buttonText(children)) : null;
  const busy = props["aria-busy"] === true || props["aria-busy"] === "true";
  const animated = feedback && !disabled && !busy;
  const parts = Children.toArray(children);
  const originalIcon = parts.find(
    (child) =>
      isValidElement<{ size?: number | string; name?: string }>(child) &&
      (child.type === "svg" || child.props.size !== undefined || child.props.name !== undefined)
  );
  const DefaultIcon = feedback?.icon;
  const NextIcon = feedback?.nextIcon;
  const classes = [
    "ui-button",
    `ui-button-${variant}`,
    `ui-button-${size}`,
    iconOnly ? "ui-button-icon" : "",
    animated ? "ui-button-feedback" : "",
    className ?? ""
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <button className={classes} type={type} disabled={disabled} {...props}>
      {animated && DefaultIcon && NextIcon ? (
        <>
          <span className="button-motion-icon" aria-hidden="true">
            <span>{originalIcon ?? <DefaultIcon size={16} />}</span>
            <span>
              <NextIcon size={16} />
            </span>
          </span>
          <span className="button-label-stack">
            <span className="button-label-default">
              {parts.filter((child) => child !== originalIcon)}
            </span>
            <span className="button-label-hover" aria-hidden="true">
              {hoverLabel ?? feedback.label}
            </span>
          </span>
        </>
      ) : (
        children
      )}
    </button>
  );
}
