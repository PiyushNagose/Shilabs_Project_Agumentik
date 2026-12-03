import type React from "react";
import { useEffect, useState } from "react";
import type { PublicUser } from "@shilabs/shared-types";
import {
  BriefcaseBusiness,
  ChevronDown,
  PanelLeftClose,
  PanelLeftOpen,
  Settings2,
  Sparkles,
  Workflow,
  X
} from "lucide-react";
import type { AppRouteId } from "../../app/routing.js";
import { appPath, appRoutes } from "../../app/routing.js";
import { ProfileMenu } from "./ProfileMenu.js";

const navigationGroups = [
  {
    id: "sales",
    label: "Sales",
    icon: BriefcaseBusiness,
    routes: ["crm", "contacts", "companies", "deals", "orders"]
  },
  {
    id: "automation",
    label: "Automation",
    icon: Workflow,
    routes: ["agents", "workflows", "command-center", "integrations"]
  },
  {
    id: "workspace",
    label: "Workspace",
    icon: Settings2,
    routes: ["operations", "users", "team", "reports", "settings", "workspace"]
  }
] as const;

function savedGroups(): Record<string, boolean> {
  try {
    const value: unknown = JSON.parse(localStorage.getItem("shilabs.sidebar.groups") ?? "null");
    if (value && typeof value === "object") {
      return Object.fromEntries(
        navigationGroups.map(({ id }) => [id, (value as Record<string, unknown>)[id] !== false])
      );
    }
  } catch {
    /* Older preferences can be ignored. */
  }
  return { sales: true, automation: true, workspace: true };
}

export function Sidebar({
  activeRoute,
  allowedRoutes,
  collapsed,
  mobileOpen,
  user,
  onCollapse,
  onCloseMobile,
  onNavigate,
  onLogout
}: {
  activeRoute: AppRouteId;
  allowedRoutes: readonly AppRouteId[];
  collapsed: boolean;
  mobileOpen: boolean;
  user: PublicUser;
  onCollapse: () => void;
  onCloseMobile: () => void;
  onNavigate: (routeId: AppRouteId) => void;
  onLogout: () => void;
}): React.JSX.Element {
  const [openGroups, setOpenGroups] = useState(savedGroups);
  const compact = collapsed && !mobileOpen;
  useEffect(() => {
    const group = navigationGroups.find(({ routes }) =>
      (routes as readonly string[]).includes(activeRoute)
    );
    if (group) setOpenGroups((current) => ({ ...current, [group.id]: true }));
  }, [activeRoute]);

  function toggleGroup(id: string): void {
    setOpenGroups((current) => {
      const next = { ...current, [id]: !current[id] };
      localStorage.setItem("shilabs.sidebar.groups", JSON.stringify(next));
      return next;
    });
  }

  function routeLink(routeId: AppRouteId): React.JSX.Element {
    const route = appRoutes[routeId];
    const RouteIcon = route.icon;
    const active = activeRoute === routeId;
    return (
      <a
        aria-current={active ? "page" : undefined}
        aria-label={compact ? route.label : undefined}
        className={active ? "active-nav" : ""}
        href={appPath({ id: routeId, leadId: null })}
        key={routeId}
        title={compact ? route.label : undefined}
        onClick={(event) => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          onCloseMobile();
          onNavigate(routeId);
        }}
      >
        <RouteIcon size={18} strokeWidth={1.8} aria-hidden="true" />
        <span>{route.label}</span>
      </a>
    );
  }
  return (
    <>
      <aside
        className={`app-sidebar${mobileOpen ? " mobile-open" : ""}`}
        aria-label="Application navigation"
      >
        <div className="sidebar-brand">
          <span className="sidebar-brand-mark" aria-hidden="true">
            <Sparkles size={20} />
          </span>
          <span className="sidebar-brand-copy">
            <small>Shilabs Platform</small>
            <strong>AI Sales Engine</strong>
          </span>
          <button
            className="sidebar-mobile-close"
            aria-label="Close navigation"
            type="button"
            onClick={onCloseMobile}
          >
            <X size={18} />
          </button>
        </div>
        <nav className="app-sidebar-nav" aria-label="Primary">
          {allowedRoutes.includes("dashboard") ? routeLink("dashboard") : null}
          {navigationGroups.map((group) => {
            const routes = (group.routes as readonly AppRouteId[]).filter((routeId) =>
              allowedRoutes.includes(routeId)
            );
            if (!routes.length) return null;
            const isOpen = compact || openGroups[group.id];
            const GroupIcon = group.icon;
            return (
              <section className={`sidebar-nav-group${isOpen ? " is-open" : ""}`} key={group.id}>
                <button
                  type="button"
                  className="sidebar-group-toggle"
                  aria-expanded={Boolean(isOpen)}
                  aria-controls={`sidebar-group-${group.id}`}
                  onClick={() => toggleGroup(group.id)}
                  title={`${isOpen ? "Fold" : "Expand"} ${group.label}`}
                >
                  <GroupIcon size={14} aria-hidden="true" />
                  <span>{group.label}</span>
                  <ChevronDown size={14} className="sidebar-group-chevron" aria-hidden="true" />
                </button>
                <div
                  className="sidebar-group-reveal"
                  id={`sidebar-group-${group.id}`}
                  aria-hidden={!isOpen}
                  {...(!isOpen ? { inert: "" } : {})}
                >
                  <div className="sidebar-group-links">{routes.map(routeLink)}</div>
                </div>
              </section>
            );
          })}
        </nav>
        <div className="sidebar-footer">
          <ProfileMenu
            allowedRoutes={allowedRoutes}
            collapsed={compact}
            user={user}
            onLogout={onLogout}
            onNavigate={onNavigate}
          />
          <button
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            className="sidebar-collapse"
            title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            type="button"
            onClick={onCollapse}
          >
            {collapsed ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}
            <span>Collapse</span>
          </button>
        </div>
      </aside>
      {mobileOpen ? (
        <button
          className="sidebar-backdrop"
          aria-label="Close navigation"
          type="button"
          onClick={onCloseMobile}
        />
      ) : null}
    </>
  );
}
