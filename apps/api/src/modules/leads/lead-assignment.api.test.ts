import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import request from "supertest";
import type {
  AuthResponse,
  InternalNotificationDto,
  LeadDto,
  SalesActionDashboardDto
} from "@shilabs/shared-types";
import { createApp } from "../../app.js";
import { prisma } from "../../shared/prisma.js";
import { hashPassword } from "../auth/auth.service.js";
import { completeHumanAction, stopAi } from "./lead-automation-ownership.service.js";

const app = createApp();
const marker = `assignment-${randomUUID()}`;
async function identity(
  label: string,
  workspaceId?: string,
  role: "ADMIN" | "SALES_REP" | "VIEWER" = "ADMIN"
) {
  const workspace = workspaceId
    ? await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } })
    : await prisma.workspace.create({
        data: { name: `${marker}-${label}`, slug: `${marker}-${label}` }
      });
  const user = await prisma.user.create({
    data: {
      email: `${marker}-${label}@example.local`,
      firstName: label,
      lastName: "Owner",
      passwordHash: await hashPassword("AssignmentTest123!"),
      role: role === "VIEWER" ? "SALES_REP" : role,
      status: "ACTIVE"
    }
  });
  await prisma.workspaceMember.create({
    data: { workspaceId: workspace.id, userId: user.id, role, status: "ACTIVE" }
  });
  const response = await request(app)
    .post("/api/auth/login")
    .send({ email: user.email, password: "AssignmentTest123!" })
    .expect(200);
  return { workspace, user, token: (response.body as AuthResponse).accessToken };
}
type Identity = Awaited<ReturnType<typeof identity>>;
function api(actor: Identity, method: "get" | "post" | "patch", path: string) {
  const agent = request(app);
  return agent[method](path)
    .set("Authorization", `Bearer ${actor.token}`)
    .set("x-workspace-id", actor.workspace.id);
}
function submission(ownerId?: string) {
  return {
    idempotencyKey: randomUUID(),
    company: { name: `${marker}-${randomUUID()}` },
    contact: { firstName: "Client", lastName: "Person", email: `${randomUUID()}@example.local` },
    source: "Website",
    requirement: "CRM implementation",
    currency: "INR",
    ownerId
  };
}
async function intake(actor: Identity, ownerId?: string) {
  return (await api(actor, "post", "/api/leads/intake").send(submission(ownerId)).expect(201))
    .body as LeadDto;
}
async function alerts(actor: Identity, leadId: string) {
  return (await api(actor, "get", `/api/notifications?leadId=${leadId}`).expect(200))
    .body as InternalNotificationDto[];
}
describe("lead owner handoff", () => {
  afterAll(async () => {
    const spaces = await prisma.workspace.findMany({
      where: { slug: { startsWith: marker } },
      select: { id: true }
    });
    const ids = spaces.map((space) => space.id);
    await prisma.internalNotification.deleteMany({ where: { workspaceId: { in: ids } } });
    await prisma.domainEventOutbox.deleteMany({ where: { workspaceId: { in: ids } } });
    await prisma.task.deleteMany({ where: { workspaceId: { in: ids } } });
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
      where: { userId: { in: users.map((user) => user.id) } }
    });
    await prisma.workspaceMember.deleteMany({ where: { workspaceId: { in: ids } } });
    await prisma.workspace.deleteMany({ where: { id: { in: ids } } });
    await prisma.user.deleteMany({ where: { id: { in: users.map((user) => user.id) } } });
    await prisma.$disconnect();
  });
  it("creates one owner alert for concurrent intake retries and shows it as a general dashboard alert", async () => {
    const actor = await identity("create"),
      owner = await identity("rep", actor.workspace.id, "SALES_REP"),
      other = await identity("other", actor.workspace.id, "SALES_REP");
    const body = submission(owner.user.id);
    const responses = await Promise.all([
      api(actor, "post", "/api/leads/intake").send(body).expect(201),
      api(actor, "post", "/api/leads/intake").send(body).expect(201)
    ]);
    const lead = responses[0].body as LeadDto;
    expect(await prisma.internalNotification.count({ where: { leadId: lead.id } })).toBe(1);
    expect((await alerts(owner, lead.id))[0]).toMatchObject({
      type: "LEAD_ASSIGNMENT",
      title: "New lead needs your response",
      assignedToUserId: owner.user.id
    });
    expect(await alerts(other, lead.id)).toHaveLength(0);
    const dashboard = (await api(owner, "get", "/api/action-dashboard").expect(200))
      .body as SalesActionDashboardDto;
    expect(
      dashboard.negotiationAndTakeoverAlerts.find((item) => item.leadId === lead.id)
    ).toMatchObject({ type: "INTERNAL_ALERT", title: "New lead needs your response" });
    expect(lead.automationOwnershipState).toBe("HUMAN_ACTIVE");
    expect(await prisma.followUpSequence.count({ where: { leadId: lead.id } })).toBe(0);
  });
  it("moves the current alert and next-action task to a new owner without duplicate alerts on retries", async () => {
    const actor = await identity("reassign"),
      owner = await identity("next", actor.workspace.id, "SALES_REP");
    const lead = await intake(actor);
    const alert = (await alerts(actor, lead.id))[0];
    if (!alert) throw new Error("Missing alert");
    await api(actor, "patch", `/api/notifications/${alert.id}/acknowledge`).send({}).expect(200);
    await Promise.all([
      api(actor, "patch", `/api/leads/${lead.id}/assign`)
        .send({ ownerId: owner.user.id })
        .expect(200),
      api(actor, "patch", `/api/leads/${lead.id}/assign`)
        .send({ ownerId: owner.user.id })
        .expect(200)
    ]);
    const result = await alerts(owner, lead.id);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      id: alert.id,
      title: "Lead assigned to you",
      status: "UNREAD",
      assignedToUserId: owner.user.id
    });
    expect(
      await prisma.task.findFirst({ where: { leadId: lead.id, isNextAction: true } })
    ).toMatchObject({ assignedToUserId: owner.user.id });
    expect(
      await prisma.auditEvent.count({
        where: { entityId: alert.id, action: "LEAD_ASSIGNMENT_ALERTED" }
      })
    ).toBe(2);
  });
  it("rejects foreign-workspace mutations, foreign owners, inactive members, and viewers without persisting changes", async () => {
    const actor = await identity("security"),
      foreign = await identity("foreign"),
      viewer = await identity("viewer", actor.workspace.id, "VIEWER"),
      member = await identity("inactive", actor.workspace.id, "SALES_REP");
    const lead = await intake(actor),
      foreignLead = await intake(foreign);
    await api(actor, "patch", `/api/leads/${foreignLead.id}/assign`)
      .send({ ownerId: actor.user.id })
      .expect(403);
    for (const ownerId of [foreign.user.id, viewer.user.id])
      await api(actor, "patch", `/api/leads/${lead.id}/assign`).send({ ownerId }).expect(422);
    await prisma.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId: actor.workspace.id, userId: member.user.id } },
      data: { status: "SUSPENDED" }
    });
    await api(actor, "patch", `/api/leads/${lead.id}/assign`)
      .send({ ownerId: member.user.id })
      .expect(422);
    await api(viewer, "patch", `/api/leads/${lead.id}/assign`)
      .send({ ownerId: viewer.user.id })
      .expect(403);
    await api(actor, "post", "/api/leads/intake").send(submission(foreign.user.id)).expect(422);
    await api(actor, "post", "/api/leads")
      .send({
        companyId: lead.companyId,
        contactId: lead.contactId,
        source: "Referral",
        ownerId: foreign.user.id
      })
      .expect(422);
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } })).ownerId).toBe(
      actor.user.id
    );
    expect(
      (await prisma.task.findFirstOrThrow({ where: { leadId: lead.id, isNextAction: true } }))
        .assignedToUserId
    ).toBe(actor.user.id);
  });
  it("acknowledging an alert does not complete the task or activate AI; substantive human completion resolves the alert", async () => {
    const actor = await identity("ack");
    const lead = await intake(actor);
    const alert = (await alerts(actor, lead.id))[0];
    if (!alert) throw new Error("Missing alert");
    await api(actor, "patch", `/api/notifications/${alert.id}/acknowledge`).send({}).expect(200);
    expect(
      (await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } })).automationOwnershipState
    ).toBe("HUMAN_ACTIVE");
    expect(
      (await prisma.task.findFirstOrThrow({ where: { leadId: lead.id, isNextAction: true } }))
        .status
    ).toBe("OPEN");
    await api(actor, "patch", `/api/leads/${lead.id}/assign`).send({ ownerId: null }).expect(200);
    expect((await alerts(actor, lead.id))[0]).toMatchObject({
      title: "Lead needs an owner",
      status: "ATTENTION_REQUIRED"
    });
    await api(actor, "patch", `/api/leads/${lead.id}/assign`)
      .send({ ownerId: actor.user.id })
      .expect(200);
    await completeHumanAction({
      leadId: lead.id,
      actorType: "USER",
      actorId: actor.user.id,
      sourceType: "CONVERSATION",
      reason: "HUMAN_REPLY_SENT"
    });
    expect((await alerts(actor, lead.id))[0]?.status).toBe("ACKNOWLEDGED");
  });
  it("resolves obsolete assignment alerts when a lead closes", async () => {
    const actor = await identity("terminal");
    const owner = await identity("terminal-next", actor.workspace.id, "SALES_REP");
    const lead = await intake(actor);
    await prisma.lead.update({ where: { id: lead.id }, data: { status: "WON" } });
    await stopAi({
      leadId: lead.id,
      actorType: "USER",
      actorId: actor.user.id,
      sourceType: "LEAD",
      reason: "LEAD_WON"
    });
    expect((await alerts(actor, lead.id))[0]?.status).toBe("ACKNOWLEDGED");
    await api(actor, "patch", `/api/leads/${lead.id}/assign`)
      .send({ ownerId: owner.user.id })
      .expect(200);
    expect((await alerts(actor, lead.id))[0]?.status).toBe("ACKNOWLEDGED");
    expect(
      (await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } })).automationOwnershipState
    ).toBe("AI_STOPPED");
  });
  it("alerts the owner for existing-company lead creation and leaves completed tasks alone on unchanged assignment", async () => {
    const actor = await identity("legacy");
    const first = await intake(actor);
    const created = (
      await api(actor, "post", "/api/leads")
        .send({
          companyId: first.companyId,
          contactId: first.contactId,
          source: "Referral",
          nextAction: "Review referral"
        })
        .expect(201)
    ).body as LeadDto;
    expect((await alerts(actor, created.id))[0]).toMatchObject({
      type: "LEAD_ASSIGNMENT",
      assignedToUserId: actor.user.id
    });
    await prisma.task.updateMany({
      where: { leadId: created.id },
      data: { status: "COMPLETED", completedAt: new Date() }
    });
    await api(actor, "patch", `/api/leads/${created.id}/assign`)
      .send({ ownerId: actor.user.id })
      .expect(200);
    expect((await prisma.task.findFirstOrThrow({ where: { leadId: created.id } })).status).toBe(
      "COMPLETED"
    );
    expect(await prisma.internalNotification.count({ where: { leadId: created.id } })).toBe(1);
  });
});
