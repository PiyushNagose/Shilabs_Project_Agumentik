export interface HostedMailpitConfig {
  url: string;
  username: string;
  password: string;
  timeoutMs: number;
  missing: string[];
}

export function getHostedMailpitConfig(env: NodeJS.ProcessEnv): HostedMailpitConfig | undefined {
  if (env.MAILPIT_ALLOW_HOSTED_CAPTURE !== "true") return undefined;
  const missing: string[] = [];
  const url = env.MAILPIT_HTTP_URL?.trim() ?? "";
  try {
    const parsed = new URL(url);
    if (
      parsed.protocol !== "https:" ||
      parsed.username ||
      parsed.password ||
      parsed.search ||
      parsed.hash ||
      parsed.pathname !== "/"
    )
      throw new Error();
  } catch {
    missing.push("MAILPIT_HTTP_URL must be an HTTPS origin");
  }
  if (env.MAILPIT_ALLOW_HOSTED_CAPTURE !== "true") missing.push("MAILPIT_ALLOW_HOSTED_CAPTURE");
  const username = env.MAILPIT_HTTP_USERNAME?.trim() ?? "";
  const password = env.MAILPIT_HTTP_PASSWORD ?? "";
  if (!username || username.includes(":")) missing.push("MAILPIT_HTTP_USERNAME");
  if (password.length < 16) missing.push("MAILPIT_HTTP_PASSWORD_MIN_LENGTH");
  const timeoutMs = Number(env.MAILPIT_TIMEOUT_MS ?? 90000);
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 120000)
    missing.push("MAILPIT_TIMEOUT_MS");
  return { url: url.replace(/\/$/, ""), username, password, timeoutMs, missing };
}

export interface CapturedEmailInput {
  from: string;
  to: string;
  cc?: string[];
  replyTo?: string | null;
  subject: string;
  textBody?: string | null;
  htmlBody?: string | null;
  idempotencyKey: string;
  threadId?: string | null;
  inReplyTo?: string | null;
  references?: string[];
  attachments?: {
    fileName: string;
    contentType: string;
    content: Uint8Array;
    contentId?: string | null;
  }[];
}

async function mailpitRequest(
  config: HostedMailpitConfig,
  endpoint: string,
  body?: unknown
): Promise<unknown> {
  if (config.missing.length) throw new Error("Hosted Mailpit capture is not configured");
  let response: Response;
  try {
    response = await fetch(config.url + endpoint, {
      method: body ? "POST" : "GET",
      redirect: "error",
      headers: {
        Authorization:
          "Basic " + Buffer.from(config.username + ":" + config.password).toString("base64"),
        ...(body ? { "Content-Type": "application/json" } : {})
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(config.timeoutMs)
    });
  } catch {
    throw new Error("Mailpit capture server could not be reached; check its connection");
  }
  if (!response.ok) throw new Error(`Mailpit capture request failed (${response.status})`);
  try {
    return await response.json();
  } catch {
    throw new Error("Mailpit capture server returned an invalid response");
  }
}

export async function verifyHostedMailpit(config: HostedMailpitConfig): Promise<void> {
  const response = await mailpitRequest(config, "/api/v1/messages?limit=1");
  if (
    !response ||
    typeof response !== "object" ||
    !("messages" in response) ||
    !Array.isArray(response.messages)
  ) {
    throw new Error("Mailpit capture server returned an invalid inbox");
  }
}

export async function captureHostedMailpit(
  config: HostedMailpitConfig,
  input: CapturedEmailInput
): Promise<string> {
  const response = await mailpitRequest(config, "/api/v1/send", {
    From: { Email: input.from },
    To: [{ Email: input.to }],
    Cc: input.cc?.map((Email) => ({ Email })),
    ReplyTo: input.replyTo ? [{ Email: input.replyTo }] : undefined,
    Subject: input.subject,
    Text: input.textBody ?? undefined,
    HTML: input.htmlBody ?? undefined,
    Headers: {
      "X-Shilabs-Idempotency-Key": input.idempotencyKey,
      ...(input.threadId ? { "X-Shilabs-Thread-Id": input.threadId } : {}),
      ...(input.inReplyTo ? { "In-Reply-To": input.inReplyTo } : {}),
      ...(input.references?.length ? { References: input.references.join(" ") } : {})
    },
    Attachments: input.attachments?.map((a) => ({
      Filename: a.fileName,
      ContentType: a.contentType,
      Content: Buffer.from(a.content).toString("base64"),
      ContentID: a.contentId ?? undefined
    })),
    Tags: ["Shilabs test capture"]
  });
  if (
    !response ||
    typeof response !== "object" ||
    !("ID" in response) ||
    typeof response.ID !== "string" ||
    !response.ID.trim()
  ) {
    throw new Error("Mailpit accepted no message identifier");
  }
  return response.ID;
}
