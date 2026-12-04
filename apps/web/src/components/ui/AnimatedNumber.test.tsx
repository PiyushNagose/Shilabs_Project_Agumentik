/** @vitest-environment happy-dom */
import { StrictMode } from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AnimatedNumber } from "./AnimatedNumber.js";

describe("animated summary numbers", () => {
  let nextFrame = 0;
  let reduced = false;
  let onPreferenceChange: () => void;
  const callbacks = new Map<number, FrameRequestCallback>();
  const frame = (now: number): void => {
    const pending = Array.from(callbacks.values());
    callbacks.clear();
    for (const callback of pending) callback(now);
  };
  beforeEach(() => {
    reduced = false;
    nextFrame = 0;
    callbacks.clear();
    vi.stubGlobal("IntersectionObserver", undefined);
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      callbacks.set(++nextFrame, callback);
      return nextFrame;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => callbacks.delete(id));
    vi.stubGlobal("matchMedia", () => ({
      get matches() {
        return reduced;
      },
      addEventListener: (_: string, callback: () => void) => {
        onPreferenceChange = callback;
      },
      removeEventListener: vi.fn()
    }));
    Object.defineProperty(HTMLElement.prototype, "getAnimations", {
      configurable: true,
      value: () => []
    });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    Reflect.deleteProperty(HTMLElement.prototype, "getAnimations");
  });
  it("counts visually while keeping the real value available without layout duplication", () => {
    const { container } = render(
      <strong>
        <AnimatedNumber value={100} />
      </strong>
    );
    const counter = container.querySelector("[data-counting]");
    const display = container.querySelector<HTMLElement>(".ui-number-display");
    expect(display?.getAttribute("aria-hidden")).toBe("true");
    expect(container.textContent).toBe("100");
    expect(display?.dataset.display).toBe("0");
    act(() => {
      frame(0);
      frame(500);
    });
    expect(display?.dataset.display).toBe("88");
    expect(counter?.textContent).toBe("100");
    act(() => {
      frame(1000);
    });
    expect(container.querySelector("[data-counting]")).toBeNull();
    expect(callbacks.size).toBe(0);
  });
  it("keeps dates and unavailable text unchanged, and does not animate zero", () => {
    const { container } = render(
      <>
        <AnimatedNumber value="Unavailable" />
        <AnimatedNumber value={0} />
      </>
    );
    expect(screen.getByText("Unavailable")).toBeTruthy();
    expect(container.querySelector("[data-counting]")).toBeNull();
    expect(callbacks.size).toBe(0);
  });
  it("preserves currency formatting, decimals and suffixes", () => {
    const { container } = render(
      <>
        <AnimatedNumber value="1250.5" currency="INR" locale="en-IN" />
        <AnimatedNumber value={81.5} suffix="%" />
      </>
    );
    expect(screen.getByText("₹1,250.50")).toBeTruthy();
    expect(screen.getByText("81.5%")).toBeTruthy();
    act(() => {
      frame(0);
      frame(500);
    });
    expect(container.querySelectorAll<HTMLElement>(".ui-number-display")[1]?.dataset.display).toBe(
      "71.3%"
    );
  });
  it("updates live data immediately without restarting a finished entrance", () => {
    const { rerender, container } = render(<AnimatedNumber value={100} />);
    act(() => {
      frame(0);
      frame(1000);
    });
    rerender(<AnimatedNumber value={150} />);
    expect(container.textContent).toBe("150");
    expect(container.querySelector("[data-counting]")).toBeNull();
    expect(callbacks.size).toBe(0);
  });
  it("shows final values immediately for reduced motion without replaying later", () => {
    reduced = true;
    const { container, rerender } = render(<AnimatedNumber value={100} />);
    expect(callbacks.size).toBe(0);
    expect(container.textContent).toBe("100");
    reduced = false;
    rerender(<AnimatedNumber value={200} />);
    expect(container.textContent).toBe("200");
    expect(callbacks.size).toBe(0);
  });

  it("follows the parent reveal and restores the exact final value when it finishes", () => {
    class Effect {
      getKeyframes() {
        return [{ opacity: 0 }, { opacity: 1 }];
      }
      getComputedTiming() {
        return { progress: 0.35 };
      }
    }
    vi.stubGlobal("KeyframeEffect", Effect);
    const reveal = { effect: new Effect(), playState: "running" };
    Object.defineProperty(HTMLElement.prototype, "getAnimations", {
      configurable: true,
      value: function (this: HTMLElement) {
        return this.tagName === "SECTION" ? [reveal] : [];
      }
    });
    const { container } = render(
      <section>
        <AnimatedNumber value={100} />
      </section>
    );
    act(() => {
      frame(0);
    });
    expect(container.querySelector<HTMLElement>(".ui-number-display")?.dataset.display).toBe("35");
    reveal.playState = "finished";
    act(() => {
      frame(500);
    });
    expect(container.querySelector("[data-counting]")).toBeNull();
    expect(container.textContent).toBe("100");
    expect(callbacks.size).toBe(0);
  });

  it("waits for hidden or offscreen metrics to become visible", () => {
    vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([] as unknown as DOMRectList);
    let reveal!: () => void;
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
          reveal = () => callback([{ isIntersecting: true }]);
        }
        observe = vi.fn();
        disconnect = vi.fn();
      }
    );
    const { container } = render(<AnimatedNumber value={100} />);
    expect(callbacks.size).toBe(0);
    expect(container.querySelector("[data-counting]")).toBeNull();
    reveal();
    act(() => {
      frame(0);
      frame(500);
    });
    expect(container.querySelector<HTMLElement>(".ui-number-display")?.dataset.display).toBe("88");
  });
  it("supports Strict Mode and cancels frames when unmounted", () => {
    const { unmount, container } = render(
      <StrictMode>
        <AnimatedNumber value={100} />
      </StrictMode>
    );
    act(() => {
      frame(0);
      frame(500);
    });
    expect(container.querySelector<HTMLElement>(".ui-number-display")?.dataset.display).toBe("88");
    reduced = true;
    onPreferenceChange();
    expect(container.querySelector("[data-counting]")).toBeNull();
    unmount();
    expect(callbacks.size).toBe(0);
  });

  it("does not play through a closed native disclosure even when its contents have geometry", () => {
    const { container } = render(
      <details>
        <summary>Performance</summary>
        <AnimatedNumber value={100} />
      </details>
    );
    expect(container.querySelector("[data-counting]")).toBeNull();
    expect(callbacks.size).toBe(0);
    const disclosure = container.querySelector("details");
    if (!disclosure) throw new Error("Disclosure missing");
    act(() => {
      disclosure.open = true;
      disclosure.dispatchEvent(new Event("toggle"));
      frame(0);
      frame(500);
    });
    expect(container.querySelector<HTMLElement>(".ui-number-display")?.dataset.display).toBe("88");
  });
});
