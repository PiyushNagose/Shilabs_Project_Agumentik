import { z } from "zod";
import { AppError } from "../../shared/errors.js";

export function inboundEmailRoutes(env: NodeJS.ProcessEnv = process.env): Map<string, string> {
  if (!env.AWS_SES_INBOUND_ROUTES?.trim()) return new Map();
  let value: unknown;
  try {
    value = JSON.parse(env.AWS_SES_INBOUND_ROUTES);
  } catch {
    throw new AppError(503, "PROVIDER_ERROR", "Incoming email routing needs attention.");
  }
  const parsed = z.record(z.email(), z.string().trim().min(1)).safeParse(value);
  if (!parsed.success)
    throw new AppError(503, "PROVIDER_ERROR", "Incoming email routing needs attention.");
  const routes = new Map<string, string>();
  for (const [address, workspaceId] of Object.entries(parsed.data)) {
    const key = address.toLowerCase();
    if (routes.has(key))
      throw new AppError(503, "PROVIDER_ERROR", "Incoming email routing needs attention.");
    routes.set(key, workspaceId);
  }
  return routes;
}

export function routeInboundEmail(
  recipients: string[],
  env: NodeJS.ProcessEnv = process.env
): {
  workspaceId?: string;
  blocked: boolean;
} {
  const routes = inboundEmailRoutes(env);
  const ids = new Set(
    recipients.flatMap((address) => {
      const workspaceId = routes.get(address.trim().toLowerCase());
      return workspaceId ? [workspaceId] : [];
    })
  );
  if (ids.size === 1) return { workspaceId: [...ids][0], blocked: false };
  return { blocked: routes.size > 0 };
}
