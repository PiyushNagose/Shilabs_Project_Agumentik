import { randomUUID, createHmac } from "node:crypto";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import request from "supertest";
import type { AuthResponse, InboundWhatsAppReviewDto } from "@shilabs/shared-types";
import { createApp } from "../../app.js";
import { prisma } from "../../shared/prisma.js";
import { hashPassword } from "../auth/auth.service.js";
import { ensureWorkspacePipeline } from "../pipeline/pipeline.service.js";
import { ingestMetaWhatsAppWebhook, ingestTwilioWhatsAppWebhook } from "./messaging.service.js";
import { processInboundMessageReply } from "../reply-processing/reply-processing.service.js";

vi.mock("../reply-processing/reply-processing.service.js", async (original) => ({
  ...(await original<typeof import("../reply-processing/reply-processing.service.js")>()),
  processInboundMessageReply: vi.fn().mockResolvedValue(undefined)
}));
const app = createApp();
const marker = `wa-review-${randomUUID()}`;
const phone = "+919876540321";
const metaEnv = {
  MESSAGING_PROVIDER: "meta_whatsapp",
  WHATSAPP_ACCESS_TOKEN: "test-only",
  WHATSAPP_PHONE_NUMBER_ID: "123456789",
  WHATSAPP_WEBHOOK_VERIFY_TOKEN: "test-only",
  WHATSAPP_APP_SECRET: "test-wa-secret"
};

async function identity(label: string) {
  const workspace = await prisma.workspace.create({
    data: { name: `${marker}-${label}`, slug: `${marker}-${label}` }
  });
  const user = await prisma.user.create({
    data: {
      email: `${marker}-${label}@example.local`,
      firstName: label,
      lastName: "Reviewer",
      passwordHash: await hashPassword("ReviewTest123!"),
      role: "ADMIN",
      status: "ACTIVE"
    }
  });
  await prisma.workspaceMember.create({
    data: { workspaceId: workspace.id, userId: user.id, role: "ADMIN", status: "ACTIVE" }
  });
  const response = await request(app)
    .post("/api/auth/login")
    .send({ email: user.email, password: "ReviewTest123!" })
    .expect(200);
  return { workspace, user, token: (response.body as AuthResponse).accessToken };
}
type Identity = Awaited<ReturnType<typeof identity>>;
function api(actor: Identity, method: "get" | "post", path: string) {
  const agent = request(app);
  return agent[method](path)
    .set("Authorization", `Bearer ${actor.token}`)
    .set("x-workspace-id", actor.workspace.id);
}
function routes(actor: Identity) {
  vi.stubEnv(
    "WHATSAPP_INBOUND_ROUTES",
    JSON.stringify({
      "meta:123456789": actor.workspace.id,
      "twilio:+14155238886": actor.workspace.id
    })
  );
}
async function receive(
  options: {
    id?: string;
    recipient?: string;
    signature?: string;
    sender?: string;
    duplicate?: boolean;
  } = {}
) {
  const id = options.id ?? `${marker}-${randomUUID()}`;
  const body = {
    entry: [
      {
        changes: [
          {
            value: {
              metadata: { phone_number_id: options.recipient ?? "123456789" },
              messages: [
                {
                  id,
                  from: (options.sender ?? phone).replace(/^\+/u, ""),
                  timestamp: "1790845200",
                  type: "image",
                  image: {
                    id: "media-test",
                    mime_type: "image/png",
                    caption: "Please arrange a CRM discovery call."
                  },
                  context: { id: "previous-message" }
                }
              ]
            }
          }
        ]
      }
    ]
  };
  const rawBody = JSON.stringify(body);
  const input = {
    body,
    rawBody,
    signature:
      options.signature ??
      `sha256=${createHmac("sha256", metaEnv.WHATSAPP_APP_SECRET).update(rawBody).digest("hex")}`,
    env: { ...metaEnv, WHATSAPP_INBOUND_ROUTES: process.env.WHATSAPP_INBOUND_ROUTES }
  };
  if (options.duplicate)
    await Promise.all([ingestMetaWhatsAppWebhook(input), ingestMetaWhatsAppWebhook(input)]);
  else await ingestMetaWhatsAppWebhook(input);
  return prisma.whatsAppProviderEvent.findFirstOrThrow({ where: { providerMessageId: id } });
}
async function lead(actor: Identity, number = phone) {
  const pipeline = await ensureWorkspacePipeline(actor.workspace.id);
  const stage = pipeline.stages.find((item) => item.semanticKey === "NEW");
  if (!stage) throw new Error("Missing stage");
  const company = await prisma.company.create({
    data: { workspaceId: actor.workspace.id, name: `${marker}-${randomUUID()}` }
  });
  const contact = await prisma.contact.create({
    data: {
      workspaceId: actor.workspace.id,
      companyId: company.id,
      firstName: "Client",
      lastName: "Person",
      phone: number,
      normalizedPhone: number,
      whatsappId: number.slice(1)
    }
  });
  return prisma.lead.create({
    data: {
      workspaceId: actor.workspace.id,
      companyId: company.id,
      contactId: contact.id,
      ownerId: actor.user.id,
      source: "Website",
      stageId: stage.id,
      automationOwnershipState: "AI_ACTIVE",
      lastActivityAt: new Date("2026-10-25T09:00:00Z")
    }
  });
}
async function queue(actor: Identity) {
  return (await api(actor, "get", "/api/messaging/inbound/review").expect(200))
    .body as InboundWhatsAppReviewDto;
}
describe("workspace-bound WhatsApp review", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });
  afterAll(async () => {
    const workspaces = await prisma.workspace.findMany({
      where: { slug: { startsWith: marker } },
      select: { id: true }
    });
    const ids = workspaces.map((item) => item.id);
    await prisma.whatsAppProviderEvent.deleteMany({
      where: { providerMessageId: { startsWith: marker } }
    });
    await prisma.internalNotification.deleteMany({ where: { workspaceId: { in: ids } } });
    await prisma.domainEventOutbox.deleteMany({ where: { workspaceId: { in: ids } } });
    await prisma.message.deleteMany({ where: { workspaceId: { in: ids } } });
    await prisma.conversation.deleteMany({ where: { workspaceId: { in: ids } } });
    await prisma.activity.deleteMany({ where: { workspaceId: { in: ids } } });
    await prisma.auditEvent.deleteMany({ where: { workspaceId: { in: ids } } });
    await prisma.lead.deleteMany({ where: { workspaceId: { in: ids } } });
    await prisma.contact.deleteMany({ where: { workspaceId: { in: ids } } });
    await prisma.company.deleteMany({ where: { workspaceId: { in: ids } } });
    await prisma.pipelineStage.deleteMany({ where: { workspaceId: { in: ids } } });
    await prisma.pipeline.deleteMany({ where: { workspaceId: { in: ids } } });
    const users = await prisma.user.findMany({
      where: { email: { startsWith: marker } },
      select: { id: true }
    });
    await prisma.authSession.deleteMany({
      where: { userId: { in: users.map((item) => item.id) } }
    });
    await prisma.workspaceMember.deleteMany({ where: { workspaceId: { in: ids } } });
    await prisma.workspace.deleteMany({ where: { id: { in: ids } } });
    await prisma.user.deleteMany({ where: { id: { in: users.map((item) => item.id) } } });
    await prisma.$disconnect();
  });
  it("queues unknown Meta senders only in the receiving workspace without creating CRM records or sends", async () => {
    const actor = await identity("meta"),
      other = await identity("other");
    routes(actor);
    await receive();
    expect((await queue(actor)).items[0]).toMatchObject({
      fromPhone: phone,
      textBody: "Please arrange a CRM discovery call."
    });
    expect((await queue(other)).total).toBe(0);
    expect(await prisma.lead.count({ where: { workspaceId: actor.workspace.id } })).toBe(0);
    expect(
      await prisma.outboundWhatsAppMessage.count({ where: { workspaceId: actor.workspace.id } })
    ).toBe(0);
  });
  it("routes signed Twilio messages by the receiving number and preserves the original message", async () => {
    const actor = await identity("twilio");
    routes(actor);
    const body = {
      MessageSid: `${marker}-twilio`,
      AccountSid: "ACtest",
      From: `whatsapp:${phone}`,
      To: "whatsapp:+14155238886",
      Body: "Can we arrange a discovery call?",
      NumMedia: "0",
      Timestamp: "1790845200"
    };
    const url = "https://test.example/api/messaging/twilio/webhook";
    const signature = createHmac("sha1", "test-token")
      .update(
        url +
          Object.keys(body)
            .sort()
            .map((key) => `${key}${body[key as keyof typeof body]}`)
            .join("")
      )
      .digest("base64");
    await ingestTwilioWhatsAppWebhook({
      body,
      url,
      signature,
      env: {
        MESSAGING_PROVIDER: "twilio_whatsapp",
        TWILIO_WHATSAPP_ACCOUNT_SID: "ACtest",
        TWILIO_WHATSAPP_AUTH_TOKEN: "test-token",
        TWILIO_WHATSAPP_SANDBOX_FROM: "whatsapp:+14155238886",
        WHATSAPP_INBOUND_ROUTES: process.env.WHATSAPP_INBOUND_ROUTES
      }
    });
    expect((await queue(actor)).items[0]?.textBody).toBe(body.Body);
    const event = (await queue(actor)).items[0];
    if (!event) throw new Error("Missing Twilio review item");
    const target = await lead(actor);
    await prisma.contact.update({
      where: { id: target.contactId },
      data: { phone: null, normalizedPhone: null }
    });
    await api(actor, "post", `/api/messaging/inbound/review/${event.id}/link`)
      .send({ leadId: target.id })
      .expect(204);
    expect((await queue(actor)).total).toBe(0);
  });
  it("deduplicates concurrent receipts and links, preserves media/time, and stops AI", async () => {
    const actor = await identity("duplicate");
    routes(actor);
    const event = await receive({ duplicate: true });
    const target = await lead(actor);
    const path = `/api/messaging/inbound/review/${event.id}/link`;
    await Promise.all([
      api(actor, "post", path).send({ leadId: target.id }).expect(204),
      api(actor, "post", path).send({ leadId: target.id }).expect(204)
    ]);
    expect(
      await prisma.message.count({ where: { providerMessageId: event.providerMessageId } })
    ).toBe(1);
    const saved = await prisma.message.findUniqueOrThrow({
      where: { providerMessageId: event.providerMessageId ?? "" }
    });
    expect(saved.deliveredAt?.getTime()).toBe(event.receivedAt.getTime());
    expect(saved.attachmentMetadata).toEqual(
      expect.arrayContaining([expect.objectContaining({ providerAttachmentId: "media-test" })])
    );
    expect(saved.providerReferences).toEqual(["previous-message"]);
    expect(
      (await prisma.lead.findUniqueOrThrow({ where: { id: target.id } })).automationOwnershipState
    ).toBe("HUMAN_REQUIRED");
    expect((await queue(actor)).total).toBe(0);
    expect(processInboundMessageReply).toHaveBeenCalledTimes(1);
  });
  it("rejects cross-workspace links, mismatched senders, DNC, terminal leads, and viewer access", async () => {
    const actor = await identity("security"),
      other = await identity("foreign");
    routes(actor);
    const event = await receive();
    const target = await lead(actor),
      foreign = await lead(other),
      wrong = await lead(actor, "+919876540322");
    const path = `/api/messaging/inbound/review/${event.id}/link`;
    await api(other, "post", path).send({ leadId: foreign.id }).expect(404);
    await api(actor, "post", path).send({ leadId: foreign.id }).expect(409);
    await api(actor, "post", path).send({ leadId: wrong.id }).expect(409);
    await prisma.contact.update({ where: { id: target.contactId }, data: { doNotContact: true } });
    await api(actor, "post", path).send({ leadId: target.id }).expect(409);
    await prisma.contact.update({ where: { id: target.contactId }, data: { doNotContact: false } });
    await prisma.lead.update({ where: { id: target.id }, data: { status: "WON" } });
    await api(actor, "post", path).send({ leadId: target.id }).expect(409);
    await prisma.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId: actor.workspace.id, userId: actor.user.id } },
      data: { role: "VIEWER" }
    });
    await api(actor, "get", "/api/messaging/inbound/review").expect(403);
    await api(actor, "post", path).send({ leadId: target.id }).expect(403);
  });
  it("quarantines unmapped recipients and never matches a sender in a different workspace", async () => {
    const actor = await identity("scope"),
      other = await identity("scope-other");
    routes(actor);
    const foreign = await lead(other);
    await receive({ recipient: "999999" });
    expect((await queue(actor)).total).toBe(0);
    await receive();
    expect((await queue(actor)).total).toBe(1);
    expect((await queue(other)).total).toBe(0);
    expect(
      (await prisma.lead.findUniqueOrThrow({ where: { id: foreign.id } })).automationOwnershipState
    ).toBe("AI_ACTIVE");
  });
  it("pauses ambiguous same-sender leads until a manager reviews the reply", async () => {
    const actor = await identity("ambiguous");
    routes(actor);
    const first = await lead(actor),
      second = await lead(actor);
    await receive();
    expect((await queue(actor)).items[0]?.reason).toBe("More than one matching lead");
    for (const target of [first, second])
      expect(
        (await prisma.lead.findUniqueOrThrow({ where: { id: target.id } })).automationOwnershipState
      ).toBe("HUMAN_REQUIRED");
  });
  it("audits dismissal, hides it from the queue, and rejects later linking", async () => {
    const actor = await identity("dismiss");
    routes(actor);
    const event = await receive();
    const target = await lead(actor);
    await api(actor, "post", `/api/messaging/inbound/review/${event.id}/dismiss`).expect(204);
    await api(actor, "post", `/api/messaging/inbound/review/${event.id}/link`)
      .send({ leadId: target.id })
      .expect(409);
    expect((await queue(actor)).total).toBe(0);
    expect(
      await prisma.auditEvent.count({
        where: { entityId: event.id, action: "INBOUND_WHATSAPP_DISMISSED" }
      })
    ).toBe(1);
  });
  it("rejects invalid signatures and fails closed on malformed routing", async () => {
    const actor = await identity("invalid");
    routes(actor);
    await expect(receive({ signature: "sha256=bad" })).rejects.toMatchObject({ statusCode: 403 });
    vi.stubEnv("WHATSAPP_INBOUND_ROUTES", "not-json");
    await expect(receive()).rejects.toMatchObject({ statusCode: 503 });
    expect(
      await prisma.whatsAppProviderEvent.count({ where: { workspaceId: actor.workspace.id } })
    ).toBe(0);
  });
  it("keeps a saved reply linked and AI stopped when optional AI analysis is unavailable", async () => {
    const actor = await identity("analysis-unavailable");
    routes(actor);
    const event = await receive();
    const target = await lead(actor);
    vi.mocked(processInboundMessageReply).mockRejectedValueOnce(new Error("Provider unavailable"));
    await api(actor, "post", `/api/messaging/inbound/review/${event.id}/link`)
      .send({ leadId: target.id })
      .expect(204);
    expect((await queue(actor)).total).toBe(0);
    expect(
      (await prisma.lead.findUniqueOrThrow({ where: { id: target.id } })).automationOwnershipState
    ).toBe("HUMAN_REQUIRED");
    expect(
      await prisma.auditEvent.count({
        where: { workspaceId: actor.workspace.id, action: "WHATSAPP_REPLY_ANALYSIS_UNAVAILABLE" }
      })
    ).toBe(1);
  });
});
