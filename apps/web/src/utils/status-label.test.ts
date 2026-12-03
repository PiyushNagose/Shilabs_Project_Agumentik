import { describe, expect, it } from "vitest";
import { statusLabel } from "./status-label.js";

describe("interface status labels", () => {
  it.each([
    ["OPEN", "Open"],
    ["IN_PROGRESS", "In progress"],
    ["DRAFT SAVED", "Draft saved"],
    ["AI_ACTIVE", "AI active"],
    ["WHATSAPP", "WhatsApp"],
    ["NORMAL", "Normal"]
  ])("presents %s consistently as %s", (input, output) => {
    expect(statusLabel(input)).toBe(output);
  });

  it.each([
    "ACME",
    "CRM",
    "DNC",
    "INR",
    "AWS SES",
    "McDonald",
    "Needs your response",
    "Mira Shah",
    "constructor",
    "toString",
    "__proto__"
  ])("preserves names, acronyms, and already readable text: %s", (input) => {
    expect(statusLabel(input)).toBe(input);
  });
});
