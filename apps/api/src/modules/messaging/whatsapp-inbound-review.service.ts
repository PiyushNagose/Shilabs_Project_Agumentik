import { z } from "zod";
import type { InboundWhatsAppReviewDto } from "@shilabs/shared-types";
import { Prisma } from "@prisma/client";
import { prisma } from "../../shared/prisma.js";
import { AppError } from "../../shared/errors.js";
import type { AuthenticatedUser } from "../auth/auth.types.js";
import { isWorkspaceManager } from "../authorization/workspace-permissions.js";
import { publishRealtimeEvent } from "../realtime/realtime.service.js";
import { processInboundMessage } from "./messaging.service.js";
import {
  normalizeWhatsAppPhone,
  whatsappInboundRoutes,
  whatsappReviewWhere
} from "./whatsapp-inbound-routing.js";

const snapshotSchema = z.object({
  id: z.string().min(1),
  from: z.string().min(1),
  body: z.string(),
  timestamp: z.string().optional(),
  type: z.string().optional(),
  replyToProviderMessageId: z.string().optional(),
  media: z.array(z.json())
});
function snapshot(payload: Prisma.JsonValue) {
  const parsed = z.object({ _inboundReview: snapshotSchema }).safeParse(payload);
  if (!parsed.success)
    throw new AppError(409, "CONFLICT", "The stored message cannot be reviewed.");
  return parsed.data._inboundReview;
}
function workspace(actor: AuthenticatedUser): string {
  if (!actor.activeWorkspaceId || !isWorkspaceManager(actor))
    throw new AppError(403, "AUTHORIZATION_ERROR", "Manager access required.");
  return actor.activeWorkspaceId;
}
export async function listWhatsAppReview(
  actor: AuthenticatedUser,
  page: number
): Promise<InboundWhatsAppReviewDto> {
  const workspaceId = workspace(actor);
  const where = whatsappReviewWhere(workspaceId);
  const [items, total] = await prisma.$transaction([
    prisma.whatsAppProviderEvent.findMany({
      where,
      orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * 20,
      take: 20
    }),
    prisma.whatsAppProviderEvent.count({ where })
  ]);
  return {
    receivingNumbers: [...whatsappInboundRoutes()]
      .filter(([, id]) => id === workspaceId)
      .map(([key]) =>
        key.startsWith("meta:")
          ? "Business WhatsApp number configured"
          : key.replace(/^twilio:/u, "")
      ),
    items: items.map((item) => {
      const message = snapshot(item.payload);
      return {
        id: item.id,
        fromPhone: normalizeWhatsAppPhone(message.from) ?? message.from,
        textBody: message.body,
        receivedAt: item.receivedAt.toISOString(),
        reason:
          item.failureCode === "REVIEW_AMBIGUOUS_LEAD_MATCH"
            ? "More than one matching lead"
            : "No active matching lead"
      };
    }),
    total,
    page,
    pageSize: 20,
    totalPages: Math.ceil(total / 20)
  };
}
export async function linkWhatsAppReview(
  actor: AuthenticatedUser,
  id: string,
  leadId: string
): Promise<void> {
  const workspaceId = workspace(actor);
  const event = await prisma.whatsAppProviderEvent.findFirst({
    where: { id, workspaceId, type: "INBOUND_MESSAGE" }
  });
  if (!event) throw new AppError(404, "NOT_FOUND", "Incoming WhatsApp message not found.");
  if (event.provider !== "META_WHATSAPP" && event.provider !== "TWILIO")
    throw new AppError(409, "CONFLICT", "Unsupported message provider.");
  if (
    event.failureCode !== null &&
    !["REVIEW_LEAD_NOT_FOUND", "REVIEW_AMBIGUOUS_LEAD_MATCH"].includes(event.failureCode)
  )
    throw new AppError(409, "CONFLICT", "This message is no longer awaiting review.");
  const message = snapshot(event.payload);
  await processInboundMessage({
    provider: event.provider,
    message,
    payload: event.payload as Prisma.InputJsonObject,
    review: { actor, eventId: id, leadId }
  });
  await publishRealtimeEvent({
    workspaceId,
    entityType: "operations",
    action: "incoming-whatsapp-linked"
  });
}
export async function dismissWhatsAppReview(actor: AuthenticatedUser, id: string): Promise<void> {
  const workspaceId = workspace(actor);
  await prisma.$transaction(async (tx) => {
    const changed = await tx.whatsAppProviderEvent.updateMany({
      where: { ...whatsappReviewWhere(workspaceId), id },
      data: { failureCode: "DISMISSED_BY_USER", failureMessage: "Dismissed after review." }
    });
    if (!changed.count)
      throw new AppError(409, "CONFLICT", "This message is no longer awaiting review.");
    await tx.auditEvent.create({
      data: {
        workspaceId,
        actorType: "USER",
        actorId: actor.id,
        entityType: "WhatsAppProviderEvent",
        entityId: id,
        action: "INBOUND_WHATSAPP_DISMISSED"
      }
    });
  });
  await publishRealtimeEvent({
    workspaceId,
    entityType: "operations",
    action: "incoming-whatsapp-dismissed"
  });
}
