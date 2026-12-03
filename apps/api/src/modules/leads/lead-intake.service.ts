import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import type { LeadIntakeResultDto } from "@shilabs/shared-types";
import { normalizeEmail, normalizePhone, normalizeWebsite } from "@shilabs/validation";
import { AppError } from "../../shared/errors.js";
import { prisma } from "../../shared/prisma.js";
import type { AuthenticatedUser } from "../auth/auth.types.js";
import {
  isWorkspaceManager,
  workspaceRoleMatchesLegacyRoles
} from "../authorization/workspace-permissions.js";
import { ensureWorkspacePipeline } from "../pipeline/pipeline.service.js";
import { publishRealtimeEvent } from "../realtime/realtime.service.js";
import {
  assertCanAccessLead,
  canCreateLeadWithOwner,
  leadVisibilityWhere
} from "./lead.permissions.js";
import { finishLeadCreation, getLead } from "./lead.service.js";
import type { LeadIntakeInput } from "./lead-intake.schemas.js";
import {
  assertAssignableWorkspaceOwner,
  recordLeadAssignmentAlert
} from "./lead-assignment.service.js";

function conflict(message: string): never {
  throw new AppError(409, "CONFLICT", message);
}

export async function intakeLead(
  actor: AuthenticatedUser,
  input: LeadIntakeInput
): Promise<LeadIntakeResultDto> {
  const workspaceId = actor.activeWorkspaceId;
  if (!workspaceId) throw new AppError(403, "AUTHORIZATION_ERROR", "Active workspace required");
  if (!workspaceRoleMatchesLegacyRoles(actor, ["ADMIN", "SALES_MANAGER", "SALES_REP"])) {
    throw new AppError(403, "AUTHORIZATION_ERROR", "Sales access is required to create a lead.");
  }
  if (!canCreateLeadWithOwner(actor, input.ownerId)) {
    throw new AppError(403, "AUTHORIZATION_ERROR", "Insufficient lead assignment permissions");
  }
  const { idempotencyKey, ...payload } = input;
  const payloadHash = createHash("sha256").update(JSON.stringify(payload)).digest("hex");
  const ownerId = input.ownerId ?? actor.id;
  await ensureWorkspacePipeline(workspaceId);

  const receipt = await prisma
    .$transaction(
      async (tx) => {
        // Serialize intake matching within this workspace, including first-ever companies.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`lead-intake:${workspaceId}`}))`;
        const previous = await tx.leadIntakeReceipt.findUnique({
          where: { workspaceId_key: { workspaceId, key: idempotencyKey } },
          include: { lead: true }
        });
        if (previous) {
          if (previous.payloadHash !== payloadHash)
            conflict(
              "This submission was already used with different details. Reopen the form to start a new submission."
            );
          assertCanAccessLead(actor, previous.lead);
          return previous;
        }
        await assertAssignableWorkspaceOwner(tx, workspaceId, ownerId);
        const stage = await tx.pipelineStage.findFirst({
          where: {
            workspaceId,
            status: "ACTIVE",
            pipeline: { status: "ACTIVE" },
            OR: [{ key: "NEW" }, { semanticKey: "NEW" }]
          }
        });
        if (!stage)
          throw new AppError(409, "CONFLICT", "An active New pipeline stage is required.");

        const access = isWorkspaceManager(actor)
          ? {}
          : {
              OR: [{ leads: { some: leadVisibilityWhere(actor) } }, { leads: { none: {} } }]
            };
        let company;
        if ("id" in input.company) {
          company = await tx.company.findFirst({
            where: { id: input.company.id, workspaceId, ...access }
          });
          if (!company)
            throw new AppError(403, "AUTHORIZATION_ERROR", "Cannot access this company");
        } else {
          const normalizedWebsite = normalizeWebsite(input.company.website);
          const matches = await tx.company.findMany({
            where: {
              workspaceId,
              ...(normalizedWebsite
                ? { normalizedWebsite }
                : { name: { equals: input.company.name, mode: "insensitive" } })
            },
            take: 2
          });
          if (matches.length > 1)
            conflict("More than one company matches. Select the correct existing company.");
          company = matches[0];
          if (company) {
            const allowed = await tx.company.findFirst({
              where: { id: company.id, workspaceId, ...access }
            });
            if (!allowed)
              throw new AppError(403, "AUTHORIZATION_ERROR", "Cannot access this company");
          } else {
            company = await tx.company.create({
              data: { ...input.company, workspaceId, normalizedWebsite }
            });
          }
        }

        let contact;
        if ("id" in input.contact) {
          contact = await tx.contact.findFirst({
            where: { id: input.contact.id, companyId: company.id, workspaceId, ...access }
          });
          if (!contact)
            throw new AppError(
              403,
              "AUTHORIZATION_ERROR",
              "Cannot access this contact for the selected company"
            );
        } else {
          const normalizedEmail = normalizeEmail(input.contact.email);
          const normalizedPhone = normalizePhone(input.contact.phone);
          const whatsappId = input.contact.whatsappId ?? null;
          const identities: Prisma.ContactWhereInput[] = [
            ...(normalizedEmail ? [{ normalizedEmail }] : []),
            ...(normalizedPhone ? [{ normalizedPhone }] : []),
            ...(whatsappId ? [{ whatsappId }] : [])
          ];
          const matches = await tx.contact.findMany({
            where: { companyId: company.id, workspaceId, OR: identities },
            take: 2
          });
          if (matches.length > 1)
            conflict(
              "These contact details match different people. Select the correct existing contact."
            );
          contact = matches[0];
          if (contact) {
            const allowed = await tx.contact.findFirst({
              where: { id: contact.id, workspaceId, ...access }
            });
            if (!allowed)
              throw new AppError(403, "AUTHORIZATION_ERROR", "Cannot access this contact");
            if (
              (normalizedEmail &&
                contact.normalizedEmail &&
                normalizedEmail !== contact.normalizedEmail) ||
              (normalizedPhone &&
                contact.normalizedPhone &&
                normalizedPhone !== contact.normalizedPhone) ||
              (whatsappId && contact.whatsappId && whatsappId !== contact.whatsappId)
            ) {
              conflict(
                "A matching contact has different contact details. Review the existing contact first."
              );
            }
          } else {
            contact = await tx.contact.create({
              data: {
                ...input.contact,
                workspaceId,
                companyId: company.id,
                normalizedEmail,
                normalizedPhone
              }
            });
          }
        }
        if (contact.doNotContact || contact.erasedAt)
          conflict("This contact is marked do not contact. A new sales lead cannot be created.");
        const matches = await tx.lead.findMany({
          where: {
            workspaceId,
            companyId: company.id,
            contactId: contact.id,
            source: { equals: input.source, mode: "insensitive" },
            campaign: input.campaign ?? null,
            serviceInterest: input.serviceInterest ?? null,
            status: { notIn: ["WON", "LOST", "DISQUALIFIED"] }
          },
          take: 2
        });
        if (matches.length > 1)
          conflict("More than one open lead matches. Review the existing leads first.");
        let lead = matches[0];
        const createdLead = !lead;
        if (lead) {
          assertCanAccessLead(actor, lead);
          if (
            (input.requirement && input.requirement !== lead.requirement) ||
            (input.ownerId && input.ownerId !== lead.ownerId) ||
            (input.estimatedValue &&
              !new Prisma.Decimal(input.estimatedValue).equals(lead.estimatedValue ?? -1)) ||
            input.currency !== lead.currency
          ) {
            conflict(
              "An open lead already exists with different details. Review that lead before creating another opportunity."
            );
          }
        } else {
          const nextAction = input.nextAction ?? "Review inquiry and send discovery response";
          const nextActionAt = input.nextActionAt ? new Date(input.nextActionAt) : null;
          lead = await tx.lead.create({
            data: {
              workspaceId,
              companyId: company.id,
              contactId: contact.id,
              ownerId,
              stageId: stage.id,
              source: input.source,
              leadType:
                input.leadType ??
                (/^(?:outbound|cold[ _-]outreach)$/i.test(input.source) ? "Outbound" : "Inbound"),
              country: input.country,
              priority: input.priority ?? "NORMAL",
              campaign: input.campaign,
              requirement: input.requirement,
              serviceInterest: input.serviceInterest,
              estimatedValue: input.estimatedValue
                ? new Prisma.Decimal(input.estimatedValue)
                : null,
              currency: input.currency,
              nextAction,
              nextActionAt,
              lastActivityAt: new Date()
            }
          });
          // The existing lead trigger persists the assigned next-action task.
          await recordLeadAssignmentAlert(tx, { ...lead, company, contact }, actor.id, true);
          await tx.activity.create({
            data: {
              workspaceId,
              leadId: lead.id,
              actorType: "USER",
              actorUserId: actor.id,
              type: "LEAD_CREATED",
              title: "Lead created",
              description: `Lead received from ${input.source} and assigned for review.`,
              visibility: "BUSINESS"
            }
          });
          await tx.auditEvent.create({
            data: {
              workspaceId,
              actorType: "USER",
              actorId: actor.id,
              entityType: "Lead",
              entityId: lead.id,
              action: "LEAD_CREATED",
              after: { companyId: company.id, contactId: contact.id, ownerId, source: input.source }
            }
          });
        }
        return tx.leadIntakeReceipt.create({
          data: { workspaceId, key: idempotencyKey, payloadHash, leadId: lead.id, createdLead }
        });
      },
      { maxWait: 10000, timeout: 30000 }
    )
    .catch((error: unknown) => {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        conflict(
          "A matching record already exists. Select the existing company or contact and retry."
        );
      }
      throw error;
    });

  if (receipt.createdLead) await finishLeadCreation(actor, receipt.leadId);
  for (const entityType of ["company", "contact", "lead", "task", "notifications"] as const) {
    await publishRealtimeEvent({
      workspaceId,
      entityType,
      action: "lead-intake-completed",
      leadId: receipt.leadId
    });
  }
  return {
    ...(await getLead(actor, receipt.leadId)),
    intakeStatus: receipt.createdLead ? "CREATED" : "EXISTING"
  };
}
