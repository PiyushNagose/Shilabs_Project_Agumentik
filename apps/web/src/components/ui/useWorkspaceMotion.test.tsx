/** @vitest-environment happy-dom */
import { act, cleanup, render } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useWorkspaceMotion } from "./useWorkspaceMotion.js";

function Workspace({ navigation = "overview", content = "Original", view = "grid", panel = true }) {
  const ref = useWorkspaceMotion(navigation);
  return (
    <div ref={ref}>
      <section className="agent-detail">
        <header>Heading</header>
        <nav>Navigation</nav>
        {panel ? (
          <section className="tab-panel">
            <section data-testid="first">{content}</section>
            <section data-testid="second">More content</section>
            <p role="alert">Important</p>
          </section>
        ) : null}
      </section>
      <section data-motion-key={view}>Collection</section>
    </div>
  );
}

describe("workspace content motion", () => {
  let reduced = false;
  let onPreferenceChange: () => void;
  const cancel = vi.fn();
  const animate = vi.fn<
    (
      frames: Keyframe[],
      options: KeyframeAnimationOptions
    ) => {
      cancel: typeof cancel;
      finished: Promise<void>;
    }
  >(() => ({ cancel, finished: new Promise<void>(() => undefined) }));
  beforeEach(() => {
    reduced = false;
    animate.mockClear();
    cancel.mockClear();
    vi.spyOn(HTMLElement.prototype, "getClientRects").mockReturnValue([
      {}
    ] as unknown as DOMRectList);
    vi.stubGlobal("matchMedia", () => ({
      get matches() {
        return reduced;
      },
      addEventListener: (_: string, listener: () => void) => {
        onPreferenceChange = listener;
      },
      removeEventListener: vi.fn()
    }));
    Object.defineProperty(HTMLElement.prototype, "animate", { configurable: true, value: animate });
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    Reflect.deleteProperty(HTMLElement.prototype, "animate");
  });

  it("reveals ordered sections, not navigation or alerts, before the first paint", () => {
    render(<Workspace />);
    expect(animate).toHaveBeenCalledTimes(4);
    expect(animate.mock.calls.map((call) => call[1].delay)).toEqual([0, 140, 280, 420]);
    expect(animate).toHaveBeenCalledWith(
      [
        { opacity: 0, translate: "0 14px" },
        { opacity: 1, translate: "0 0" }
      ],
      expect.objectContaining({ duration: 1000, fill: "backwards" })
    );
  });

  it("does not replay mounted sections when record text changes", async () => {
    const { rerender } = render(<Workspace />);
    animate.mockClear();
    await act(async () => {
      rerender(<Workspace content="Updated by realtime" />);
      await Promise.resolve();
    });
    expect(animate).not.toHaveBeenCalled();
  });

  it("reads minified CSS seconds as milliseconds in production", () => {
    const tokens: Record<string, string> = {
      "--motion-reveal": "1s",
      "--motion-stagger": ".14s",
      "--motion-stagger-limit": ".42s"
    };
    vi.stubGlobal("getComputedStyle", () => ({
      getPropertyValue: (name: string) => tokens[name] ?? ""
    }));
    render(<Workspace />);
    expect(animate.mock.calls.map((call) => call[1].duration)).toEqual([1000, 1000, 1000, 1000]);
    expect(animate.mock.calls.map((call) => call[1].delay)).toEqual([0, 140, 280, 420]);
  });

  it("restarts correctly after the Strict Mode setup and cleanup check", () => {
    render(
      <StrictMode>
        <Workspace />
      </StrictMode>
    );
    expect(animate).toHaveBeenCalledTimes(8);
    expect(cancel).toHaveBeenCalledTimes(4);
  });

  it("reveals asynchronously mounted sections without reanimating the heading", async () => {
    const { rerender } = render(<Workspace panel={false} />);
    animate.mockClear();
    await act(async () => {
      rerender(<Workspace />);
      await Promise.resolve();
    });
    expect(animate).toHaveBeenCalledTimes(2);
  });

  it("replays tab content on navigation while keeping the heading stable", () => {
    const { rerender } = render(<Workspace />);
    animate.mockClear();
    rerender(<Workspace navigation="evaluation" />);
    expect(animate).toHaveBeenCalledTimes(2);
    expect(cancel).toHaveBeenCalled();
  });

  it("reveals portal details loaded after a drawer has already opened", async () => {
    function DrawerContent({ loaded = false }) {
      const ref = useWorkspaceMotion("drawer");
      return (
        <div className="ui-overlay-body" ref={ref}>
          {loaded ? (
            <div className="company-drawer">
              <header>Company</header>
              <dl>Details</dl>
            </div>
          ) : (
            <div className="state-block">Loading</div>
          )}
        </div>
      );
    }
    const { rerender } = render(<DrawerContent />);
    expect(animate).not.toHaveBeenCalled();
    await act(async () => {
      rerender(<DrawerContent loaded />);
      await Promise.resolve();
    });
    expect(animate).toHaveBeenCalledTimes(2);
  });

  it("replays an explicit view switch without replaying unrelated sections", async () => {
    const { rerender } = render(<Workspace />);
    animate.mockClear();
    await act(async () => {
      rerender(<Workspace view="list" />);
      await Promise.resolve();
    });
    expect(animate).toHaveBeenCalledTimes(1);
  });

  it("honors reduced motion and does not replay old data after it is disabled", async () => {
    reduced = true;
    const { rerender } = render(<Workspace />);
    expect(animate).not.toHaveBeenCalled();
    reduced = false;
    await act(async () => {
      rerender(<Workspace content="Updated" />);
      await Promise.resolve();
    });
    expect(animate).not.toHaveBeenCalled();
  });

  it("cancels active animation when reduced motion is enabled or the view unmounts", () => {
    const { unmount } = render(<Workspace />);
    reduced = true;
    onPreferenceChange();
    expect(cancel).toHaveBeenCalledTimes(4);
    cancel.mockClear();
    unmount();
    expect(cancel).toHaveBeenCalledTimes(4);
  });
});
