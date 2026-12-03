/** @vitest-environment happy-dom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LoginPage } from "./LoginPage.js";

const { login } = vi.hoisted(() => ({ login: vi.fn() }));
vi.mock("./AuthProvider.js", () => ({ useAuth: () => ({ login }) }));

afterEach(cleanup);
beforeEach(() => {
  login.mockReset();
});

describe("LoginPage", () => {
  it("keeps the visual decorative and settles it while a hidden password is focused", () => {
    const { container } = render(<LoginPage />);
    const page = container.querySelector("main");
    expect(container.querySelector(".login-visual")?.getAttribute("aria-hidden")).toBe("true");
    fireEvent.focus(screen.getByLabelText("Password"));
    expect(page?.getAttribute("data-private")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Show secret" }));
    expect(screen.getByLabelText("Password").getAttribute("type")).toBe("text");
    expect(page?.getAttribute("data-private")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Hide secret" }));
    fireEvent.blur(screen.getByLabelText("Password"));
    expect(page?.getAttribute("data-private")).toBe("false");
  });

  it("uses the existing login contract and announces authentication errors", async () => {
    login.mockRejectedValueOnce(new Error("Rejected"));
    render(<LoginPage />);
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "person@example.com" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "test-password" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe("Invalid email or password.")
    );
    expect(login).toHaveBeenCalledWith({ email: "person@example.com", password: "test-password" });
    expect(screen.getByRole("button", { name: "Sign in" }).hasAttribute("disabled")).toBe(false);
  });

  it("disables the submit action while authentication is pending", async () => {
    let finish!: () => void;
    login.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        })
    );
    render(<LoginPage />);
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "person@example.com" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "test-password" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(screen.getByRole("button", { name: "Signing in..." }).hasAttribute("disabled")).toBe(
      true
    );
    finish();
    await waitFor(() => expect(screen.getByRole("button", { name: "Sign in" })).toBeTruthy());
  });
});
