import { randomUUID } from "node:crypto";
import request from "supertest";
import { createApp } from "../../app.js";
import { prisma } from "../../shared/prisma.js";
import { hashPassword } from "../auth/auth.service.js";
import { vi } from "vitest";
import { MailpitEmailProvider } from "../integrations/mailpit/mailpit.provider.js";
import type { AuthResponse, LeadDto } from "@shilabs/shared-types";

const app = createApp();
const marker = `intake-${randomUUID()}`;

async function identity(label: string, role: "ADMIN" | "SALES_REP" = "ADMIN") {
  const workspace = await prisma.workspace.create({
    data: { name: `${marker}-${label}`, slug: `${marker}-${label}` }
  });
  const user = await prisma.user.create({
    data: {
      email: `${marker}-${label}@example.local`,
      passwordHash: await hashPassword("IntakeTest123!"),
      firstName: label,
      lastName: "Intake",
      role,
      status: "ACTIVE"
    }
  });
  await prisma.workspaceMember.create({
    data: { workspaceId: workspace.id, userId: user.id, role, status: "ACTIVE" }
  });
  const response = await request(app)
    .post("/api/auth/login")
    .send({ email: user.email, password: "IntakeTest123!" })
    .expect(200);
  return { workspace, user, token: (response.body as AuthResponse).accessToken };
}
type Identity = Awaited<ReturnType<typeof identity>>;
const body = (key = randomUUID()) => ({
  idempotencyKey: key,
  company: { name: `${marker} Client` },
  contact: { firstName: "Client", lastName: "Person", email: "client@example.local" },
  source: "Website",
  requirement: "CRM for the sales team",
  serviceInterest: "CRM",
  currency: "INR"
});
function intake(actor: Identity, data: object) {
  return request(app)
    .post("/api/leads/intake")
    .set("Authorization", `Bearer ${actor.token}`)
    .set("x-workspace-id", actor.workspace.id)
    .send(data);
}

describe("atomic workspace lead intake", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });
  afterAll(async () => {
    const workspaces = await prisma.workspace.findMany({
      where: { slug: { startsWith: marker } },
      select: { id: true }
    });
    const ids = workspaces.map((workspace) => workspace.id);
    await prisma.internalNotification.deleteMany({ where: { workspaceId: { in: ids } } });
    await prisma.task.deleteMany({ where: { workspaceId: { in: ids } } });
    await prisma.activity.deleteMany({ where: { workspaceId: { in: ids } } });
    await prisma.auditEvent.deleteMany({ where: { workspaceId: { in: ids } } });
    await prisma.message.deleteMany({
      where: { conversation: { lead: { workspaceId: { in: ids } } } }
    });
    await prisma.conversation.deleteMany({ where: { lead: { workspaceId: { in: ids } } } });
    await prisma.outboundEmail.deleteMany({ where: { lead: { workspaceId: { in: ids } } } });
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
      where: { userId: { in: users.map((user) => user.id) } }
    });
    await prisma.workspaceMember.deleteMany({ where: { workspaceId: { in: ids } } });
    await prisma.workspace.deleteMany({ where: { id: { in: ids } } });
    await prisma.user.deleteMany({ where: { id: { in: users.map((user) => user.id) } } });
    await prisma.$disconnect();
  });

  it("creates exactly one connected record set for concurrent retries, owned by the human", async () => {
    const actor = await identity("concurrent");
    const submission = body();
    const responses = await Promise.all(
      Array.from({ length: 4 }, () => intake(actor, submission).expect(201))
    );
    const lead = responses.at(0)?.body as LeadDto;
    expect(new Set(responses.map((response) => (response.body as LeadDto).id)).size).toBe(1);
    expect(lead.automationOwnershipState).toBe("HUMAN_ACTIVE");
    expect(lead.ownerId).toBe(actor.user.id);
    expect(lead.companyId).toBe(lead.contact.companyId);
    expect(await prisma.company.count({ where: { workspaceId: actor.workspace.id } })).toBe(1);
    expect(await prisma.contact.count({ where: { workspaceId: actor.workspace.id } })).toBe(1);
    expect(await prisma.lead.count({ where: { workspaceId: actor.workspace.id } })).toBe(1);
    expect(
      await prisma.leadIntakeReceipt.count({ where: { workspaceId: actor.workspace.id } })
    ).toBe(1);
    const tasks = await prisma.task.findMany({ where: { leadId: lead.id } });
    expect(tasks).toHaveLength(1);
    expect(tasks[0]).toMatchObject({
      assignedToUserId: actor.user.id,
      isNextAction: true,
      title: lead.nextAction
    });
    expect(await prisma.outboundEmail.count({ where: { leadId: lead.id } })).toBe(0);
    expect(await prisma.followUpSequence.count({ where: { leadId: lead.id } })).toBe(0);
    expect(await prisma.pipeline.count({ where: { workspaceId: actor.workspace.id } })).toBe(1);
  });

  it("reuses an open lead on a repeated submission with a new request key", async () => {
    const actor = await identity("reuse");
    const first = await intake(actor, body()).expect(201);
    const second = await intake(actor, body()).expect(201);
    expect((second.body as LeadDto).id).toBe((first.body as LeadDto).id);
    expect(await prisma.task.count({ where: { workspaceId: actor.workspace.id } })).toBe(1);
    expect(
      await prisma.activity.count({
        where: { workspaceId: actor.workspace.id, type: "LEAD_CREATED" }
      })
    ).toBe(1);
  });

  it("sends one acknowledgement under concurrent retries without activating AI", async () => {
    vi.stubEnv("LEAD_ACK_ON_CREATE_IN_TEST", "true");
    vi.stubEnv("EMAIL_PROVIDER", "MAILPIT");
    const sender = vi
      .spyOn(MailpitEmailProvider.prototype, "sendEmail")
      .mockImplementation(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
        return { provider: "MAILPIT", providerMessageId: `${marker}-ack` };
      });
    const actor = await identity("ack");
    const submission = body();
    const responses = await Promise.all(
      Array.from({ length: 4 }, () => intake(actor, submission).expect(201))
    );
    const lead = responses.at(0)?.body as LeadDto;
    expect(sender).toHaveBeenCalledOnce();
    expect(await prisma.outboundEmail.count({ where: { leadId: lead.id } })).toBe(1);
    expect(await prisma.message.count({ where: { conversation: { leadId: lead.id } } })).toBe(1);
    expect(
      (await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } })).automationOwnershipState
    ).toBe("HUMAN_ACTIVE");
    expect(await prisma.followUpSequence.count({ where: { leadId: lead.id } })).toBe(0);
  });

  it("does not silently discard a different inquiry when an open lead exists", async () => {
    const actor = await identity("different");
    await intake(actor, body()).expect(201);
    await intake(actor, { ...body(), requirement: "Different inquiry" }).expect(409);
    expect(await prisma.lead.count({ where: { workspaceId: actor.workspace.id } })).toBe(1);
  });

  it("rejects changed details on a previously accepted request key", async () => {
    const actor = await identity("payload");
    const submission = body();
    await intake(actor, submission).expect(201);
    await intake(actor, { ...submission, requirement: "A different request" }).expect(409);
    expect(await prisma.lead.count({ where: { workspaceId: actor.workspace.id } })).toBe(1);
  });

  it("rolls back a newly created company when the selected contact does not belong to it", async () => {
    const actor = await identity("rollback");
    const first = (await intake(actor, body()).expect(201)).body as LeadDto;
    await intake(actor, {
      ...body(),
      company: { name: `${marker} Must Roll Back` },
      contact: { id: first.contactId }
    }).expect(403);
    expect(await prisma.company.count({ where: { workspaceId: actor.workspace.id } })).toBe(1);
  });

  it("does not link records or request receipts across workspaces", async () => {
    const first = await identity("first");
    const second = await identity("second");
    const submission = body();
    const one = (await intake(first, submission).expect(201)).body as LeadDto;
    const two = (await intake(second, submission).expect(201)).body as LeadDto;
    expect(one.id).not.toBe(two.id);
    expect(one.companyId).not.toBe(two.companyId);
    await intake(second, {
      ...body(),
      company: { id: one.companyId },
      contact: { id: one.contactId }
    }).expect(403);
    await intake(first, { ...body(), ownerId: second.user.id }).expect(422);
  });

  it("blocks new sales intake for a do-not-contact person without clearing their restriction", async () => {
    const actor = await identity("dnc");
    const first = (await intake(actor, body()).expect(201)).body as LeadDto;
    await prisma.contact.update({ where: { id: first.contactId }, data: { doNotContact: true } });
    await intake(actor, body()).expect(409);
    expect(await prisma.lead.count({ where: { workspaceId: actor.workspace.id } })).toBe(1);
    expect(
      (await prisma.contact.findUniqueOrThrow({ where: { id: first.contactId } })).doNotContact
    ).toBe(true);
  });

  it("does not let a salesperson assign someone else or select another salesperson's records", async () => {
    const actor = await identity("rep", "SALES_REP");
    const other = await prisma.user.create({
      data: {
        email: `${marker}-other@example.local`,
        passwordHash: "unused",
        firstName: "Other",
        lastName: "Rep",
        role: "SALES_REP"
      }
    });
    await prisma.workspaceMember.create({
      data: {
        workspaceId: actor.workspace.id,
        userId: other.id,
        role: "SALES_REP",
        status: "ACTIVE"
      }
    });
    await intake(actor, { ...body(), ownerId: other.id }).expect(403);
    const first = (await intake(actor, body()).expect(201)).body as LeadDto;
    await prisma.lead.update({ where: { id: first.id }, data: { ownerId: other.id } });
    await intake(actor, {
      ...body(),
      company: { id: first.companyId },
      contact: { id: first.contactId }
    }).expect(403);
    expect(await prisma.lead.count({ where: { workspaceId: actor.workspace.id } })).toBe(1);
  });

  it("requires authentication and usable contact details", async () => {
    await request(app).post("/api/leads/intake").send(body()).expect(401);
    const actor = await identity("validation");
    await intake(actor, { ...body(), contact: { firstName: "Client", lastName: "Person" } }).expect(
      400
    );
    expect(await prisma.company.count({ where: { workspaceId: actor.workspace.id } })).toBe(0);
  });

  it("honors read-only workspace membership even for a globally administrative user", async () => {
    const actor = await identity("viewer");
    await prisma.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId: actor.workspace.id, userId: actor.user.id } },
      data: { role: "VIEWER" }
    });
    await intake(actor, body()).expect(403);
    expect(await prisma.company.count({ where: { workspaceId: actor.workspace.id } })).toBe(0);
  });

  it("does not copy another workspace's private stage labels during initialization", async () => {
    const first = await identity("private-stages");
    const one = (await intake(first, body()).expect(201)).body as LeadDto;
    await prisma.pipelineStage.update({
      where: { id: one.stageId },
      data: { label: "Confidential sales process" }
    });
    const second = await identity("standard-stages");
    const two = (await intake(second, body()).expect(201)).body as LeadDto;
    expect(two.stage.label).toBe("New");
  });
});
