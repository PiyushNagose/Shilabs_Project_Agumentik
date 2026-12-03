import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID, createHmac } from "node:crypto";
import { expect, it, vi } from "vitest";
import type { AuthResponse, LeadDto } from "@shilabs/shared-types";
import { prisma } from "../shared/prisma.js";
import { hashPassword } from "../modules/auth/auth.service.js";
import { ingestSesInboundEmail } from "../modules/email/email.service.js";
import { ingestMetaWhatsAppWebhook } from "../modules/messaging/messaging.service.js";

it.skipIf(process.env.RUN_INTAKE_BROWSER_TESTS !== "true")(
  "creates connected leads through the actual desktop and mobile form",
  async () => {
    const marker = `intake-browser-${randomUUID()}`;
    const probe = createServer().listen(0, "127.0.0.1");
    await once(probe, "listening");
    const address = probe.address();
    if (!address || typeof address === "string") throw new Error("No temporary web port");
    const port = address.port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    const webUrl = `http://127.0.0.1:${String(port)}`;
    vi.stubEnv("WEB_ORIGIN", webUrl);
    vi.stubEnv("LEAD_ACK_ON_CREATE", "false");
    vi.stubEnv("AI_AUTOSTART_ON_LEAD_CREATE", "false");
    vi.stubEnv("AI_PROVIDER", "");
    const { createApp } = await import("../app.js");
    const { installRealtimeWebSocketServer } =
      await import("../modules/realtime/realtime.service.js");
    const { chromium, expect: browserExpect } = await import("@playwright/test");
    let api: Server | undefined;
    let vite: ChildProcess | undefined;
    let closeRealtime: (() => Promise<void>) | undefined;
    const browser = await chromium.launch();
    const outputDir = await mkdtemp(path.join(tmpdir(), "shilabs-intake-browser-"));
    const workspace = await prisma.workspace.create({ data: { slug: marker, name: marker } });
    const user = await prisma.user.create({
      data: {
        email: `${marker}@example.local`,
        passwordHash: await hashPassword("BrowserIntake123!"),
        firstName: "Intake",
        lastName: "Owner",
        role: "ADMIN",
        status: "ACTIVE"
      }
    });
    try {
      vi.stubEnv("WHATSAPP_INBOUND_ROUTES", JSON.stringify({ "meta:123456789": workspace.id }));
      vi.stubEnv("AWS_SES_INBOUND_ROUTES", JSON.stringify({ "review@example.com": workspace.id }));
      await prisma.workspaceMember.create({
        data: { workspaceId: workspace.id, userId: user.id, role: "ADMIN", status: "ACTIVE" }
      });
      api = createApp().listen(0, "127.0.0.1");
      await once(api, "listening");
      closeRealtime = installRealtimeWebSocketServer(api);
      const apiAddress = api.address();
      if (!apiAddress || typeof apiAddress === "string") throw new Error("No temporary API port");
      const apiUrl = `http://127.0.0.1:${String(apiAddress.port)}`;
      vite = spawn(
        process.execPath,
        [
          path.join(process.cwd(), "node_modules/vite/bin/vite.js"),
          "--host",
          "127.0.0.1",
          "--port",
          String(port),
          "--strictPort"
        ],
        {
          cwd: path.join(process.cwd(), "apps/web"),
          env: { ...process.env, VITE_API_BASE_URL: apiUrl },
          windowsHide: true,
          stdio: "ignore"
        }
      );
      let ready = false;
      for (let attempt = 0; attempt < 120; attempt += 1) {
        ready = await fetch(webUrl).then(
          (response) => response.ok,
          () => false
        );
        if (ready || vite.exitCode !== null) break;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      expect(ready).toBe(true);
      const response = await fetch(`${apiUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: user.email, password: "BrowserIntake123!" })
      });
      expect(response.status).toBe(200);
      const auth = (await response.json()) as AuthResponse;
      for (const [name, viewport] of [
        ["Desktop", { width: 1440, height: 960 }],
        ["Mobile", { width: 390, height: 844 }]
      ] as const) {
        const phone = name === "Desktop" ? "+919876540341" : "+919876540342";
        const waBody = {
          entry: [
            {
              changes: [
                {
                  value: {
                    metadata: { phone_number_id: "123456789" },
                    messages: [
                      {
                        id: `${marker}-wa-${name}`,
                        from: phone.slice(1),
                        timestamp: String(Math.floor(Date.now() / 1000)),
                        type: "text",
                        text: { body: "Please call me about our WhatsApp CRM inquiry." }
                      }
                    ]
                  }
                }
              ]
            }
          ]
        };
        const waRaw = JSON.stringify(waBody);
        await ingestMetaWhatsAppWebhook({
          body: waBody,
          rawBody: waRaw,
          signature: `sha256=${createHmac("sha256", "browser-wa-secret").update(waRaw).digest("hex")}`,
          env: {
            MESSAGING_PROVIDER: "meta_whatsapp",
            WHATSAPP_ACCESS_TOKEN: "test-only",
            WHATSAPP_PHONE_NUMBER_ID: "123456789",
            WHATSAPP_WEBHOOK_VERIFY_TOKEN: "test-only",
            WHATSAPP_APP_SECRET: "browser-wa-secret",
            WHATSAPP_INBOUND_ROUTES: process.env.WHATSAPP_INBOUND_ROUTES
          }
        });
        const body = {
          notificationType: "Received",
          mail: {
            messageId: `${marker}-${name}`,
            source: `${name.toLowerCase()}@example.local`,
            destination: ["review@example.com"],
            timestamp: new Date().toISOString(),
            commonHeaders: {
              from: [`${name.toLowerCase()}@example.local`],
              to: ["review@example.com"],
              subject: `${name} CRM inquiry`
            }
          },
          textBody: "Please help us arrange a CRM discovery call."
        };
        const rawBody = JSON.stringify(body);
        const timestamp = String(Date.now());
        const incoming = await ingestSesInboundEmail({
          body,
          rawBody,
          headers: {
            timestamp,
            signature: `sha256=${createHmac("sha256", "browser-test-secret").update(`${timestamp}.${rawBody}`).digest("hex")}`
          },
          env: {
            AWS_SES_REGION: "us-east-1",
            AWS_SES_FROM_EMAIL: "sales@example.com",
            AWS_SES_ACCESS_KEY_ID: "test-only",
            AWS_SES_SECRET_ACCESS_KEY: "test-only",
            AWS_SES_WEBHOOK_SECRET: "browser-test-secret",
            AWS_SES_USE_DEFAULT_CREDENTIAL_CHAIN: "false",
            AWS_SES_INBOUND_ROUTES: process.env.AWS_SES_INBOUND_ROUTES
          }
        });
        const context = await browser.newContext({ viewport });
        await context.addInitScript((value) => {
          localStorage.setItem("shilabs.accessToken", value.accessToken);
          localStorage.setItem("shilabs.user", JSON.stringify(value.user));
        }, auth);
        const page = await context.newPage();
        const dashboardContext = await browser.newContext({ viewport, reducedMotion: "reduce" });
        await dashboardContext.addInitScript((value) => {
          localStorage.setItem("shilabs.accessToken", value.accessToken);
          localStorage.setItem("shilabs.user", JSON.stringify(value.user));
        }, auth);
        const dashboardObserver = await dashboardContext.newPage();
        const dashboardConnected = dashboardObserver.waitForEvent("websocket");
        await dashboardObserver.goto(`${webUrl}/dashboard`);
        await dashboardConnected;
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        await page.goto(`${webUrl}/crm`);
        await page.getByRole("button", { name: "New lead", exact: true }).click();
        for (const [label, value] of [
          ["Company name", `${marker}-${name}`],
          ["First name", "Intake"],
          ["Last name", name],
          ["Email", `${name.toLowerCase()}@example.local`],
          ["Phone", phone]
        ] as const) {
          await page.getByLabel(label, { exact: true }).fill(value);
        }
        await page.screenshot({ path: path.join(outputDir, `${name}-form.png`), fullPage: true });
        const saved = page.waitForResponse(
          (value) =>
            value.url().endsWith("/api/leads/intake") && value.request().method() === "POST"
        );
        await page.getByRole("button", { name: "Create lead", exact: true }).click();
        const savedResponse = await saved;
        expect(savedResponse.status()).toBe(201);
        const lead = (await savedResponse.json()) as LeadDto;
        await page.waitForURL(`**/crm/leads/${lead.id}**`);
        await browserExpect(
          page.getByText(`Intake ${name}`, { exact: true }).first()
        ).toBeVisible();
        await page.reload();
        await browserExpect(
          page.getByText(`Intake ${name}`, { exact: true }).first()
        ).toBeVisible();
        expect(lead.ownerId).toBe(user.id);
        expect(lead.automationOwnershipState).toBe("HUMAN_ACTIVE");
        expect(await prisma.task.count({ where: { leadId: lead.id } })).toBe(1);
        expect(await prisma.leadIntakeReceipt.count({ where: { leadId: lead.id } })).toBe(1);
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)
        ).toBe(true);
        expect(errors).toEqual([]);
        await page.screenshot({ path: path.join(outputDir, `${name}-saved.png`), fullPage: true });
        const ownerAlert = dashboardObserver
          .locator(".dashboard-action-card")
          .filter({ hasText: `Intake ${name}` })
          .filter({ hasText: "New lead needs your response" })
          .first();
        await browserExpect(ownerAlert).toBeVisible();
        await dashboardObserver.reload();
        await browserExpect(ownerAlert).toBeVisible();
        await ownerAlert.scrollIntoViewIfNeeded();
        await dashboardObserver.screenshot({
          path: path.join(outputDir, `${name}-owner-alert.png`),
          animations: "disabled",
          fullPage: false
        });
        await page.goto(`${webUrl}/dashboard`);
        const mainAlert = page
          .locator(".dashboard-action-card")
          .filter({ hasText: `Intake ${name}` })
          .filter({ hasText: "New lead needs your response" })
          .first();
        await mainAlert.getByRole("button", { name: "Acknowledge", exact: true }).click();
        await browserExpect(ownerAlert).toHaveCount(0);
        expect(
          (await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } })).automationOwnershipState
        ).toBe("HUMAN_ACTIVE");
        expect(
          (await prisma.task.findFirstOrThrow({ where: { leadId: lead.id, isNextAction: true } }))
            .status
        ).toBe("OPEN");
        await dashboardContext.close();
        await page.goto(`${webUrl}/operations`);
        const observerContext = await browser.newContext({ viewport });
        await observerContext.addInitScript((value) => {
          localStorage.setItem("shilabs.accessToken", value.accessToken);
          localStorage.setItem("shilabs.user", JSON.stringify(value.user));
        }, auth);
        const observer = await observerContext.newPage();
        const connected = observer.waitForEvent("websocket");
        await observer.goto(`${webUrl}/operations`);
        await connected;
        const observerRow = observer
          .locator(".inbound-review-row")
          .filter({ hasText: `${name.toLowerCase()}@example.local` });
        await browserExpect(observerRow).toHaveCount(1, { timeout: 20000 });
        const row = page
          .locator(".inbound-review-row")
          .filter({ hasText: `${name.toLowerCase()}@example.local` });
        await row.getByRole("button", { name: "Review", exact: true }).click();
        await page.locator(".inbound-review-detail .themed-select-trigger").click();
        await page
          .getByRole("listbox", { name: "Matching lead" })
          .getByRole("option", { name: new RegExp(`Intake ${name} /`) })
          .click();
        await page.screenshot({
          path: path.join(outputDir, `${name}-review.png`),
          fullPage: false
        });
        await page.getByRole("button", { name: "Link to lead", exact: true }).click();
        await browserExpect(page.getByRole("dialog")).toHaveCount(0);
        await browserExpect(row).toHaveCount(0);
        await browserExpect(observerRow).toHaveCount(0);
        expect(
          (await prisma.inboundEmail.findUniqueOrThrow({ where: { id: incoming.inboundEmail.id } }))
            .status
        ).toBe("PROCESSED");
        expect(
          (await prisma.lead.findUniqueOrThrow({ where: { id: lead.id } })).automationOwnershipState
        ).toBe("HUMAN_REQUIRED");
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)
        ).toBe(true);
        expect(errors).toEqual([]);
        await page.screenshot({ path: path.join(outputDir, `${name}-linked.png`), fullPage: true });
        const waSection = page.getByRole("region", {
          name: "Incoming WhatsApp review",
          exact: true
        });
        await waSection.getByRole("button", { name: "Review", exact: true }).click();
        await page.locator(".inbound-review-detail .themed-select-trigger").click();
        await page
          .getByRole("listbox", { name: "Matching lead" })
          .getByRole("option", { name: new RegExp(`Intake ${name} /`) })
          .click();
        await page.screenshot({
          path: path.join(outputDir, `${name}-whatsapp-review.png`),
          fullPage: false
        });
        await page.getByRole("button", { name: "Link to lead", exact: true }).click();
        await browserExpect(page.getByRole("dialog")).toHaveCount(0);
        await browserExpect(waSection.locator(".inbound-review-row")).toHaveCount(0);
        await browserExpect(
          observer
            .getByRole("region", { name: "Incoming WhatsApp review", exact: true })
            .locator(".inbound-review-row")
        ).toHaveCount(0);
        await observerContext.close();
        await page.goto(`${webUrl}/crm/leads/${lead.id}?tab=Conversation`);
        await page.getByRole("button", { name: /^WhatsApp \d/u }).click();
        await browserExpect(
          page.getByText("Please call me about our WhatsApp CRM inquiry.", { exact: true }).first()
        ).toBeVisible();
        await page.reload();
        await page.getByRole("button", { name: /^WhatsApp \d/u }).click();
        await browserExpect(
          page.getByText("Please call me about our WhatsApp CRM inquiry.", { exact: true }).first()
        ).toBeVisible();
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)
        ).toBe(true);
        expect(errors).toEqual([]);
        await page
          .getByText("Please call me about our WhatsApp CRM inquiry.", { exact: true })
          .first()
          .scrollIntoViewIfNeeded();
        await page.screenshot({
          path: path.join(outputDir, `${name}-whatsapp-conversation.png`),
          fullPage: false
        });
        await context.close();
      }
      console.info("Intake browser screenshots", outputDir);
    } finally {
      await browser.close();
      await closeRealtime?.();
      const server = api;
      if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
      if (vite?.pid && vite.exitCode === null) {
        const exited = once(vite, "exit");
        if (process.platform === "win32") {
          const killer = spawn("taskkill", ["/PID", String(vite.pid), "/T", "/F"], {
            windowsHide: true,
            stdio: "ignore"
          });
          await once(killer, "exit");
        } else vite.kill("SIGTERM");
        await exited;
      }
      await prisma.emailProviderEvent.deleteMany({
        where: { providerMessageId: { startsWith: marker } }
      });
      await prisma.inboundEmail.deleteMany({
        where: {
          OR: [
            { providerMessageId: { startsWith: marker } },
            { lead: { workspaceId: workspace.id } }
          ]
        }
      });
      await prisma.replyProcessingRun.deleteMany({
        where: { lead: { workspaceId: workspace.id } }
      });
      await prisma.whatsAppProviderEvent.deleteMany({
        where: { providerMessageId: { startsWith: marker } }
      });
      await prisma.internalNotification.deleteMany({ where: { workspaceId: workspace.id } });
      await prisma.domainEventOutbox.deleteMany({ where: { workspaceId: workspace.id } });
      await prisma.message.deleteMany({
        where: { conversation: { lead: { workspaceId: workspace.id } } }
      });
      await prisma.conversation.deleteMany({ where: { lead: { workspaceId: workspace.id } } });
      await prisma.activity.deleteMany({ where: { workspaceId: workspace.id } });
      await prisma.auditEvent.deleteMany({ where: { workspaceId: workspace.id } });
      await prisma.lead.deleteMany({ where: { workspaceId: workspace.id } });
      await prisma.contact.deleteMany({ where: { workspaceId: workspace.id } });
      await prisma.company.deleteMany({ where: { workspaceId: workspace.id } });
      await prisma.pipelineStage.deleteMany({ where: { workspaceId: workspace.id } });
      await prisma.pipeline.deleteMany({ where: { workspaceId: workspace.id } });
      await prisma.authSession.deleteMany({ where: { userId: user.id } });
      await prisma.workspaceMember.deleteMany({ where: { workspaceId: workspace.id } });
      await prisma.workspace.delete({ where: { id: workspace.id } });
      await prisma.user.delete({ where: { id: user.id } });
      await prisma.$disconnect();
      vi.unstubAllEnvs();
    }
  },
  180000
);
