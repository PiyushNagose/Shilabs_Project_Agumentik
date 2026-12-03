/** @vitest-environment happy-dom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PublicUser } from "@shilabs/shared-types";
import { Sidebar } from "./Sidebar.js";

const user: PublicUser = {
  id: "user",
  firstName: "Sales",
  lastName: "Owner",
  email: "owner@example.test",
  role: "SALES_REP",
  status: "ACTIVE",
  createdAt: "2026-12-03",
  updatedAt: "2026-12-03"
};
const props = {
  activeRoute: "crm" as const,
  allowedRoutes: ["dashboard", "crm", "deals", "agents"] as const,
  collapsed: false,
  mobileOpen: false,
  user,
  onCollapse: vi.fn(),
  onCloseMobile: vi.fn(),
  onNavigate: vi.fn(),
  onLogout: vi.fn()
};
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.clearAllMocks();
});

describe("grouped sidebar", () => {
  it("only renders permitted routes and persists the folded group", () => {
    render(<Sidebar {...props} />);
    expect(screen.queryByRole("link", { name: "Users" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Sales" }));
    const group = document.getElementById("sidebar-group-sales");
    expect(group?.getAttribute("aria-hidden")).toBe("true");
    expect(group?.hasAttribute("inert")).toBe(true);
    const preferences = JSON.parse(
      localStorage.getItem("shilabs.sidebar.groups") ?? "{}"
    ) as Record<string, boolean>;
    expect(preferences.sales).toBe(false);
  });
  it("opens the active route group on navigation and keeps modified clicks native", () => {
    const { rerender } = render(<Sidebar {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Automation" }));
    rerender(<Sidebar {...props} activeRoute="agents" />);
    expect(screen.getByRole("button", { name: "Automation" }).getAttribute("aria-expanded")).toBe(
      "true"
    );
    fireEvent.click(screen.getByRole("link", { name: "Agents" }), { ctrlKey: true });
    expect(props.onNavigate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("link", { name: "Agents" }));
    expect(props.onNavigate).toHaveBeenCalledWith("agents");
  });
  it("keeps route labels accessible in compact mode", () => {
    render(<Sidebar {...props} collapsed />);
    expect(screen.getByRole("link", { name: "CRM" }).getAttribute("title")).toBe("CRM");
    expect(screen.getByRole("button", { name: "Expand sidebar" })).toBeTruthy();
  });
});
