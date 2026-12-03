import { randomUUID, createHmac } from "node:crypto";
import { vi } from "vitest";
import request from "supertest";
import type {
  AuthResponse,
  SesInboundEmailDto,
  InboundEmailReviewDto
} from "@shilabs/shared-types";
import { createApp } from "../../app.js";
import { prisma } from "../../shared/prisma.js";
import { hashPassword } from "../auth/auth.service.js";
import { ensureWorkspacePipeline } from "../pipeline/pipeline.service.js";
import { ingestSesInboundEmail } from "./email.service.js";

const app = createApp();
const marker = `inbound-review-${randomUUID()}`;
const providerEnv = {
  AWS_SES_REGION: "us-east-1",
  AWS_SES_FROM_EMAIL: "sales@example.com",
  AWS_SES_ACCESS_KEY_ID: "test-only",
  AWS_SES_SECRET_ACCESS_KEY: "test-only",
  AWS_SES_WEBHOOK_SECRET: "test-inbound-secret",
  AWS_SES_USE_DEFAULT_CREDENTIAL_CHAIN: "false"
};
async function identity(label: string) {
  const workspace = await prisma.workspace.create({
    data: { name: `${marker}-${label}`, slug: `${marker}-${label}` }
  });
  const user = await prisma.user.create({
    data: {
      email: `${marker}-${label}@example.local`,
      firstName: label,
      lastName: "Review",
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
async function receive(
  destinations: string[],
  options: { from?: string; mimeTo?: string; auto?: boolean; leadId?: string } = {}
) {
  const body = {
    notificationType: "Received",
    mail: {
      messageId: `${marker}-${randomUUID()}`,
      source: options.from ?? "client@example.com",
      destination: destinations,
      timestamp: "2026-10-01T09:00:00Z",
      commonHeaders: {
        from: [options.from ?? "client@example.com"],
        to: [options.mimeTo ?? destinations[0] ?? "sales@example.com"],
        subject: options.auto ? "Automatic reply" : "Please arrange a discovery call"
      },
      headers: [
        ...(options.auto ? [{ name: "Auto-Submitted", value: "auto-replied" }] : []),
        ...(options.leadId ? [{ name: "X-Shilabs-Lead-Id", value: options.leadId }] : [])
      ]
    },
    textBody: options.auto
      ? "I am out of the office."
      : "We are interested. Please arrange a discovery call."
  };
  const rawBody = JSON.stringify(body);
  const timestamp = String(Date.now());
  const signature = `sha256=${createHmac("sha256", providerEnv.AWS_SES_WEBHOOK_SECRET).update(`${timestamp}.${rawBody}`).digest("hex")}`;
  return ingestSesInboundEmail({
    body,
    rawBody,
    headers: { timestamp, signature },
    env: { ...providerEnv, AWS_SES_INBOUND_ROUTES: process.env.AWS_SES_INBOUND_ROUTES }
  });
}
async function lead(actor: Identity, email = "client@example.com") {
  const pipeline = await ensureWorkspacePipeline(actor.workspace.id);
  const stage = pipeline.stages.find((item) => item.semanticKey === "NEW");
  if (!stage) throw new Error("Missing New stage");
  const company = await prisma.company.create({
    data: { workspaceId: actor.workspace.id, name: `${marker}-${randomUUID()}` }
  });
  const contact = await prisma.contact.create({
    data: {
      workspaceId: actor.workspace.id,
      companyId: company.id,
      firstName: "Client",
      lastName: "Person",
      email,
      normalizedEmail: email
    }
  });
  return prisma.lead.create({
    data: {
      workspaceId: actor.workspace.id,
      companyId: company.id,
      contactId: contact.id,
      ownerId: actor.user.id,
      source: "Inbound review test",
      stageId: stage.id,
      automationOwnershipState: "AI_ACTIVE",
      lastActivityAt: new Date("2026-10-25T09:00:00Z")
    }
  });
}
function routes(actor: Identity, address = "review@example.com") {
  vi.stubEnv("AWS_SES_INBOUND_ROUTES", JSON.stringify({ [address]: actor.workspace.id }));
}

describe("workspace-bound incoming email review", () => {
  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => {
    const workspaces = await prisma.workspace.findMany({
      where: { slug: { startsWith: marker } },
      select: { id: true }
    });
    const ids = workspaces.map((item) => item.id);
    await prisma.emailProviderEvent.deleteMany({
      where: { providerMessageId: { startsWith: marker } }
    });
    await prisma.inboundEmail.deleteMany({ where: { providerMessageId: { startsWith: marker } } });
    await prisma.internalNotification.deleteMany({ where: { workspaceId: { in: ids } } });
    await prisma.domainEventOutbox.deleteMany({ where: { workspaceId: { in: ids } } });
    await prisma.message.deleteMany({
      where: { conversation: { lead: { workspaceId: { in: ids } } } }
    });
    await prisma.conversation.deleteMany({ where: { lead: { workspaceId: { in: ids } } } });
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
  it("queues unknown senders only in their configured workspace, without creating CRM records", async () => {
    const actor = await identity("queue");
    routes(actor);
    const incoming = await receive(["review@example.com"]);
    expect(incoming.status).toBe("FAILED");
    const result = (await api(actor, "get", "/api/email/inbound/review").expect(200))
      .body as InboundEmailReviewDto;
    expect(result.total).toBe(1);
    expect(result.receivingAddresses).toEqual(["review@example.com"]);
    expect(result.items[0]?.fromEmail).toBe("client@example.com");
    expect(await prisma.lead.count({ where: { workspaceId: actor.workspace.id } })).toBe(0);
    expect(await prisma.outboundEmail.count({ where: { workspaceId: actor.workspace.id } })).toBe(
      0
    );
  });
  it("quarantines unmapped and multi-workspace envelopes and ignores MIME recipient spoofing", async () => {
    const first = await identity("route-a"),
      second = await identity("route-b");
    vi.stubEnv(
      "AWS_SES_INBOUND_ROUTES",
      JSON.stringify({ "a@example.com": first.workspace.id, "b@example.com": second.workspace.id })
    );
    for (const incoming of [
      await receive(["unknown@example.com"], { mimeTo: "a@example.com" }),
      await receive(["a@example.com", "b@example.com"])
    ]) {
      expect(
        (await prisma.inboundEmail.findUniqueOrThrow({ where: { id: incoming.inboundEmail.id } }))
          .workspaceId
      ).toBeNull();
    }
    expect(
      (
        (await api(first, "get", "/api/email/inbound/review").expect(200))
          .body as InboundEmailReviewDto
      ).total
    ).toBe(0);
    expect(
      (
        (await api(second, "get", "/api/email/inbound/review").expect(200))
          .body as InboundEmailReviewDto
      ).total
    ).toBe(0);
    const routed = await receive(["a@example.com"], { mimeTo: "b@example.com" });
    expect(
      (await prisma.inboundEmail.findUniqueOrThrow({ where: { id: routed.inboundEmail.id } }))
        .workspaceId
    ).toBe(first.workspace.id);
  });
  it("links a reviewed email once, stops AI, preserves timestamps and survives duplicate actions", async () => {
    const actor = await identity("link");
    routes(actor);
    const incoming = await receive(["review@example.com"]);
    const target = await lead(actor);
    const path = `/api/email/inbound/review/${incoming.inboundEmail.id}/link`;
    const results = await Promise.all([
      api(actor, "post", path).send({ leadId: target.id }).expect(200),
      api(actor, "post", path).send({ leadId: target.id }).expect(200)
    ]);
    expect(results.map((item) => (item.body as SesInboundEmailDto).inboundEmail.id)).toEqual([
      incoming.inboundEmail.id,
      incoming.inboundEmail.id
    ]);
    expect(
      await prisma.message.count({
        where: { providerMessageId: incoming.inboundEmail.providerMessageId }
      })
    ).toBe(1);
    const saved = await prisma.lead.findUniqueOrThrow({ where: { id: target.id } });
    expect(saved.automationOwnershipState).toBe("HUMAN_REQUIRED");
    expect(saved.lastActivityAt?.getTime()).toBeGreaterThanOrEqual(
      target.lastActivityAt?.getTime() ?? 0
    );
    expect((results[0].body as SesInboundEmailDto).inboundEmail.receivedAt).toBe(
      "2026-10-01T09:00:00.000Z"
    );
    expect(
      (
        (await api(actor, "get", "/api/email/inbound/review").expect(200))
          .body as InboundEmailReviewDto
      ).total
    ).toBe(0);
  });
  it("rejects foreign-workspace links, sender mismatches, read-only users and DNC contacts", async () => {
    const actor = await identity("security"),
      other = await identity("foreign");
    routes(actor);
    const incoming = await receive(["review@example.com"]);
    const target = await lead(actor),
      wrongSender = await lead(actor, "other@example.com"),
      foreign = await lead(other);
    const path = `/api/email/inbound/review/${incoming.inboundEmail.id}/link`;
    await api(other, "post", path).send({ leadId: foreign.id }).expect(404);
    await api(actor, "post", path).send({ leadId: foreign.id }).expect(409);
    await api(actor, "post", path).send({ leadId: wrongSender.id }).expect(409);
    await prisma.contact.update({ where: { id: target.contactId }, data: { doNotContact: true } });
    await api(actor, "post", path).send({ leadId: target.id }).expect(409);
    await prisma.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId: actor.workspace.id, userId: actor.user.id } },
      data: { role: "VIEWER" }
    });
    await api(actor, "get", "/api/email/inbound/review").expect(403);
    await api(actor, "post", path).send({ leadId: target.id }).expect(403);
    expect(
      await prisma.message.count({
        where: { providerMessageId: incoming.inboundEmail.providerMessageId }
      })
    ).toBe(0);
  });
  it("does not route a forged foreign lead reference across the receiving workspace", async () => {
    const actor = await identity("reference-a"),
      other = await identity("reference-b");
    routes(actor);
    const foreign = await lead(other);
    const incoming = await receive(["review@example.com"], { leadId: foreign.id });
    const saved = await prisma.inboundEmail.findUniqueOrThrow({
      where: { id: incoming.inboundEmail.id }
    });
    expect(saved.workspaceId).toBe(actor.workspace.id);
    expect(saved.leadId).toBeNull();
    expect(
      (await prisma.lead.findUniqueOrThrow({ where: { id: foreign.id } })).automationOwnershipState
    ).toBe("AI_ACTIVE");
  });
  it("pauses all same-sender candidates while an ambiguous meaningful reply awaits review", async () => {
    const actor = await identity("ambiguous");
    routes(actor);
    const first = await lead(actor);
    const second = await lead(actor);
    const incoming = await receive(["review@example.com"]);
    expect(incoming.inboundEmail.failureCode).toBe("REVIEW_AMBIGUOUS_LEAD_MATCH");
    for (const candidate of [first, second]) {
      expect(
        (await prisma.lead.findUniqueOrThrow({ where: { id: candidate.id } }))
          .automationOwnershipState
      ).toBe("HUMAN_REQUIRED");
    }
  });
  it("does not expose legacy unscoped failures through sender-supplied lead headers", async () => {
    const actor = await identity("unscoped");
    vi.stubEnv("AWS_SES_INBOUND_ROUTES", "{}");
    const target = await lead(actor, "different@example.com");
    const incoming = await receive(["unconfigured@example.com"], { leadId: target.id });
    expect(incoming.status).toBe("FAILED");
    expect(
      (
        (await api(actor, "get", "/api/email/inbound/review").expect(200))
          .body as InboundEmailReviewDto
      ).total
    ).toBe(0);
    expect(
      (await prisma.inboundEmail.findUniqueOrThrow({ where: { id: incoming.inboundEmail.id } }))
        .workspaceId
    ).toBeNull();
  });
  it("keeps automatic replies out of human review and audits a manual dismissal", async () => {
    const actor = await identity("dismiss");
    routes(actor);
    await receive(["review@example.com"], { auto: true });
    const incoming = await receive(["review@example.com"]);
    const path = `/api/email/inbound/review/${incoming.inboundEmail.id}/dismiss`;
    await api(actor, "post", path).expect(204);
    expect(
      (
        (await api(actor, "get", "/api/email/inbound/review").expect(200))
          .body as InboundEmailReviewDto
      ).total
    ).toBe(0);
    expect(
      await prisma.auditEvent.count({
        where: { workspaceId: actor.workspace.id, action: "INBOUND_EMAIL_DISMISSED" }
      })
    ).toBe(1);
    await api(actor, "post", path).expect(409);
  });
});
