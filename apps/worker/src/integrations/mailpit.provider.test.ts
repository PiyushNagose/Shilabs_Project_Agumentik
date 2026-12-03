import { afterEach, describe, expect, it, vi } from "vitest";
import { getWorkerSelectedEmailConfig } from "./email.config.js";
import { WorkerMailpitProvider } from "./mailpit.provider.js";

afterEach(() => vi.unstubAllGlobals());
describe("hosted Mailpit worker transport", () => {
  it("captures scheduled email over authenticated HTTPS without using SMTP", async () => {
    const config = getWorkerSelectedEmailConfig({
      NODE_ENV: "production",
      EMAIL_PROVIDER: "MAILPIT",
      MAILPIT_ALLOW_HOSTED_CAPTURE: "true",
      MAILPIT_HTTP_URL: "https://inbox.example.test",
      MAILPIT_HTTP_USERNAME: "capture",
      MAILPIT_HTTP_PASSWORD: "test-only-long-password"
    });
    expect(config.status).toBe("CONFIGURED");
    if (config.provider !== "MAILPIT") throw new Error("Wrong provider");
    const mock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ID: "worker-capture" })));
    vi.stubGlobal("fetch", mock);
    await expect(
      new WorkerMailpitProvider(config).sendEmail({
        from: "sales@example.test",
        to: "client@example.test",
        subject: "Follow-up",
        textBody: "Test",
        idempotencyKey: "worker-test-key"
      })
    ).resolves.toEqual({ providerMessageId: "worker-capture" });
    expect(mock).toHaveBeenCalledOnce();
  });
});
