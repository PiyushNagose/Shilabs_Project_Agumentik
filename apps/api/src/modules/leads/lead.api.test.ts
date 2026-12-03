import { randomUUID } from "node:crypto";
import { vi } from "vitest";
import request from "supertest";
import { UserRole, UserStatus, WorkspaceRole } from "@prisma/client";
import type {
  AuthResponse,
  CompanyDto,
  ContactDto,
  LeadDto,
  PaginatedResponse
} from "@shilabs/shared-types";
import { createApp } from "../../app.js";
import { prisma } from "../../shared/prisma.js";
import { hashPassword } from "../auth/auth.service.js";

const app = createApp();
const adminEmail = "leads-api-admin@example.local";
const managerEmail = "leads-api-manager@example.local";
const repEmail = "leads-api-rep@example.local";
const otherRepEmail = "leads-api-other-rep@example.local";
const companyNamePrefix = "M4 Lead Company";

async function login(email: string): Promise<string> {
  const response = await request(app)
    .post("/api/auth/login")
    .send({ email, password: "CorrectHorse123!" })
    .expect(200);
  const body = response.body as unknown as AuthResponse;
  return body.accessToken;
}

async function createIdentity(
  token: string,
  contactOverrides: Partial<Record<string, unknown>> = {}
): Promise<{ company: CompanyDto; contact: ContactDto }> {
  const uniqueSlug = `m4-leads-${randomUUID()}`;
  const companyResponse = await request(app)
    .post("/api/companies")
    .set("Authorization", `Bearer ${token}`)
    .send({
      name: `${companyNamePrefix} ${uniqueSlug}`,
      website: `https://${uniqueSlug}.example`
    })
    .expect(201);
  const company = companyResponse.body as unknown as CompanyDto;

  const contactResponse = await request(app)
    .post("/api/contacts")
    .set("Authorization", `Bearer ${token}`)
    .send({
      companyId: company.id,
      firstName: "Lead",
      lastName: "Contact",
      email: `${uniqueSlug}@example.local`,
      ...contactOverrides
    })
    .expect(201);

  return {
    company,
    contact: contactResponse.body as unknown as ContactDto
  };
}

async function createLead(
  token: string,
  overrides: Partial<Record<string, unknown>> = {}
): Promise<LeadDto> {
  const { company, contact } = await createIdentity(token);
  const response = await request(app)
    .post("/api/leads")
    .set("Authorization", `Bearer ${token}`)
    .send({
      companyId: company.id,
      contactId: contact.id,
      source: "website",
      requirement: "Needs a real-estate website",
      serviceInterest: "Web development",
      estimatedValue: "5000",
      currency: "USD",
      nextAction: "Follow up",
      nextActionAt: "2026-09-15T10:00:00.000Z",
      ...overrides
    })
    .expect(201);

  const body = response.body as unknown as LeadDto;
  return body;
}

async function deleteFollowUpsForLeadCompanyPrefix(): Promise<void> {
  const attemptIds = (
    await prisma.followUpAttempt.findMany({
      where: {
        lead: {
          company: {
            name: { startsWith: companyNamePrefix }
          }
        }
      },
      select: { id: true }
    })
  ).map((attempt) => attempt.id);
  await prisma.domainEventOutbox.deleteMany({
    where: {
      aggregateType: "FollowUpAttempt",
      aggregateId: { in: attemptIds }
    }
  });
  await prisma.followUpAttempt.deleteMany({
    where: {
      lead: {
        company: {
          name: { startsWith: companyNamePrefix }
        }
      }
    }
  });
  await prisma.followUpSequence.deleteMany({
    where: {
      lead: {
        company: {
          name: { startsWith: companyNamePrefix }
        }
      }
    }
  });
  await prisma.outboundEmail.deleteMany({
    where: { lead: { company: { name: { startsWith: companyNamePrefix } } } }
  });
}

describe("leads API", () => {
  beforeEach(async () => {
    await prisma.internalNotification.deleteMany({
      where: { lead: { company: { name: { startsWith: companyNamePrefix } } } }
    });
    await prisma.authSession.deleteMany({
      where: {
        user: {
          email: {
            in: [adminEmail, managerEmail, repEmail, otherRepEmail]
          }
        }
      }
    });
    await prisma.auditEvent.deleteMany({
      where: {
        entityType: "Lead"
      }
    });
    await deleteFollowUpsForLeadCompanyPrefix();
    await prisma.message.deleteMany({
      where: {
        conversation: {
          lead: {
            company: {
              name: { startsWith: companyNamePrefix }
            }
          }
        }
      }
    });
    await prisma.conversation.deleteMany({
      where: {
        lead: {
          company: {
            name: { startsWith: companyNamePrefix }
          }
        }
      }
    });
    await prisma.activity.deleteMany({
      where: {
        lead: {
          company: {
            name: { startsWith: companyNamePrefix }
          }
        }
      }
    });
    await prisma.lead.deleteMany({
      where: {
        company: {
          name: { startsWith: companyNamePrefix }
        }
      }
    });
    await prisma.contact.deleteMany({
      where: {
        company: {
          name: { startsWith: companyNamePrefix }
        }
      }
    });
    await prisma.company.deleteMany({
      where: {
        name: { startsWith: companyNamePrefix }
      }
    });
    await prisma.user.deleteMany({
      where: {
        email: {
          in: [adminEmail, managerEmail, repEmail, otherRepEmail]
        }
      }
    });

    const passwordHash = await hashPassword("CorrectHorse123!");
    await prisma.user.createMany({
      data: [
        {
          email: adminEmail,
          passwordHash,
          firstName: "Lead",
          lastName: "Admin",
          role: UserRole.ADMIN,
          status: UserStatus.ACTIVE
        },
        {
          email: managerEmail,
          passwordHash,
          firstName: "Lead",
          lastName: "Manager",
          role: UserRole.SALES_MANAGER,
          status: UserStatus.ACTIVE
        },
        {
          email: repEmail,
          passwordHash,
          firstName: "Lead",
          lastName: "Rep",
          role: UserRole.SALES_REP,
          status: UserStatus.ACTIVE
        },
        {
          email: otherRepEmail,
          passwordHash,
          firstName: "Other",
          lastName: "Rep",
          role: UserRole.SALES_REP,
          status: UserStatus.ACTIVE
        }
      ]
    });
    const workspace = await prisma.workspace.findUniqueOrThrow({ where: { slug: "default" } });
    const users = await prisma.user.findMany({
      where: { email: { in: [adminEmail, managerEmail, repEmail, otherRepEmail] } },
      select: { id: true, email: true }
    });
    const roles = new Map<string, WorkspaceRole>([
      [adminEmail, WorkspaceRole.ADMIN],
      [managerEmail, WorkspaceRole.SALES_MANAGER],
      [repEmail, WorkspaceRole.SALES_REP],
      [otherRepEmail, WorkspaceRole.SALES_REP]
    ]);
    await prisma.workspaceMember.createMany({
      data: users.map((user) => ({
        workspaceId: workspace.id,
        userId: user.id,
        role: roles.get(user.email) ?? WorkspaceRole.SALES_REP,
        status: "ACTIVE"
      }))
    });
  });

  afterAll(async () => {
    await prisma.authSession.deleteMany({
      where: {
        user: {
          email: {
            in: [adminEmail, managerEmail, repEmail, otherRepEmail]
          }
        }
      }
    });
    await prisma.auditEvent.deleteMany({
      where: {
        entityType: "Lead"
      }
    });
    await deleteFollowUpsForLeadCompanyPrefix();
    await prisma.message.deleteMany({
      where: {
        conversation: {
          lead: {
            company: {
              name: { startsWith: companyNamePrefix }
            }
          }
        }
      }
    });
    await prisma.conversation.deleteMany({
      where: {
        lead: {
          company: {
            name: { startsWith: companyNamePrefix }
          }
        }
      }
    });
    await prisma.activity.deleteMany({
      where: {
        lead: {
          company: {
            name: { startsWith: companyNamePrefix }
          }
        }
      }
    });
    await prisma.lead.deleteMany({
      where: {
        company: {
          name: { startsWith: companyNamePrefix }
        }
      }
    });
    await prisma.contact.deleteMany({
      where: {
        company: {
          name: { startsWith: companyNamePrefix }
        }
      }
    });
    await prisma.company.deleteMany({
      where: {
        name: { startsWith: companyNamePrefix }
      }
    });
    await prisma.user.deleteMany({
      where: {
        email: {
          in: [adminEmail, managerEmail, repEmail, otherRepEmail]
        }
      }
    });
    await prisma.$disconnect();
  });

  it("creates a lead linked to company, contact, owner and the NEW stage", async () => {
    const token = await login(adminEmail);
    const admin = await prisma.user.findUniqueOrThrow({ where: { email: adminEmail } });

    const lead = await createLead(token);

    expect(lead.company.name).toContain(companyNamePrefix);
    expect(lead.contact.email).toContain("@example.local");
    expect(lead.ownerId).toBe(admin.id);
    expect(lead.stage.key).toBe("NEW");
    expect(lead.status).toBe("OPEN");

    const audit = await prisma.auditEvent.findFirstOrThrow({
      where: {
        entityType: "Lead",
        entityId: lead.id,
        action: "LEAD_CREATED"
      }
    });
    expect(audit.actorId).toBe(admin.id);
  }, 180000);

  it.each([
    { leadType: "Inbound", source: "website", outbound: false },
    { leadType: " OutBound ", source: "website", outbound: true },
    { leadType: null, source: "Cold outreach", outbound: true },
    { leadType: "New business", source: "cold_outreach", outbound: true },
    { leadType: "INBOUND", source: "Cold outreach", outbound: false }
  ])(
    "acknowledges $leadType from $source with truthful intake wording",
    async ({ leadType, source, outbound }) => {
      vi.stubEnv("LEAD_ACK_ON_CREATE_IN_TEST", "true");
      vi.stubEnv("LEAD_ACK_ON_CREATE", "true");
      vi.stubEnv("EMAIL_PROVIDER", "AWS_SES");
      vi.stubEnv("AWS_SES_REGION", "");
      try {
        const token = await login(adminEmail);
        const lead = await createLead(token, { leadType, source });
        const email = await prisma.outboundEmail.findUniqueOrThrow({
          where: { idempotencyKey: `lead-acknowledgement:${lead.id}` }
        });
        expect(email.subject).toBe(
          outbound ? "Following up on our outreach" : "We received your request"
        );
        expect(email.textBody).toContain(
          outbound ? "review your details" : "received your request"
        );
        if (outbound) {
          expect(email.textBody).not.toMatch(
            /received your (?:request|inquiry)|getting back|your reply/i
          );
        }
        expect(email.status).not.toBe("SENT");
        expect(email.senderType).toBe("SYSTEM");
        expect(lead.automationOwnershipState).toBe("HUMAN_ACTIVE");
        expect(await prisma.followUpSequence.count({ where: { leadId: lead.id } })).toBe(0);
      } finally {
        vi.unstubAllEnvs();
      }
    }
  );

  it("edits manual lead fields without changing pipeline stage", async () => {
    const token = await login(adminEmail);
    const lead = await createLead(token);

    const response = await request(app)
      .patch(`/api/leads/${lead.id}`)
      .set("Authorization", `Bearer ${token}`)
      .send({
        requirement: "Needs SEO-friendly ecommerce website",
        serviceInterest: "Ecommerce",
        nextAction: "Send discovery questions",
        estimatedValue: null
      })
      .expect(200);
    const updated = response.body as unknown as LeadDto;

    expect(updated.requirement).toBe("Needs SEO-friendly ecommerce website");
    expect(updated.serviceInterest).toBe("Ecommerce");
    expect(updated.estimatedValue).toBeNull();
    expect(updated.stageId).toBe(lead.stageId);

    await prisma.auditEvent.findFirstOrThrow({
      where: {
        entityType: "Lead",
        entityId: lead.id,
        action: "LEAD_UPDATED"
      }
    });
  }, 180000);

  it("assigns leads only for admins and managers", async () => {
    const adminToken = await login(adminEmail);
    const repToken = await login(repEmail);
    const lead = await createLead(adminToken);
    const rep = await prisma.user.findUniqueOrThrow({ where: { email: repEmail } });

    await request(app)
      .patch(`/api/leads/${lead.id}/assign`)
      .set("Authorization", `Bearer ${repToken}`)
      .send({ ownerId: rep.id })
      .expect(403);

    const response = await request(app)
      .patch(`/api/leads/${lead.id}/assign`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ ownerId: rep.id })
      .expect(200);
    const assigned = response.body as unknown as LeadDto;

    expect(assigned.ownerId).toBe(rep.id);

    await prisma.auditEvent.findFirstOrThrow({
      where: {
        entityType: "Lead",
        entityId: lead.id,
        action: "LEAD_ASSIGNED"
      }
    });
  }, 180000);

  it("updates lead status and records audit history", async () => {
    const token = await login(adminEmail);
    const lead = await createLead(token);

    const response = await request(app)
      .patch(`/api/leads/${lead.id}/status`)
      .set("Authorization", `Bearer ${token}`)
      .send({ status: "NURTURE" })
      .expect(200);
    const updated = response.body as unknown as LeadDto;

    expect(updated.status).toBe("NURTURE");
    await prisma.auditEvent.findFirstOrThrow({
      where: {
        entityType: "Lead",
        entityId: lead.id,
        action: "LEAD_STATUS_CHANGED"
      }
    });
  }, 180000);

  it("limits sales reps to their assigned leads", async () => {
    const adminToken = await login(adminEmail);
    const repToken = await login(repEmail);
    const rep = await prisma.user.findUniqueOrThrow({ where: { email: repEmail } });
    const otherRep = await prisma.user.findUniqueOrThrow({ where: { email: otherRepEmail } });
    const ownLead = await createLead(adminToken, { ownerId: rep.id });
    const otherLead = await createLead(adminToken, { ownerId: otherRep.id });

    const listResponse = await request(app)
      .get("/api/leads")
      .set("Authorization", `Bearer ${repToken}`)
      .expect(200);
    const page = listResponse.body as unknown as PaginatedResponse<LeadDto>;

    expect(page.items.some((lead) => lead.id === ownLead.id)).toBe(true);
    expect(page.items.some((lead) => lead.id === otherLead.id)).toBe(false);

    await request(app)
      .get(`/api/leads/${otherLead.id}`)
      .set("Authorization", `Bearer ${repToken}`)
      .expect(403);

    await request(app)
      .patch(`/api/leads/${otherLead.id}`)
      .set("Authorization", `Bearer ${repToken}`)
      .send({ requirement: "Trying to edit another rep's lead" })
      .expect(403);
  }, 180000);

  it("supports search, filters, sorting and pagination", async () => {
    const token = await login(adminEmail);
    const rep = await prisma.user.findUniqueOrThrow({ where: { email: repEmail } });
    await createLead(token, {
      source: "website",
      requirement: "Luxury hotel website",
      serviceInterest: "Web development",
      ownerId: rep.id
    });
    await createLead(token, {
      source: "referral",
      requirement: "Mobile app consultation",
      serviceInterest: "Mobile apps"
    });
    const { company, contact } = await createIdentity(token, {
      firstName: "E2E",
      lastName: "Customer02",
      email: "e2e-customer02-search-test@example.local"
    });
    const fullNameLeadResponse = await request(app)
      .post("/api/leads")
      .set("Authorization", `Bearer ${token}`)
      .send({
        companyId: company.id,
        contactId: contact.id,
        source: "zoho-bigin",
        requirement: "AI sales automation",
        serviceInterest: "Sales automation"
      })
      .expect(201);
    const fullNameLead = fullNameLeadResponse.body as unknown as LeadDto;

    const response = await request(app)
      .get("/api/leads")
      .query({
        search: "hotel",
        source: "website",
        ownerId: rep.id,
        page: 1,
        pageSize: 1,
        sort: "createdAt",
        direction: "desc"
      })
      .set("Authorization", `Bearer ${token}`)
      .expect(200);
    const page = response.body as unknown as PaginatedResponse<LeadDto>;

    expect(page.items).toHaveLength(1);
    expect(page.items[0]?.requirement).toBe("Luxury hotel website");
    expect(page.total).toBe(1);
    expect(page.page).toBe(1);
    expect(page.pageSize).toBe(1);

    const fullNameResponse = await request(app)
      .get("/api/leads")
      .query({
        search: "E2E Customer02",
        page: 1,
        pageSize: 10
      })
      .set("Authorization", `Bearer ${token}`)
      .expect(200);
    const fullNamePage = fullNameResponse.body as unknown as PaginatedResponse<LeadDto>;

    expect(fullNamePage.items.some((lead) => lead.id === fullNameLead.id)).toBe(true);
    expect(
      fullNamePage.items.every(
        (lead) => lead.contact.firstName === "E2E" || lead.contact.lastName === "Customer02"
      )
    ).toBe(true);
  }, 180000);

  it("validates lead creation input", async () => {
    const token = await login(adminEmail);

    await request(app)
      .post("/api/leads")
      .set("Authorization", `Bearer ${token}`)
      .send({
        companyId: "",
        contactId: "",
        source: ""
      })
      .expect(400);
  });
});
