import { useLayoutEffect, useRef } from "react";

// These are layout groups, not individual records or table rows.
const groups = [
  ".workspace-grid",
  ".workspace-panel",
  ".phase4a-lead-list",
  ".records-main",
  ".lead-detail",
  ".ui-page-layout",
  ".dashboard-grid",
  ".agent-detail-grid",
  ".agent-evaluation-workspace",
  ".agent-detail-kpis",
  ".company-drawer",
  ".lead-quick-view",
  ".deal-quick-view",
  ".order-detail",
  ".tab-panel"
];

const surfaces = [
  ".ui-page-layout > *",
  ".records-main > *",
  ".agents-workspace > *",
  ".admin-workspace > *",
  ".agent-detail > *",
  ".action-dashboard > *",
  ".crm-workspace > *",
  ".deals-workspace > *",
  ".orders-workspace > *",
  ".integrations-workspace > *",
  ".command-center-workspace > *",
  ".operations-dashboard > *",
  ".reports-workspace > *",
  ".workspace-main > *",
  ".lead-detail > *",
  ".tab-panel",
  '[role="tabpanel"]',
  "[data-motion-key]",
  ".ui-overlay-body > *",
  ...groups.map((group) => `${group} > *`)
].join(",");

const immediate =
  "nav, .detail-tabs, .workspace-rail, .state-block, .refresh-error, .notification-alerts, [role='alert'], [role='status']";
const tabContent = ".tab-panel, .agent-detail > :not(header, nav, .agent-detail-kpis)";

// Observe mounted surfaces only; changes to existing records must not replay the entrance.
export function useWorkspaceMotion(navigationKey: string) {
  const ref = useRef<HTMLDivElement>(null);
  const seen = useRef(new WeakSet<Element>());
  const previousNavigation = useRef(navigationKey);
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root || typeof root.animate !== "function") return;
    const preference = window.matchMedia("(prefers-reduced-motion: reduce)");
    const styles = getComputedStyle(root);
    const milliseconds = (name: string, fallback: number): number => {
      const value = styles.getPropertyValue(name).trim();
      const amount = parseFloat(value);
      // Production CSS minification can turn 1000ms into 1s.
      return Number.isFinite(amount) && amount >= 0
        ? amount * (value.endsWith("s") && !value.endsWith("ms") ? 1000 : 1)
        : fallback;
    };
    const duration = milliseconds("--motion-reveal", 1000);
    const stagger = milliseconds("--motion-stagger", 140);
    const staggerLimit = milliseconds("--motion-stagger-limit", 420);
    const distance = styles.getPropertyValue("--motion-distance").trim() || "14px";
    const easing =
      styles.getPropertyValue("--motion-ease").trim() || "cubic-bezier(0.22, 0.61, 0.36, 1)";
    const running = new Map<Element, Animation>();
    const navigationChanged = previousNavigation.current !== navigationKey;
    // React Strict Mode repeats setup for the same navigation after cancelling it.
    if (!navigationChanged) seen.current = new WeakSet<Element>();
    previousNavigation.current = navigationKey;

    const reveal = (replay?: Element): void => {
      const candidates = Array.from(root.querySelectorAll<HTMLElement>(surfaces));
      const fresh = candidates.filter(
        (element) => !seen.current.has(element) || element === replay || replay?.contains(element)
      );
      for (const element of fresh) seen.current.add(element);
      if (preference.matches) return;
      const sections = fresh.filter(
        (element) => !element.matches(groups.join(",")) || !element.querySelector(surfaces)
      );
      const topLevel = sections.filter(
        (element) => !sections.some((parent) => parent !== element && parent.contains(element))
      );
      let index = 0;
      for (const element of topLevel) {
        if (
          element.matches(immediate) ||
          element.closest("[hidden], [inert], [aria-hidden='true']") ||
          !element.getClientRects().length ||
          Array.from(running.keys()).some(
            (parent) => parent !== element && parent.contains(element)
          )
        )
          continue;
        running.get(element)?.cancel();
        const animation = element.animate(
          [
            { opacity: 0, translate: `0 ${distance}` },
            { opacity: 1, translate: "0 0" }
          ],
          {
            duration,
            delay: Math.min(index++ * stagger, staggerLimit),
            easing,
            fill: "backwards"
          }
        );
        running.set(element, animation);
        const finished = (): void => {
          if (running.get(element) === animation) running.delete(element);
        };
        void animation.finished.then(finished, finished);
      }
    };
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === "attributes") reveal(record.target as Element);
      }
      // Start before the next paint so asynchronously loaded content cannot flash first.
      if (records.some((record) => record.addedNodes.length)) reveal();
    });
    const stop = (): void => {
      if (preference.matches) for (const animation of running.values()) animation.cancel();
    };
    if (navigationChanged) {
      for (const element of root.querySelectorAll(tabContent)) {
        seen.current.delete(element);
        for (const child of element.querySelectorAll(surfaces)) seen.current.delete(child);
      }
    }
    reveal();
    observer.observe(root, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-motion-key"]
    });
    preference.addEventListener("change", stop);
    return () => {
      observer.disconnect();
      preference.removeEventListener("change", stop);
      for (const animation of running.values()) animation.cancel();
    };
  }, [navigationKey]);
  return ref;
}
