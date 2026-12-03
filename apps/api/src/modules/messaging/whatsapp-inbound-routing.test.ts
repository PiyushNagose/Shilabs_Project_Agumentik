import { describe, expect, it } from "vitest";
import {
  normalizeWhatsAppPhone,
  routeWhatsAppInbound,
  whatsappInboundRoutes
} from "./whatsapp-inbound-routing.js";

describe("WhatsApp recipient routing", () => {
  const env = {
    WHATSAPP_INBOUND_ROUTES: JSON.stringify({
      "meta:123": "workspace-a",
      "twilio:+14155238886": "workspace-b"
    })
  };
  it("routes Meta phone IDs and Twilio destination numbers independently", () => {
    expect(routeWhatsAppInbound("META_WHATSAPP", "123", env)).toEqual({
      workspaceId: "workspace-a",
      blocked: false
    });
    expect(routeWhatsAppInbound("TWILIO", "whatsapp:+1 415 523 8886", env)).toEqual({
      workspaceId: "workspace-b",
      blocked: false
    });
  });
  it("blocks unknown and missing recipients when routes are configured", () => {
    expect(routeWhatsAppInbound("META_WHATSAPP", "999", env).blocked).toBe(true);
    expect(routeWhatsAppInbound("TWILIO", undefined, env).blocked).toBe(true);
    expect(
      routeWhatsAppInbound("META_WHATSAPP", "123", { WHATSAPP_INBOUND_ROUTES: "{}" }).workspaceId
    ).toBeUndefined();
  });
  it("fails closed on malformed maps and normalizes only valid phone identities", () => {
    expect(() => whatsappInboundRoutes({ WHATSAPP_INBOUND_ROUTES: "[]" })).toThrow(
      "routing needs attention"
    );
    expect(() =>
      whatsappInboundRoutes({ WHATSAPP_INBOUND_ROUTES: '{"twilio:123":"workspace-a"}' })
    ).toThrow("routing needs attention");
    expect(normalizeWhatsAppPhone("whatsapp:+91 98765-40321")).toBe("+919876540321");
    expect(normalizeWhatsAppPhone("++919876540321")).toBeNull();
    expect(normalizeWhatsAppPhone("invalid")).toBeNull();
  });
});
