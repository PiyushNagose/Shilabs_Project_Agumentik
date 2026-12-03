import { IntegrationAccountStatus } from "@prisma/client";
import { getAIConfig } from "../../config/ai.js";
import { getSemrushConfig } from "../../config/semrush.js";
import { prisma } from "../../shared/prisma.js";
import { AppError } from "../../shared/errors.js";
import type { AuthenticatedUser } from "../auth/auth.types.js";
import { getCalendarHealth } from "../calendar/calendar.service.js";
import { getAwsSesHealth } from "../email/email.service.js";
import { inboundReviewWhere } from "../email/email-inbound-review.service.js";
import { whatsappReviewWhere } from "../messaging/whatsapp-inbound-routing.js";
import { isWorkspaceManager } from "../authorization/workspace-permissions.js";
import { getZohoBiginHealth } from "../integrations/zoho-bigin/zoho-bigin.service.js";
import { getMessagingHealth } from "../messaging/messaging.service.js";
import { getVoiceHealth } from "../voice/voice.service.js";
import { getMessagingConfig, getVoiceConfig } from "@shilabs/shared-config";
import type {
  CalendarHealthDto,
  IntegrationHealthDto,
  OperationsDashboardDto,
  OperationsProviderErrorDto,
  OperationsProviderHealthDto,
  OperationsUsageIndicatorDto,
  OperationsWorkItemDto
} from "@shilabs/shared-types";

type HealthStatus = OperationsProviderHealthDto["status"];

const NON_ACTIONABLE_DOMAIN_EVENT_TYPES = [
  "REPLY_UNDERSTOOD",
  "NEGOTIATION_DETECTED",
  "NEGOTIATION_HANDOFF_CREATED",
  "REPLY_PROCESSING_FAILED",
  "MESSAGE_RECEIVED",
  "WHATSAPP_SENT",
  "WHATSAPP_STATUS_UPDATED",
  "WHATSAPP_DELIVERY_FAILED",
  "AGENT_CORRECTION_RECORDED",
  "CALL_REQUESTED",
  "CALL_STATUS_UPDATED",
  "CALL_FAILED",
  "VOICE_CONVERSATION_COMPLETED",
  "MEETING_REQUESTED",
  "NOTIFICATION_ACKNOWLEDGED",
  "PROPOSAL_GENERATED",
  "PROPOSAL_APPROVED",
  "PROPOSAL_SENT"
] as const;

function isDuplicateWhatsAppJob(
  event: { eventType: string; payload: unknown },
  attemptIds: Set<string>
): boolean {
  if (
    event.eventType !== "WHATSAPP_SEND_REQUESTED" ||
    !event.payload ||
    typeof event.payload !== "object"
  ) {
    return false;
  }
  const attemptId = (event.payload as Record<string, unknown>).callingAttemptId;
  return typeof attemptId === "string" && attemptIds.has(attemptId);
}

function providerStatus(status: string): HealthStatus {
  if (
    status === IntegrationAccountStatus.CONFIGURED ||
    status === IntegrationAccountStatus.NOT_CONFIGURED ||
    status === IntegrationAccountStatus.ERROR ||
    status === IntegrationAccountStatus.DISABLED
  ) {
    return status;
  }
  return "ERROR";
}

function liveHealth(input: {
  key: string;
  label: string;
  provider: string;
  status: string;
  configured: boolean;
  checkedAt?: string;
  missingConfig?: string[];
  lastError?: string | null;
}): OperationsProviderHealthDto {
  return {
    key: input.key,
    label: input.label,
    provider: input.provider,
    status: providerStatus(input.status),
    configured: input.configured,
    checkedAt: input.checkedAt ?? new Date().toISOString(),
    missingConfig: input.missingConfig ?? [],
    lastError: input.lastError ?? null,
    evidence: "LIVE_HEALTH_CHECK"
  };
}

function failedHealth(input: {
  key: string;
  label: string;
  provider: string;
  error: unknown;
}): OperationsProviderHealthDto {
  return {
    key: input.key,
    label: input.label,
    provider: input.provider,
    status: "ERROR",
    configured: false,
    checkedAt: new Date().toISOString(),
    missingConfig: [],
    lastError:
      input.error instanceof Error && input.error.message.trim()
        ? input.error.message.slice(0, 500)
        : "Health check failed",
    evidence: "LIVE_HEALTH_CHECK"
  };
}

async function safely<T>(
  fallback: (error: unknown) => OperationsProviderHealthDto,
  fn: () => Promise<T>,
  map: (value: T) => OperationsProviderHealthDto
): Promise<OperationsProviderHealthDto> {
  try {
    return map(await fn());
  } catch (error) {
    return fallback(error);
  }
}

function aiHealth(): OperationsProviderHealthDto {
  try {
    const config = getAIConfig();
    const provider = config.AI_PROVIDER === "gemini" ? "GEMINI" : "OPENAI";
    return {
      key: "ai",
      label: "AI Provider",
      provider,
      status: "CONFIGURED",
      configured: true,
      checkedAt: new Date().toISOString(),
      missingConfig: [],
      lastError: null,
      evidence: "CONFIG_ONLY"
    };
  } catch (error) {
    return {
      key: "ai",
      label: "AI Provider",
      provider: "AI",
      status: "NOT_CONFIGURED",
      configured: false,
      checkedAt: new Date().toISOString(),
      missingConfig: ["AI_PROVIDER"],
      lastError: error instanceof Error ? error.message.slice(0, 500) : "AI is not configured",
      evidence: "CONFIG_ONLY"
    };
  }
}

function semrushHealth(): OperationsProviderHealthDto {
  const config = getSemrushConfig();
  return {
    key: "semrush",
    label: "SEMrush",
    provider: "SEMRUSH",
    status: config.status,
    configured: config.status === "CONFIGURED",
    checkedAt: new Date().toISOString(),
    missingConfig: config.missing,
    lastError:
      config.status === "CONFIGURED" ? null : `Missing configuration: ${config.missing.join(", ")}`,
    evidence: "CONFIG_ONLY"
  };
}

function mapIntegrationHealth(
  key: string,
  label: string,
  health: IntegrationHealthDto
): OperationsProviderHealthDto {
  return liveHealth({
    key,
    label,
    provider: health.provider,
    status: health.status,
    configured: health.configured,
    checkedAt: health.checkedAt,
    missingConfig: health.missingConfig,
    lastError: health.lastError
  });
}

function mapCalendarHealth(health: CalendarHealthDto): OperationsProviderHealthDto {
  return liveHealth({
    key: "calendar",
    label: "Calendar",
    provider: health.provider,
    status: health.status,
    configured: health.configured,
    checkedAt: health.checkedAt,
    missingConfig: health.missingConfig,
    lastError: health.lastError
  });
}

async function getProviderHealth(workspaceId: string): Promise<OperationsProviderHealthDto[]> {
  const [zoho, email, calendar, voice, messaging] = await Promise.all([
    safely(
      (error) => failedHealth({ key: "zoho", label: "Zoho Bigin", provider: "ZOHO_BIGIN", error }),
      () => getZohoBiginHealth({ workspaceId }),
      (health) => mapIntegrationHealth("zoho", "Zoho Bigin", health)
    ),
    safely(
      (error) => failedHealth({ key: "email", label: "Email Provider", provider: "EMAIL", error }),
      () => getAwsSesHealth({ workspaceId }),
      (health) => mapIntegrationHealth("email", "Email Provider", health)
    ),
    safely(
      (error) => failedHealth({ key: "calendar", label: "Calendar", provider: "CALENDAR", error }),
      () => getCalendarHealth(),
      mapCalendarHealth
    ),
    safely(
      (error) => failedHealth({ key: "voice", label: "Voice Provider", provider: "TWILIO", error }),
      () => getVoiceHealth({ workspaceId }),
      (health) => mapIntegrationHealth("voice", "Voice Provider", health)
    ),
    safely(
      (error) =>
        failedHealth({
          key: "whatsapp",
          label: "WhatsApp Messaging",
          provider: "META_WHATSAPP",
          error
        }),
      () => getMessagingHealth(),
      (health) =>
        liveHealth({
          key: "whatsapp",
          label: "WhatsApp Messaging",
          provider: health.provider,
          status: health.status,
          configured: health.configured,
          checkedAt: health.checkedAt,
          missingConfig: health.missingConfig,
          lastError: health.lastError
        })
    )
  ]);

  return [zoho, email, aiHealth(), semrushHealth(), messaging, voice, calendar];
}

function workDetail(event: {
  eventType: string;
  aggregateType: string;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
}): string {
  if (event.lastErrorMessage) return event.lastErrorMessage;
  if (event.lastErrorCode) return event.lastErrorCode;
  return `${event.eventType} for ${event.aggregateType}`;
}

async function getWorkSummary(workspaceId: string): Promise<OperationsDashboardDto["work"]> {
  const [groups, recent] = await Promise.all([
    prisma.domainEventOutbox.groupBy({
      by: ["status"],
      where: { workspaceId, eventType: { notIn: [...NON_ACTIONABLE_DOMAIN_EVENT_TYPES] } },
      _count: { _all: true }
    }),
    prisma.domainEventOutbox.findMany({
      where: {
        workspaceId,
        status: { in: ["PENDING", "FAILED", "ATTENTION_REQUIRED", "QUEUED", "PROCESSING"] },
        eventType: { notIn: [...NON_ACTIONABLE_DOMAIN_EVENT_TYPES] }
      },
      orderBy: [{ updatedAt: "desc" }, { createdAt: "desc" }],
      take: 12
    })
  ]);

  const statusCounts = groups.map((group) => ({
    status: group.status,
    count: group._count._all
  }));
  const countFor = (status: string): number =>
    statusCounts.find((item) => item.status === status)?.count ?? 0;

  return {
    statusCounts,
    queuedCount: countFor("QUEUED"),
    failedCount: countFor("FAILED"),
    attentionRequiredCount: countFor("ATTENTION_REQUIRED"),
    recentProblemItems: recent.map((event): OperationsWorkItemDto => ({
      id: event.id,
      type: event.eventType,
      status: event.status,
      detail: workDetail(event),
      occurredAt: event.updatedAt.toISOString(),
      nextRunAt:
        ["PENDING", "QUEUED"].includes(event.status) ||
        (event.status === "FAILED" && event.attempts < event.maxAttempts && !event.deadLetteredAt)
          ? event.nextAttemptAt.toISOString()
          : null
    }))
  };
}

async function getUnsyncedRecords(
  workspaceId: string
): Promise<OperationsDashboardDto["unsyncedRecords"]> {
  const groups = await prisma.externalRecordMapping.groupBy({
    by: ["provider", "syncStatus"],
    where: { workspaceId, syncStatus: { not: "SYNCED" } },
    _count: { _all: true }
  });

  return {
    total: groups.reduce((sum, group) => sum + group._count._all, 0),
    byStatus: groups.map((group) => ({
      provider: group.provider,
      status: group.syncStatus,
      count: group._count._all
    }))
  };
}

function providerError(input: {
  id: string;
  provider: string;
  source: string;
  status: string;
  message: string | null;
  occurredAt: Date;
}): OperationsProviderErrorDto {
  return {
    id: input.id,
    provider: input.provider,
    source: input.source,
    status: input.status,
    message: input.message ?? "Provider operation requires attention",
    occurredAt: input.occurredAt.toISOString()
  };
}

async function getProviderErrors(workspaceId: string): Promise<OperationsProviderErrorDto[]> {
  const [
    syncRuns,
    mappings,
    events,
    outboundEmails,
    voiceCalls,
    whatsappMessages,
    meetingRequests,
    proposals
  ] = await Promise.all([
    prisma.integrationSyncRun.findMany({
      where: {
        workspaceId,
        OR: [{ status: { in: ["FAILED", "PARTIAL"] } }, { lastError: { not: null } }]
      },
      orderBy: { updatedAt: "desc" },
      take: 10
    }),
    prisma.externalRecordMapping.findMany({
      where: {
        workspaceId,
        OR: [{ syncStatus: { in: ["FAILED", "CONFLICT"] } }, { lastErrorMessage: { not: null } }]
      },
      orderBy: { updatedAt: "desc" },
      take: 10
    }),
    prisma.domainEventOutbox.findMany({
      where: {
        workspaceId,
        status: { in: ["FAILED", "ATTENTION_REQUIRED"] },
        eventType: { notIn: [...NON_ACTIONABLE_DOMAIN_EVENT_TYPES] }
      },
      orderBy: { updatedAt: "desc" },
      take: 10
    }),
    prisma.outboundEmail.findMany({
      where: {
        workspaceId,
        status: { in: ["BLOCKED", "BOUNCED", "COMPLAINED", "FAILED"] }
      },
      orderBy: { updatedAt: "desc" },
      take: 10
    }),
    prisma.voiceCallAttempt.findMany({
      where: { workspaceId, status: { in: ["FAILED", "BLOCKED", "NOT_CONFIGURED"] } },
      orderBy: { updatedAt: "desc" },
      take: 10
    }),
    prisma.outboundWhatsAppMessage.findMany({
      where: { workspaceId, status: { in: ["FAILED", "BLOCKED", "NOT_CONFIGURED"] } },
      orderBy: { updatedAt: "desc" },
      take: 10
    }),
    prisma.meetingRequest.findMany({
      where: {
        workspaceId,
        OR: [
          { status: "ATTENTION_REQUIRED" },
          { providerSyncStatus: { in: ["FAILED", "NOT_CONFIGURED"] } },
          { zohoSyncStatus: { in: ["FAILED", "NOT_CONFIGURED"] } }
        ]
      },
      orderBy: { updatedAt: "desc" },
      take: 10
    }),
    prisma.proposal.findMany({
      where: {
        workspaceId,
        zohoTimelineSyncStatus: { in: ["FAILED", "NOT_CONFIGURED"] }
      },
      orderBy: { updatedAt: "desc" },
      take: 10
    })
  ]);

  const failedWhatsAppAttemptIds = new Set(
    whatsappMessages
      .map((message) => message.callingAttemptId)
      .filter((attemptId): attemptId is string => Boolean(attemptId))
  );
  const actionableEvents = events.filter(
    (event) => !isDuplicateWhatsAppJob(event, failedWhatsAppAttemptIds)
  );

  return [
    ...syncRuns.map((run) =>
      providerError({
        id: run.id,
        provider: run.provider,
        source: `Integration sync: ${run.operation}`,
        status: run.status,
        message: run.lastError,
        occurredAt: run.updatedAt
      })
    ),
    ...mappings.map((mapping) =>
      providerError({
        id: mapping.id,
        provider: mapping.provider,
        source: `Mapping: ${mapping.entityType}`,
        status: mapping.syncStatus,
        message: mapping.lastErrorMessage ?? mapping.lastErrorCode,
        occurredAt: mapping.updatedAt
      })
    ),
    ...actionableEvents.map((event) =>
      providerError({
        id: event.id,
        provider: "WORKER",
        source: `Domain event: ${event.eventType}`,
        status: event.status,
        message: event.lastErrorMessage ?? event.lastErrorCode,
        occurredAt: event.updatedAt
      })
    ),
    ...outboundEmails.map((email) =>
      providerError({
        id: email.id,
        provider: email.provider,
        source: "Outbound email",
        status: email.status,
        message: email.failureMessage ?? email.failureCode,
        occurredAt: email.updatedAt
      })
    ),
    ...voiceCalls.map((call) =>
      providerError({
        id: call.id,
        provider: call.provider,
        source: "Voice call",
        status: call.status,
        message: call.failureMessage ?? call.failureCode,
        occurredAt: call.updatedAt
      })
    ),
    ...whatsappMessages.map((message) =>
      providerError({
        id: message.id,
        provider: message.provider,
        source: "WhatsApp message",
        status: message.status,
        message: message.failureMessage ?? message.failureCode,
        occurredAt: message.updatedAt
      })
    ),
    ...meetingRequests.map((meeting) =>
      providerError({
        id: meeting.id,
        provider: meeting.provider,
        source: "Meeting request",
        status: meeting.status,
        message: meeting.providerLastError ?? meeting.zohoLastError,
        occurredAt: meeting.updatedAt
      })
    ),
    ...proposals.map((proposal) =>
      providerError({
        id: proposal.id,
        provider: "ZOHO_BIGIN",
        source: "Proposal timeline sync",
        status: proposal.zohoTimelineSyncStatus,
        message: proposal.zohoTimelineLastError,
        occurredAt: proposal.updatedAt
      })
    )
  ]
    .sort((left, right) => Date.parse(right.occurredAt) - Date.parse(left.occurredAt))
    .slice(0, 20);
}

function usageIndicator(input: {
  key: string;
  label: string;
  provider: string;
  count: number;
  unit: string;
  period?: "ALL_TIME" | "LAST_24_HOURS";
}): OperationsUsageIndicatorDto {
  return {
    key: input.key,
    label: input.label,
    provider: input.provider,
    count: input.count,
    unit: input.unit,
    period: input.period ?? "ALL_TIME",
    costAmount: null,
    currency: null,
    costUnavailableReason: "No provider billing feed or token-cost evidence is persisted for R28"
  };
}

async function getUsageIndicators(workspaceId: string): Promise<OperationsUsageIndicatorDto[]> {
  const voiceConfig = getVoiceConfig();
  const messagingConfig = getMessagingConfig();
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const [
    sentEmails,
    emailEvents,
    voiceCalls,
    whatsappMessages,
    whatsappEvents,
    aiProposalRuns,
    replyRuns,
    briefingRuns,
    meetingConfirmations
  ] = await Promise.all([
    prisma.outboundEmail.count({
      where: { workspaceId, status: { in: ["SENT", "DELIVERED"] } }
    }),
    prisma.emailProviderEvent.count({ where: { workspaceId, receivedAt: { gte: since } } }),
    prisma.voiceCallAttempt.count({ where: { workspaceId } }),
    prisma.outboundWhatsAppMessage.count({ where: { workspaceId } }),
    prisma.whatsAppProviderEvent.count({ where: { workspaceId, receivedAt: { gte: since } } }),
    prisma.proposalGenerationRun.count({ where: { lead: { workspaceId } } }),
    prisma.replyProcessingRun.count({ where: { lead: { workspaceId } } }),
    prisma.briefingRun.count({ where: { lead: { workspaceId } } }),
    prisma.meetingRequest.count({ where: { workspaceId, status: "CONFIRMED" } })
  ]);

  return [
    usageIndicator({
      key: "email-sent",
      label: "Provider-confirmed sent emails",
      provider: "EMAIL",
      count: sentEmails,
      unit: "emails"
    }),
    usageIndicator({
      key: "email-events-24h",
      label: "Email provider events",
      provider: "EMAIL",
      count: emailEvents,
      unit: "events",
      period: "LAST_24_HOURS"
    }),
    usageIndicator({
      key: "voice-calls",
      label: "Voice call attempts",
      provider: voiceConfig.provider.toUpperCase(),
      count: voiceCalls,
      unit: "calls"
    }),
    usageIndicator({
      key: "whatsapp-outbound",
      label: "Outbound WhatsApp messages",
      provider: messagingConfig.provider.toUpperCase(),
      count: whatsappMessages,
      unit: "messages"
    }),
    usageIndicator({
      key: "whatsapp-events-24h",
      label: "WhatsApp provider events",
      provider: messagingConfig.provider.toUpperCase(),
      count: whatsappEvents,
      unit: "events",
      period: "LAST_24_HOURS"
    }),
    usageIndicator({
      key: "ai-runs",
      label: "Persisted AI generation/understanding runs",
      provider: "AI",
      count: aiProposalRuns + replyRuns + briefingRuns,
      unit: "runs"
    }),
    usageIndicator({
      key: "meeting-confirmations",
      label: "Confirmed calendar meetings",
      provider: "GOOGLE_CALENDAR",
      count: meetingConfirmations,
      unit: "meetings"
    })
  ];
}

export async function getOperationsDashboard(
  actor: AuthenticatedUser
): Promise<OperationsDashboardDto> {
  const workspaceId = actor.activeWorkspaceId;
  if (!workspaceId) {
    throw new AppError(403, "AUTHORIZATION_ERROR", "An active workspace is required");
  }

  const [
    providerHealth,
    work,
    unsyncedRecords,
    providerErrors,
    usage,
    incomingEmailReviewCount,
    incomingWhatsAppReviewCount
  ] = await Promise.all([
    getProviderHealth(workspaceId),
    getWorkSummary(workspaceId),
    getUnsyncedRecords(workspaceId),
    getProviderErrors(workspaceId),
    getUsageIndicators(workspaceId),
    isWorkspaceManager(actor)
      ? prisma.inboundEmail.count({ where: inboundReviewWhere(workspaceId) })
      : Promise.resolve(0),
    isWorkspaceManager(actor)
      ? prisma.whatsAppProviderEvent.count({ where: whatsappReviewWhere(workspaceId) })
      : Promise.resolve(0)
  ]);

  return {
    generatedAt: new Date().toISOString(),
    incomingEmailReviewCount,
    incomingWhatsAppReviewCount,
    providerHealth,
    work,
    unsyncedRecords,
    providerErrors,
    usage
  };
}
