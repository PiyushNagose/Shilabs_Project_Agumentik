import { useLayoutEffect, useMemo, useRef } from "react";

export function AnimatedNumber({
  value,
  currency,
  suffix = "",
  fractionDigits,
  locale
}: {
  value: number | string | null | undefined;
  currency?: string;
  suffix?: string;
  fractionDigits?: number;
  locale?: string;
}): React.JSX.Element {
  const ref = useRef<HTMLSpanElement>(null);
  const played = useRef(false);
  const numeric = value === null || value === undefined || value === "" ? NaN : Number(value);
  const formatter = useMemo(
    () =>
      new Intl.NumberFormat(locale, {
        ...(currency ? { style: "currency", currency } : {}),
        ...(fractionDigits !== undefined
          ? { maximumFractionDigits: fractionDigits }
          : !currency
            ? {
                maximumFractionDigits:
                  new Intl.NumberFormat(locale)
                    .formatToParts(numeric)
                    .find((part) => part.type === "fraction")?.value.length ?? 0
              }
            : {})
      }),
    [currency, fractionDigits, locale, numeric]
  );
  const formatted = Number.isFinite(numeric)
    ? `${formatter.format(numeric)}${suffix}`
    : (value ?? "-");

  useLayoutEffect(() => {
    const element = ref.current;
    if (
      !element ||
      !Number.isFinite(numeric) ||
      numeric === 0 ||
      played.current ||
      typeof element.getAnimations !== "function"
    )
      return;
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (preference.matches) {
      played.current = true;
      return;
    }
    let frame = 0;
    let began = false;
    let start: number | undefined;
    let reveal: Animation | undefined;
    const display = element.querySelector<HTMLElement>(".ui-number-display");
    if (!display) return;
    const finish = (): void => {
      cancelAnimationFrame(frame);
      element.removeAttribute("data-counting");
      delete display.dataset.display;
    };
    const draw = (now: number): void => {
      if (start === undefined) {
        start = now;
        played.current = true;
        // Parent entrances are installed after child layout effects, before this frame.
        for (let parent = element.parentElement; parent; parent = parent.parentElement) {
          reveal = parent
            .getAnimations()
            .find(
              (animation) =>
                animation.playState === "running" &&
                animation.effect instanceof KeyframeEffect &&
                animation.effect
                  .getKeyframes()
                  .some((keyframe) => keyframe.opacity === "0" || keyframe.opacity === 0)
            );
          if (reveal) break;
        }
      }
      const timing = reveal?.effect?.getComputedTiming();
      const elapsed = Math.min(1, (now - start) / 1000);
      const progress = timing ? (timing.progress ?? 0) : 1 - (1 - elapsed) ** 3;
      if (
        progress >= 1 ||
        reveal?.playState === "idle" ||
        reveal?.playState === "finished" ||
        preference.matches
      ) {
        finish();
        return;
      }
      const amount = Number.isInteger(numeric)
        ? Math.round(numeric * progress)
        : numeric * progress;
      const next = `${formatter.format(amount)}${suffix}`;
      if (display.dataset.display !== next) display.dataset.display = next;
      frame = requestAnimationFrame(draw);
    };
    const begin = (): void => {
      if (
        began ||
        preference.matches ||
        element.closest("details:not([open]), [hidden], [inert], [aria-hidden='true']")
      )
        return;
      began = true;
      observer?.disconnect();
      display.dataset.display = `${formatter.format(0)}${suffix}`;
      element.setAttribute("data-counting", "");
      frame = requestAnimationFrame(draw);
    };
    const observer =
      typeof IntersectionObserver === "function"
        ? new IntersectionObserver((entries) => {
            if (entries.some((entry) => entry.isIntersecting)) {
              begin();
            }
          })
        : undefined;
    const activate = (): void => {
      const rect = element.getBoundingClientRect();
      if (
        !observer ||
        (rect.width > 0 && rect.height > 0 && rect.bottom >= 0 && rect.top < window.innerHeight)
      )
        begin();
    };
    const disclosures: HTMLElement[] = [];
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      if (parent.matches("details")) {
        disclosures.push(parent);
        parent.addEventListener("toggle", activate);
      }
    }
    observer?.observe(element);
    activate();
    preference.addEventListener("change", finish);
    return () => {
      observer?.disconnect();
      for (const disclosure of disclosures) disclosure.removeEventListener("toggle", activate);
      finish();
      preference.removeEventListener("change", finish);
    };
  }, [numeric, formatter, suffix]);

  // Keep the real text accessible; only the decorative layer changes each frame.
  return (
    <span className="ui-animated-number" ref={ref}>
      <span className="ui-number-value">{formatted}</span>
      <span className="ui-number-display" aria-hidden="true" />
    </span>
  );
}
