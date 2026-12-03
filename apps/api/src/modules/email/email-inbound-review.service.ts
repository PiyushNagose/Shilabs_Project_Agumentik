import type { InboundEmailReviewDto, SesInboundEmailDto } from "@shilabs/shared-types";
import { prisma } from "../../shared/prisma.js";
import { AppError } from "../../shared/errors.js";
import type { AuthenticatedUser } from "../auth/auth.types.js";
import { isWorkspaceManager } from "../authorization/workspace-permissions.js";
import { publishRealtimeEvent } from "../realtime/realtime.service.js";
import { inboundEmailRoutes } from "./email-inbound-routing.js";
import { ingestSesInboundEmail } from "./email.service.js";

const reviewCodes = [
  "REVIEW_LEAD_NOT_FOUND",
  "REVIEW_AMBIGUOUS_LEAD_MATCH",
  "REVIEW_CONTACT_EMAIL_MISMATCH",
  "REVIEW_LEAD_STATUS_FORBIDS_REPLY_PROCESSING"
];

export function inboundReviewWhere(workspaceId: string) {
  return { workspaceId, status: "FAILED" as const, failureCode: { in: reviewCodes } };
}

function workspace(actor: AuthenticatedUser): string {
  if (!actor.activeWorkspaceId || !isWorkspaceManager(actor))
    throw new AppError(403, "AUTHORIZATION_ERROR", "Manager access required");
  return actor.activeWorkspaceId;
}

export async function listInboundEmailReview(
  actor: AuthenticatedUser,
  page: number
): Promise<InboundEmailReviewDto> {
  const workspaceId = workspace(actor);
  const where = inboundReviewWhere(workspaceId);
  const [items, total] = await prisma.$transaction([
    prisma.inboundEmail.findMany({
      where,
      orderBy: [{ receivedAt: "desc" }, { id: "desc" }],
      skip: (page - 1) * 20,
      take: 20
    }),
    prisma.inboundEmail.count({ where })
  ]);
  return {
    receivingAddresses: [...inboundEmailRoutes()]
      .filter(([, id]) => id === workspaceId)
      .map(([address]) => address),
    items: items.map((item) => ({
      id: item.id,
      fromEmail: item.fromEmail,
      subject: item.subject,
      textBody: item.textBody,
      receivedAt: item.receivedAt.toISOString(),
      reason:
        item.failureCode === "REVIEW_AMBIGUOUS_LEAD_MATCH"
          ? "More than one matching lead"
          : item.failureCode === "REVIEW_CONTACT_EMAIL_MISMATCH"
            ? "Sender needs verification"
            : "No active matching lead"
    })),
    total,
    page,
    pageSize: 20,
    totalPages: Math.ceil(total / 20)
  };
}

export async function linkInboundEmail(
  actor: AuthenticatedUser,
  id: string,
  leadId: string
): Promise<SesInboundEmailDto> {
  const workspaceId = workspace(actor);
  const inbound = await prisma.inboundEmail.findFirst({ where: { id, workspaceId } });
  if (!inbound) throw new AppError(404, "NOT_FOUND", "Incoming email not found");
  if (inbound.status !== "PROCESSED" && !reviewCodes.includes(inbound.failureCode ?? ""))
    throw new AppError(409, "CONFLICT", "This email is not awaiting review.");
  const lead = await prisma.lead.findFirst({
    where: { id: leadId, workspaceId },
    include: { contact: true }
  });
  if (
    lead?.contact.normalizedEmail !== inbound.normalizedFromEmail ||
    lead.contact.doNotContact ||
    ["WON", "LOST", "DISQUALIFIED"].includes(lead.status)
  ) {
    throw new AppError(
      409,
      "CONFLICT",
      "Choose an active lead with this sender's email and permission to contact them."
    );
  }
  const result = await ingestSesInboundEmail(
    {
      body: {
        MessageId: inbound.providerEventId ?? undefined,
        Message: JSON.stringify(inbound.rawProviderPayload)
      },
      rawBody: "",
      headers: {}
    },
    { actor, inboundEmailId: id, leadId }
  );
  await publishRealtimeEvent({
    workspaceId,
    entityType: "operations",
    action: "incoming-email-linked"
  });
  return result;
}

export async function dismissInboundEmail(actor: AuthenticatedUser, id: string): Promise<void> {
  const workspaceId = workspace(actor);
  await prisma.$transaction(async (tx) => {
    const changed = await tx.inboundEmail.updateMany({
      where: { id, workspaceId, status: "FAILED", failureCode: { in: reviewCodes } },
      data: { failureCode: "DISMISSED_BY_USER", failureMessage: "Dismissed after review." }
    });
    if (!changed.count)
      throw new AppError(409, "CONFLICT", "This email is no longer awaiting review.");
    await tx.auditEvent.create({
      data: {
        workspaceId,
        actorType: "USER",
        actorId: actor.id,
        entityType: "InboundEmail",
        entityId: id,
        action: "INBOUND_EMAIL_DISMISSED"
      }
    });
  });
  await publishRealtimeEvent({
    workspaceId,
    entityType: "operations",
    action: "incoming-email-dismissed"
  });
}
