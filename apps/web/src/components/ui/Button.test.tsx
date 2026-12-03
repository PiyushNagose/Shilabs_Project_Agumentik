/** @vitest-environment happy-dom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Send } from "lucide-react";
import { Button } from "./Button.js";

afterEach(cleanup);
describe("action button feedback", () => {
  it("keeps the command name and sends exactly once while hover copy is decorative", () => {
    const onClick = vi.fn();
    render(
      <Button variant="primary" onClick={onClick}>
        <Send size={16} />
        Send email
      </Button>
    );
    const button = screen.getByRole("button", { name: "Send email" });
    fireEvent.mouseOver(button);
    expect(screen.getByRole("button", { name: "Send email" })).toBe(button);
    expect(screen.getByText("Move it forward").getAttribute("aria-hidden")).toBe("true");
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });
  it("keeps busy and disabled commands out of the animated state", () => {
    render(
      <Button variant="primary" aria-busy disabled>
        <Send size={16} />
        Sending...
      </Button>
    );
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Sending..." }).disabled).toBe(
      true
    );
    expect(screen.queryByText("Move it forward")).toBeNull();
  });
  it("preserves an icon-only command's accessible label", () => {
    render(
      <Button iconOnly variant="primary" aria-label="Send email">
        <Send size={16} />
      </Button>
    );
    expect(screen.getByRole("button", { name: "Send email" })).toBeTruthy();
    expect(screen.queryByText("Move it forward")).toBeNull();
  });
});
