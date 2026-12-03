import { Prisma } from "@prisma/client";
import { getMessagingConfig } from "@shilabs/shared-config";
import { prisma } from "../../shared/prisma.js";
import { AppError } from "../../shared/errors.js";
import {
  createMessagingProvider,
  type MessagingHealthDto,
  TwilioWhatsAppProvider,
  type MessagingProvider
} from "./messaging.provider.js";
import {
  processInboundMessageReply,
  type ProcessReplyOptions
} from "../reply-processing/reply-processing.service.js";
import { publishRealtimeEvent } from "../realtime/realtime.service.js";
import { requireHumanActionInTransaction } from "../leads/lead-automation-ownership.service.js";
import { normalizeWhatsAppPhone, routeWhatsAppInbound } from "./whatsapp-inbound-routing.js";
import type { AuthenticatedUser } from "../auth/auth.types.js";
import { isWorkspaceManager } from "../authorization/workspace-permissions.js";

type PersistedWhatsAppProvider = "META_WHATSAPP" | "TWILIO";
type PublicWhatsAppProvider = "META_WHATSAPP" | "TWILIO_WHATSAPP";

interface WebhookStatus {
  id: string;
  status: string;
  timestamp?: string;
  recipient_id?: string;
  errors?: { code?: number; title?: string; message?: string; error_data?: { details?: string } }[];
}

interface WebhookMessage {
  id: string;
  from: string;
  timestamp?: string;
  type?: string;
  text?: { body?: string };
  image?: { id?: string; mime_type?: string; caption?: string };
  audio?: { id?: string; mime_type?: string; voice?: boolean };
  video?: { id?: string; mime_type?: string; caption?: string };
  document?: { id?: string; mime_type?: string; filename?: string; caption?: string };
  sticker?: { id?: string; mime_type?: string };
  context?: { id?: string };
}

interface NormalizedInboundWhatsAppMessage {
  id: string;
  from: string;
  timestamp?: string;
  type?: string;
  body: string;
  replyToProviderMessageId?: string;
  media: Prisma.InputJsonArray;
}

interface WebhookValue {
  metadata?: { phone_number_id?: string };
  statuses?: WebhookStatus[];
  messages?: WebhookMessage[];
  contacts?: { wa_id?: string }[];
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asWebhookValues(body: unknown): WebhookValue[] {
  const root = asRecord(body);
  const entries = Array.isArray(root?.entry) ? root.entry : [];
  return entries.flatMap((entry) => {
    const entryRecord = asRecord(entry);
    const changes = Array.isArray(entryRecord?.changes) ? entryRecord.changes : [];
    return changes.flatMap((change) => {
      const changeRecord = asRecord(change);
      const value = asRecord(changeRecord?.value);
      return value ? [value] : [];
    });
  });
}

function whatsappTimestamp(timestamp: string | undefined): Date {
  if (!timestamp) return new Date();
  const numeric = Number(timestamp);
  if (Number.isFinite(numeric) && numeric > 0) return new Date(numeric * 1000);
  const parsed = new Date(timestamp);
  return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
}

function statusToOutboundStatus(status: string): {
  status: "SENT" | "DELIVERED" | "READ" | "FAILED";
  dateField: "sentAt" | "deliveredAt" | "readAt" | "failedAt";
} {
  const normalized = status.toLowerCase();
  if (normalized === "delivered") return { status: "DELIVERED", dateField: "deliveredAt" };
  if (normalized === "read") return { status: "READ", dateField: "readAt" };
  if (normalized === "failed") return { status: "FAILED", dateField: "failedAt" };
  return { status: "SENT", dateField: "sentAt" };
}

function statusFailure(status: WebhookStatus): { code: string | null; message: string | null } {
  const first = status.errors?.[0];
  if (!first) return { code: null, message: null };
  return {
    code: first.code ? `META_${String(first.code)}` : "META_WHATSAPP_STATUS_FAILED",
    message: first.error_data?.details ?? first.message ?? first.title ?? "WhatsApp delivery failed"
  };
}

function inboundBody(message: WebhookMessage): string {
  if (message.text?.body?.trim()) return message.text.body.trim();
  const caption = message.image?.caption ?? message.video?.caption ?? message.document?.caption;
  if (caption?.trim()) return caption.trim();
  return `[WhatsApp ${message.type ?? "message"} received]`;
}

function metaInboundMedia(message: WebhookMessage): Prisma.InputJsonArray {
  const type = message.type;
  if (!type || !["image", "audio", "video", "document", "sticker"].includes(type)) return [];
  const item = message[type as keyof WebhookMessage];
  if (!item || typeof item !== "object") return [];
  const media = item as Record<string, unknown>;
  return [
    {
      fileName: typeof media.filename === "string" ? media.filename : `${type}-${message.id}`,
      contentType:
        typeof media.mime_type === "string" ? media.mime_type : "application/octet-stream",
      sizeBytes: 0,
      contentId: null,
      disposition: "attachment",
      providerAttachmentId: typeof media.id === "string" ? media.id : null,
      mediaType: type === "document" ? "document" : type,
      voiceNote: type === "audio" && media.voice === true
    }
  ];
}

function publicProvider(provider: PersistedWhatsAppProvider): PublicWhatsAppProvider {
  return provider === "META_WHATSAPP" ? "META_WHATSAPP" : "TWILIO_WHATSAPP";
}

async function findLeadForInboundWhatsApp(
  waId: string,
  workspaceId?: string,
  selectedLeadId?: string
): Promise<
  | {
      ok: true;
      workspaceId: string;
      leadId: string;
      contactId: string;
      conversationId: string | null;
    }
  | { ok: false; code: string; message: string }
> {
  const normalized = normalizeWhatsAppPhone(waId);
  const leads = await prisma.lead.findMany({
    where: {
      workspaceId,
      id: selectedLeadId,
      contact: {
        doNotContact: false,
        OR: [
          { whatsappId: waId },
          ...(normalized
            ? [
                { normalizedPhone: normalized },
                { phone: normalized },
                { whatsappId: normalized },
                { whatsappId: normalized.slice(1) }
              ]
            : [])
        ]
      },
      status: { notIn: ["WON", "LOST", "DISQUALIFIED"] }
    },
    include: { conversations: { where: { channel: "WHATSAPP" }, take: 1 } },
    orderBy: { updatedAt: "desc" },
    take: 2
  });

  if (leads.length === 0) {
    return {
      ok: false,
      code: "LEAD_NOT_FOUND",
      message: "No eligible lead matched WhatsApp sender"
    };
  }
  if (leads.length > 1) {
    return {
      ok: false,
      code: "AMBIGUOUS_LEAD_MATCH",
      message: "Multiple eligible leads matched WhatsApp sender"
    };
  }
  const lead = leads[0];
  if (!lead) {
    return {
      ok: false,
      code: "LEAD_NOT_FOUND",
      message: "No eligible lead matched WhatsApp sender"
    };
  }
  if (!lead.workspaceId) {
    return {
      ok: false,
      code: "WORKSPACE_CONTEXT_MISSING",
      message: "Matched lead has no persisted workspace"
    };
  }
  return {
    ok: true,
    workspaceId: lead.workspaceId,
    leadId: lead.id,
    contactId: lead.contactId,
    conversationId: lead.conversations[0]?.id ?? null
  };
}

async function stopIncompatibleAutomation(
  tx: Prisma.TransactionClient,
  leadId: string,
  workspaceId: string
): Promise<void> {
  await requireHumanActionInTransaction({
    client: tx,
    leadId,
    reason: "MEANINGFUL_CLIENT_REPLY:WHATSAPP",
    actorType: "PROVIDER",
    sourceType: "WHATSAPP_WEBHOOK",
    sourceId: workspaceId
  });
}

export async function getMessagingHealth(input?: {
  env?: NodeJS.ProcessEnv;
  provider?: MessagingProvider;
}): Promise<MessagingHealthDto> {
  const config = getMessagingConfig(input?.env);
  const provider = input?.provider ?? createMessagingProvider(config);
  return provider.getHealth();
}

export function verifyMetaWebhookChallenge(input: {
  mode: string | undefined;
  token: string | undefined;
  challenge: string | undefined;
  env?: NodeJS.ProcessEnv;
}): string {
  const config = getMessagingConfig(input.env);
  if (
    input.mode === "subscribe" &&
    input.challenge &&
    input.token &&
    input.token === config.metaWhatsApp.webhookVerifyToken
  ) {
    return input.challenge;
  }

  throw new AppError(403, "AUTHORIZATION_ERROR", "Meta WhatsApp webhook verification failed");
}

async function processStatus(
  status: WebhookStatus,
  payload: Prisma.InputJsonObject
): Promise<void> {
  const providerEventId = `whatsapp-status:${status.id}:${status.status}:${status.timestamp ?? ""}`;
  const existingEvent = await prisma.whatsAppProviderEvent.findUnique({
    where: { provider_providerEventId: { provider: "META_WHATSAPP", providerEventId } }
  });
  if (existingEvent) return;

  const outbound = await prisma.outboundWhatsAppMessage.findUnique({
    where: { providerMessageId: status.id }
  });
  const mapped = statusToOutboundStatus(status.status);
  const failure =
    mapped.status === "FAILED" ? statusFailure(status) : { code: null, message: null };
  const happenedAt = whatsappTimestamp(status.timestamp);

  await prisma.$transaction(async (tx) => {
    await tx.whatsAppProviderEvent.create({
      data: {
        workspaceId: outbound?.workspaceId,
        provider: "META_WHATSAPP",
        providerEventId,
        providerMessageId: status.id,
        outboundMessageId: outbound?.id,
        type: "MESSAGE_STATUS",
        payload,
        failureCode: failure.code,
        failureMessage: failure.message,
        processedAt: new Date()
      }
    });
    if (!outbound) return;
    await tx.outboundWhatsAppMessage.update({
      where: { id: outbound.id },
      data: {
        status: mapped.status,
        deliveryStatus: mapped.status,
        providerStatus: status.status,
        [mapped.dateField]: happenedAt,
        failureCode: failure.code,
        failureMessage: failure.message
      }
    });
    await tx.message.updateMany({
      where: { providerMessageId: status.id },
      data: {
        deliveryStatus: mapped.status,
        [mapped.dateField]: happenedAt
      }
    });
    await tx.activity.create({
      data: {
        workspaceId: outbound.workspaceId,
        leadId: outbound.leadId,
        type: mapped.status === "FAILED" ? "WHATSAPP_FAILED" : "WHATSAPP_STATUS_UPDATED",
        description:
          mapped.status === "FAILED"
            ? `WhatsApp delivery failed: ${failure.message ?? "provider reported failure"}`
            : `WhatsApp message status updated to ${mapped.status}`
      }
    });
    await tx.auditEvent.create({
      data: {
        workspaceId: outbound.workspaceId,
        actorType: "SYSTEM",
        entityType: "OutboundWhatsAppMessage",
        entityId: outbound.id,
        action: "WHATSAPP_STATUS_UPDATED",
        after: { providerMessageId: status.id, status: mapped.status, failure }
      }
    });
    await tx.domainEventOutbox.upsert({
      where: { idempotencyKey: `domain-event:whatsapp-status:${providerEventId}` },
      create: {
        workspaceId: outbound.workspaceId,
        eventType:
          mapped.status === "FAILED" ? "WHATSAPP_DELIVERY_FAILED" : "WHATSAPP_STATUS_UPDATED",
        aggregateType: "OutboundWhatsAppMessage",
        aggregateId: outbound.id,
        payload: {
          leadId: outbound.leadId,
          outboundWhatsAppMessageId: outbound.id,
          status: mapped.status
        },
        correlationId: outbound.id,
        idempotencyKey: `domain-event:whatsapp-status:${providerEventId}`
      },
      update: {}
    });
  });
  if (outbound) {
    await publishRealtimeEvent({
      entityType: "lead",
      action: mapped.status === "FAILED" ? "whatsapp-delivery-failed" : "whatsapp-status-updated",
      leadId: outbound.leadId,
      domainEventId: null,
      sourceEventType:
        mapped.status === "FAILED" ? "WHATSAPP_DELIVERY_FAILED" : "WHATSAPP_STATUS_UPDATED"
    }).catch(() => undefined);
  }
}

export async function processInboundMessage(input: {
  provider: PersistedWhatsAppProvider;
  message: NormalizedInboundWhatsAppMessage;
  payload: Prisma.InputJsonObject;
  replyProcessingOptions?: ProcessReplyOptions;
  recipient?: string;
  env?: NodeJS.ProcessEnv;
  review?: { actor: AuthenticatedUser; eventId: string; leadId: string };
}): Promise<void> {
  const { provider, message, payload } = input;
  const providerEventId = `whatsapp-inbound:${provider}:${message.id}`;
  const existingEvent = await prisma.whatsAppProviderEvent.findUnique({
    where: { provider_providerEventId: { provider, providerEventId } }
  });
  if (existingEvent && !input.review) return;
  const review = input.review;
  if (
    review &&
    (!isWorkspaceManager(review.actor) ||
      !review.actor.activeWorkspaceId ||
      existingEvent?.id !== review.eventId ||
      existingEvent.workspaceId !== review.actor.activeWorkspaceId)
  )
    throw new AppError(403, "AUTHORIZATION_ERROR", "Incoming WhatsApp message cannot be reviewed.");

  const routing = review
    ? { workspaceId: review.actor.activeWorkspaceId, blocked: false }
    : routeWhatsAppInbound(provider, input.recipient, input.env);
  if (
    routing.workspaceId &&
    !(await prisma.workspace.findFirst({
      where: { id: routing.workspaceId, status: "ACTIVE" },
      select: { id: true }
    }))
  )
    routing.blocked = true;
  const match = routing.blocked
    ? {
        ok: false as const,
        code: "INBOUND_ROUTE_UNRESOLVED",
        message: "The receiving number does not have an active workspace route."
      }
    : await findLeadForInboundWhatsApp(message.from, routing.workspaceId, review?.leadId);
  const receivedAt = whatsappTimestamp(message.timestamp);
  const body = message.body;

  if (!match.ok) {
    if (review)
      throw new AppError(
        409,
        "CONFLICT",
        "Choose an active lead with this sender's WhatsApp number and permission to contact them."
      );
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${providerEventId}))`;
      if (
        await tx.whatsAppProviderEvent.findUnique({
          where: { provider_providerEventId: { provider, providerEventId } }
        })
      )
        return;
      await tx.whatsAppProviderEvent.create({
        data: {
          workspaceId: routing.blocked ? undefined : routing.workspaceId,
          provider,
          providerEventId,
          providerMessageId: message.id,
          type: "INBOUND_MESSAGE",
          payload: { ...payload, _inboundReview: message as unknown as Prisma.InputJsonObject },
          receivedAt,
          failureCode:
            routing.workspaceId && !routing.blocked ? `REVIEW_${match.code}` : match.code,
          failureMessage: match.message,
          processedAt: new Date()
        }
      });
      if (routing.workspaceId && !routing.blocked) {
        const candidates = await tx.lead.findMany({
          where: {
            workspaceId: routing.workspaceId,
            contact: {
              OR: [
                { whatsappId: message.from },
                { whatsappId: normalizeWhatsAppPhone(message.from) ?? "" },
                { whatsappId: normalizeWhatsAppPhone(message.from)?.slice(1) ?? "" },
                { phone: normalizeWhatsAppPhone(message.from) ?? "" },
                { normalizedPhone: normalizeWhatsAppPhone(message.from) ?? "" }
              ]
            },
            status: { notIn: ["WON", "LOST", "DISQUALIFIED"] }
          },
          select: { id: true }
        });
        for (const candidate of candidates)
          await stopIncompatibleAutomation(tx, candidate.id, routing.workspaceId);
      }
    });
    if (routing.workspaceId && !routing.blocked)
      await Promise.all(
        (["operations", "lead"] as const).map((entityType) =>
          publishRealtimeEvent({
            workspaceId: routing.workspaceId,
            entityType,
            action: "incoming-whatsapp-needs-review"
          })
        )
      ).catch(() => undefined);
    return;
  }

  const persisted = await prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${providerEventId}))`;
      if (review)
        await tx.$executeRaw`SELECT "id" FROM "WhatsAppProviderEvent" WHERE "id" = ${review.eventId} FOR UPDATE`;
      const current = await tx.whatsAppProviderEvent.findUnique({
        where: { provider_providerEventId: { provider, providerEventId } }
      });
      if (current) {
        if (!review) return null;
        if (current.workspaceId !== review.actor.activeWorkspaceId)
          throw new AppError(404, "NOT_FOUND", "Incoming WhatsApp message not found.");
        if (current.failureCode === null) {
          const linked = await tx.message.findFirst({
            where: {
              providerMessageId: message.id,
              workspaceId: current.workspaceId,
              conversation: { leadId: review.leadId }
            }
          });
          if (!linked)
            throw new AppError(409, "CONFLICT", "This message is already linked to another lead.");
          return null;
        }
        if (!["REVIEW_LEAD_NOT_FOUND", "REVIEW_AMBIGUOUS_LEAD_MATCH"].includes(current.failureCode))
          throw new AppError(409, "CONFLICT", "This message is no longer awaiting review.");
      }
      const eligible = await tx.lead.findFirst({
        where: {
          id: match.leadId,
          workspaceId: match.workspaceId,
          status: { notIn: ["WON", "LOST", "DISQUALIFIED"] },
          contact: { doNotContact: false }
        },
        include: { contact: true }
      });
      if (
        !eligible ||
        (normalizeWhatsAppPhone(eligible.contact.normalizedPhone ?? eligible.contact.phone) !==
          normalizeWhatsAppPhone(message.from) &&
          normalizeWhatsAppPhone(eligible.contact.whatsappId) !==
            normalizeWhatsAppPhone(message.from))
      )
        throw new AppError(409, "CONFLICT", "This lead can no longer receive this message.");
      const conversationId =
        match.conversationId ??
        (
          await tx.conversation.create({
            data: {
              workspaceId: match.workspaceId,
              leadId: match.leadId,
              channel: "WHATSAPP",
              mode: "AUTO",
              status: "OPEN"
            }
          })
        ).id;
      const persistedMessage = await tx.message.create({
        data: {
          workspaceId: match.workspaceId,
          conversationId,
          providerMessageId: message.id,
          direction: "INBOUND",
          senderType: "PROSPECT",
          body,
          deliveryStatus: "DELIVERED",
          deliveredAt: receivedAt,
          sentAt: receivedAt,
          attachmentMetadata: message.media,
          providerReferences: message.replyToProviderMessageId
            ? [message.replyToProviderMessageId]
            : [],
          metadata: {
            provider: publicProvider(provider),
            type: message.type ?? "text",
            replyToProviderMessageId: message.replyToProviderMessageId ?? null
          }
        }
      });
      const eventData = {
        workspaceId: match.workspaceId,
        provider,
        providerEventId,
        providerMessageId: message.id,
        type: "INBOUND_MESSAGE" as const,
        payload,
        receivedAt,
        processedAt: new Date(),
        failureCode: null,
        failureMessage: null
      };
      if (review) {
        await tx.whatsAppProviderEvent.update({ where: { id: review.eventId }, data: eventData });
        await tx.auditEvent.create({
          data: {
            workspaceId: match.workspaceId,
            actorType: "USER",
            actorId: review.actor.id,
            entityType: "WhatsAppProviderEvent",
            entityId: review.eventId,
            action: "INBOUND_WHATSAPP_REVIEWED",
            after: { leadId: match.leadId }
          }
        });
      } else
        await tx.whatsAppProviderEvent.create({
          data: {
            workspaceId: match.workspaceId,
            provider,
            providerEventId,
            providerMessageId: message.id,
            type: "INBOUND_MESSAGE",
            payload,
            processedAt: new Date()
          }
        });
      await tx.conversation.updateMany({
        where: {
          id: conversationId,
          OR: [{ lastMessageAt: null }, { lastMessageAt: { lt: receivedAt } }]
        },
        data: { lastMessageAt: receivedAt }
      });
      await tx.lead.updateMany({
        where: {
          id: match.leadId,
          OR: [{ lastActivityAt: null }, { lastActivityAt: { lt: receivedAt } }]
        },
        data: { lastActivityAt: receivedAt }
      });
      await tx.activity.create({
        data: {
          workspaceId: match.workspaceId,
          leadId: match.leadId,
          type: "WHATSAPP_RECEIVED",
          description: "Inbound WhatsApp reply received"
        }
      });
      await tx.auditEvent.createMany({
        data: [
          {
            workspaceId: match.workspaceId,
            actorType: "SYSTEM",
            entityType: "Message",
            entityId: persistedMessage.id,
            action: "WHATSAPP_REPLY_RECEIVED",
            after: { provider: publicProvider(provider), conversationId }
          },
          {
            workspaceId: match.workspaceId,
            actorType: "SYSTEM",
            entityType: "Conversation",
            entityId: conversationId,
            action: "REPLY_PROCESSING_TRIGGERED",
            after: { messageId: persistedMessage.id, status: "PENDING" }
          }
        ]
      });
      await tx.domainEventOutbox.upsert({
        where: { idempotencyKey: `domain-event:whatsapp-reply:${persistedMessage.id}` },
        create: {
          workspaceId: match.workspaceId,
          eventType: "MESSAGE_RECEIVED",
          aggregateType: "Message",
          aggregateId: persistedMessage.id,
          payload: {
            leadId: match.leadId,
            conversationId,
            messageId: persistedMessage.id,
            channel: "WHATSAPP"
          },
          correlationId: conversationId,
          idempotencyKey: `domain-event:whatsapp-reply:${persistedMessage.id}`
        },
        update: {}
      });
      await stopIncompatibleAutomation(tx, match.leadId, match.workspaceId);
      return { conversationId, messageId: persistedMessage.id };
    },
    { maxWait: 10000, timeout: 30000 }
  );
  if (!persisted) return;
  await publishRealtimeEvent({
    entityType: "lead",
    action: "whatsapp-reply-received",
    leadId: match.leadId,
    conversationId: persisted.conversationId,
    sourceEventType: "MESSAGE_RECEIVED"
  }).catch(() => undefined);
  try {
    await processInboundMessageReply(persisted.messageId, input.replyProcessingOptions);
  } catch (error) {
    if (!review) throw error;
    await prisma.auditEvent.create({
      data: {
        workspaceId: match.workspaceId,
        actorType: "SYSTEM",
        entityType: "Message",
        entityId: persisted.messageId,
        action: "WHATSAPP_REPLY_ANALYSIS_UNAVAILABLE",
        after: { reason: "Reply saved; human review remains required." }
      }
    });
  }
}

export async function ingestMetaWhatsAppWebhook(input: {
  body: unknown;
  rawBody: string;
  signature: string | undefined;
  env?: NodeJS.ProcessEnv;
  provider?: MessagingProvider;
  replyProcessingOptions?: ProcessReplyOptions;
}): Promise<{ provider: "META_WHATSAPP"; processed: number }> {
  const config = getMessagingConfig(input.env);
  const provider = input.provider ?? createMessagingProvider(config);
  if (!provider.verifyWebhookSignature({ rawBody: input.rawBody, signature: input.signature })) {
    throw new AppError(
      403,
      "AUTHORIZATION_ERROR",
      "Meta WhatsApp webhook signature verification failed"
    );
  }

  const values = asWebhookValues(input.body);
  let processed = 0;
  for (const value of values) {
    const payload = value as unknown as Prisma.InputJsonObject;
    for (const status of value.statuses ?? []) {
      if (!status.id || !status.status) continue;
      await processStatus(status, payload);
      processed += 1;
    }
    for (const message of value.messages ?? []) {
      if (!message.id || !message.from) continue;
      await processInboundMessage({
        provider: "META_WHATSAPP",
        recipient: value.metadata?.phone_number_id,
        env: input.env,
        message: {
          id: message.id,
          from: message.from,
          timestamp: message.timestamp,
          type: message.type,
          body: inboundBody(message),
          replyToProviderMessageId: message.context?.id,
          media: metaInboundMedia(message)
        },
        payload,
        replyProcessingOptions: input.replyProcessingOptions
      });
      processed += 1;
    }
  }

  return { provider: "META_WHATSAPP", processed };
}

function twilioParam(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function normalizeTwilioWhatsAppIdentity(value: string | undefined): string | undefined {
  return value?.replace(/^whatsapp:/iu, "").trim();
}

function twilioSignatureUrl(env: NodeJS.ProcessEnv | undefined, path: string): string {
  const config = getMessagingConfig(env);
  return `${config.webhookBaseUrl.replace(/\/$/u, "")}${path}`;
}

export async function ingestTwilioWhatsAppWebhook(input: {
  body: Record<string, unknown>;
  signature: string | undefined;
  url?: string;
  env?: NodeJS.ProcessEnv;
  provider?: TwilioWhatsAppProvider;
  replyProcessingOptions?: ProcessReplyOptions;
}): Promise<{ provider: "TWILIO_WHATSAPP"; processed: number }> {
  const config = getMessagingConfig(input.env);
  const provider = input.provider ?? new TwilioWhatsAppProvider(config);
  const params = Object.fromEntries(
    Object.entries(input.body).flatMap(([key, value]) =>
      typeof value === "string" ? [[key, value]] : []
    )
  );
  const url = input.url ?? twilioSignatureUrl(input.env, "/api/messaging/twilio/webhook");
  if (!provider.verifyTwilioWebhookSignature({ url, params, signature: input.signature })) {
    throw new AppError(403, "AUTHORIZATION_ERROR", "Twilio WhatsApp webhook signature is invalid");
  }

  const messageSid =
    twilioParam(input.body, "MessageSid") ?? twilioParam(input.body, "SmsMessageSid");
  const from = normalizeTwilioWhatsAppIdentity(twilioParam(input.body, "From"));
  if (!messageSid || !from) {
    return { provider: "TWILIO_WHATSAPP", processed: 0 };
  }
  const body = twilioParam(input.body, "Body") ?? "";
  const timestamp = twilioParam(input.body, "Timestamp");
  const mediaCount = Math.max(0, Number(twilioParam(input.body, "NumMedia") ?? "0") || 0);
  const media: Prisma.InputJsonArray = Array.from({ length: mediaCount }, (_, index) => {
    const contentType =
      twilioParam(input.body, `MediaContentType${String(index)}`) ?? "application/octet-stream";
    const mediaUrl = twilioParam(input.body, `MediaUrl${String(index)}`);
    const mediaType = contentType.startsWith("image/")
      ? "image"
      : contentType.startsWith("audio/")
        ? "audio"
        : contentType.startsWith("video/")
          ? "video"
          : "document";
    return {
      fileName: `${mediaType}-${messageSid}-${String(index + 1)}`,
      contentType,
      sizeBytes: 0,
      contentId: null,
      disposition: "attachment",
      providerAttachmentId: mediaUrl ?? null,
      mediaType,
      voiceNote: mediaType === "audio" && /ogg|opus/iu.test(contentType)
    };
  });
  await processInboundMessage({
    provider: "TWILIO",
    recipient: twilioParam(input.body, "To"),
    env: input.env,
    message: {
      id: messageSid,
      from,
      timestamp,
      type: mediaCount > 0 ? "media" : "text",
      body:
        body.trim() ||
        (mediaCount > 0 ? "[WhatsApp media received]" : "[WhatsApp message received]"),
      replyToProviderMessageId: twilioParam(input.body, "OriginalRepliedMessageSid"),
      media
    },
    payload: input.body as Prisma.InputJsonObject,
    replyProcessingOptions: input.replyProcessingOptions
  });
  return { provider: "TWILIO_WHATSAPP", processed: 1 };
}
