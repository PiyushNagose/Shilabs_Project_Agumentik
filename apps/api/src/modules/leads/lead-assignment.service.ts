import { Prisma } from "@prisma/client";
import { AppError } from "../../shared/errors.js";

export async function assertAssignableWorkspaceOwner(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  ownerId: string
): Promise<void> {
  const member = await tx.workspaceMember.findFirst({
    where: {
      workspaceId,
      userId: ownerId,
      status: "ACTIVE",
      role: { in: ["OWNER", "ADMIN", "SALES_MANAGER", "SALES_REP"] },
      user: { status: "ACTIVE" }
    },
    select: { userId: true }
  });
  if (!member)
    throw new AppError(422, "VALIDATION_ERROR", "Choose an active salesperson in this workspace.");
}

export async function recordLeadAssignmentAlert(
  tx: Prisma.TransactionClient,
  lead: {
    id: string;
    workspaceId: string | null;
    ownerId: string | null;
    source: string;
    status: string;
    company: { name: string };
    contact: { firstName: string; lastName: string; doNotContact: boolean };
  },
  actorId: string,
  isNew: boolean
): Promise<void> {
  if (!lead.workspaceId) throw new AppError(409, "CONFLICT", "Lead workspace is required.");
  if (["WON", "LOST", "DISQUALIFIED"].includes(lead.status) || lead.contact.doNotContact) {
    await resolveLeadAssignmentAlert(tx, lead.id, actorId);
    return;
  }
  const data = {
    workspaceId: lead.workspaceId,
    type: "LEAD_ASSIGNMENT" as const,
    status: lead.ownerId ? ("UNREAD" as const) : ("ATTENTION_REQUIRED" as const),
    severity: lead.ownerId ? ("INFO" as const) : ("WARNING" as const),
    title: lead.ownerId
      ? isNew
        ? "New lead needs your response"
        : "Lead assigned to you"
      : "Lead needs an owner",
    body: `${lead.contact.firstName} ${lead.contact.lastName} at ${lead.company.name}. Source: ${lead.source}. ${lead.ownerId ? "Review the lead and send your response." : "Assign a salesperson to handle the next action."}`,
    assignedToUserId: lead.ownerId,
    leadId: lead.id,
    sourceEntityType: "Lead",
    sourceEntityId: lead.id
  };
  const notification = await tx.internalNotification.upsert({
    where: { idempotencyKey: `notification:lead-assignment:${lead.id}` },
    create: { ...data, idempotencyKey: `notification:lead-assignment:${lead.id}` },
    update: {
      ...data,
      readAt: null,
      readByUserId: null,
      acknowledgedAt: null,
      acknowledgedByUserId: null,
      escalationStatus: "NONE",
      escalatedAt: null,
      escalatedByUserId: null,
      escalationDueAt: null,
      escalationReason: null,
      escalationEvidence: Prisma.DbNull
    }
  });
  await tx.auditEvent.create({
    data: {
      workspaceId: lead.workspaceId,
      actorType: "USER",
      actorId,
      entityType: "InternalNotification",
      entityId: notification.id,
      action: "LEAD_ASSIGNMENT_ALERTED",
      after: { leadId: lead.id, ownerId: lead.ownerId }
    }
  });
}

export async function resolveLeadAssignmentAlert(
  tx: Prisma.TransactionClient,
  leadId: string,
  actorId?: string | null
): Promise<void> {
  await tx.internalNotification.updateMany({
    where: { leadId, type: "LEAD_ASSIGNMENT", status: { not: "ACKNOWLEDGED" } },
    data: {
      status: "ACKNOWLEDGED",
      acknowledgedAt: new Date(),
      acknowledgedByUserId: actorId ?? null,
      readAt: new Date(),
      readByUserId: actorId ?? null
    }
  });
}
