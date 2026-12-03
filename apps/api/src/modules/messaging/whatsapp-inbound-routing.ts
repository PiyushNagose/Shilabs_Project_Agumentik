import { z } from "zod";
import { AppError } from "../../shared/errors.js";

export function normalizeWhatsAppPhone(value: string | null | undefined): string | null {
  const number = value
    ?.replace(/^whatsapp:/iu, "")
    .trim()
    .replace(/[()\s.-]/gu, "");
  return number && /^\+?[1-9]\d{7,14}$/u.test(number)
    ? number.startsWith("+")
      ? number
      : `+${number}`
    : null;
}

export function whatsappInboundRoutes(env: NodeJS.ProcessEnv = process.env): Map<string, string> {
  if (!env.WHATSAPP_INBOUND_ROUTES?.trim()) return new Map();
  let value: unknown;
  try {
    value = JSON.parse(env.WHATSAPP_INBOUND_ROUTES);
  } catch {
    throw new AppError(503, "PROVIDER_ERROR", "Incoming WhatsApp routing needs attention.");
  }
  const parsed = z
    .record(z.string().regex(/^(meta:\d+|twilio:\+[1-9]\d{7,14})$/u), z.string().trim().min(1))
    .safeParse(value);
  if (!parsed.success)
    throw new AppError(503, "PROVIDER_ERROR", "Incoming WhatsApp routing needs attention.");
  return new Map(Object.entries(parsed.data));
}

export function routeWhatsAppInbound(
  provider: "META_WHATSAPP" | "TWILIO",
  recipient: string | undefined,
  env?: NodeJS.ProcessEnv
): { workspaceId?: string; blocked: boolean } {
  const routes = whatsappInboundRoutes(env);
  const key =
    provider === "META_WHATSAPP"
      ? `meta:${recipient ?? ""}`
      : `twilio:${normalizeWhatsAppPhone(recipient) ?? ""}`;
  const workspaceId = routes.get(key);
  return { workspaceId, blocked: routes.size > 0 && !workspaceId };
}

export function whatsappReviewWhere(workspaceId: string) {
  return {
    workspaceId,
    type: "INBOUND_MESSAGE" as const,
    failureCode: { in: ["REVIEW_LEAD_NOT_FOUND", "REVIEW_AMBIGUOUS_LEAD_MATCH"] }
  };
}
