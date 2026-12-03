import { afterEach, describe, expect, it, vi } from "vitest";
import {
  captureHostedMailpit,
  getHostedMailpitConfig,
  verifyHostedMailpit
} from "./mailpit-http.js";

const env = {
  MAILPIT_ALLOW_HOSTED_CAPTURE: "true",
  MAILPIT_HTTP_URL: "https://mailpit.example.test",
  MAILPIT_HTTP_USERNAME: "capture",
  MAILPIT_HTTP_PASSWORD: "test-only-long-password"
};
function config() {
  const result = getHostedMailpitConfig(env);
  if (!result) throw new Error("Missing test configuration");
  return result;
}
afterEach(() => vi.unstubAllGlobals());

describe("authenticated hosted Mailpit capture", () => {
  it("keeps existing local HTTP inbox settings out of the SMTP transport", () => {
    expect(getHostedMailpitConfig({ MAILPIT_HTTP_URL: "http://localhost:8025" })).toBeUndefined();
  });

  it.each([
    "http://inbox.example.test",
    "https://user:secret@inbox.example.test",
    "https://inbox.example.test/path",
    "https://inbox.example.test/?query=1"
  ])("rejects unsafe origin %s", (url) => {
    expect(getHostedMailpitConfig({ ...env, MAILPIT_HTTP_URL: url })?.missing).toContain(
      "MAILPIT_HTTP_URL must be an HTTPS origin"
    );
  });

  it("requires strong authentication", () => {
    expect(
      getHostedMailpitConfig({ ...env, MAILPIT_HTTP_USERNAME: "", MAILPIT_HTTP_PASSWORD: "short" })
        ?.missing
    ).toEqual(
      expect.arrayContaining(["MAILPIT_HTTP_USERNAME", "MAILPIT_HTTP_PASSWORD_MIN_LENGTH"])
    );
  });

  it("captures content, attachments and threading only after a real server identifier", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ ID: "captured-message-id" })));
    vi.stubGlobal("fetch", fetchMock);
    const id = await captureHostedMailpit(config(), {
      from: "sales@example.test",
      to: "client@example.test",
      subject: "Discovery",
      textBody: "Text",
      htmlBody: "<p>Text</p>",
      idempotencyKey: "capture-key",
      inReplyTo: "<thread@example.test>",
      attachments: [
        { fileName: "scope.txt", contentType: "text/plain", content: Buffer.from("Scope") }
      ]
    });
    expect(id).toBe("captured-message-id");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://mailpit.example.test/api/v1/send");
    expect(init.redirect).toBe("error");
    expect(JSON.parse(typeof init.body === "string" ? init.body : "{}")).toMatchObject({
      To: [{ Email: "client@example.test" }],
      Headers: {
        "X-Shilabs-Idempotency-Key": "capture-key",
        "In-Reply-To": "<thread@example.test>"
      },
      Attachments: [{ Filename: "scope.txt", Content: Buffer.from("Scope").toString("base64") }]
    });
  });

  it("does not claim success for an empty provider response", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("{}")));
    await expect(
      captureHostedMailpit(config(), {
        from: "sales@example.test",
        to: "client@example.test",
        subject: "Test",
        idempotencyKey: "key"
      })
    ).rejects.toThrow("no message identifier");
  });

  it("verifies a real authenticated inbox and does not echo provider errors or credentials", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ messages: [] })))
      .mockResolvedValueOnce(new Response(env.MAILPIT_HTTP_PASSWORD, { status: 401 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(verifyHostedMailpit(config())).resolves.toBeUndefined();
    await expect(verifyHostedMailpit(config())).rejects.toThrow(
      "Mailpit capture request failed (401)"
    );
  });
});
