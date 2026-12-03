import { describe, expect, it } from "vitest";
import { inboundEmailRoutes, routeInboundEmail } from "./email-inbound-routing.js";

describe("SES envelope routing", () => {
  it("leaves existing known-thread handling unchanged without a routing map", () => {
    expect(routeInboundEmail(["sales@example.com"], {})).toEqual({ blocked: false });
  });
  it("normalizes addresses and rejects multi-workspace or unmapped recipients", () => {
    const env = {
      AWS_SES_INBOUND_ROUTES: JSON.stringify({
        "Sales@example.com": "first",
        "other@example.com": "second"
      })
    };
    expect(routeInboundEmail(["SALES@example.com"], env)).toEqual({
      workspaceId: "first",
      blocked: false
    });
    expect(routeInboundEmail(["sales@example.com", "other@example.com"], env)).toEqual({
      blocked: true
    });
    expect(routeInboundEmail(["unknown@example.com"], env)).toEqual({ blocked: true });
  });
  it("fails safely on invalid or case-ambiguous configuration", () => {
    for (const value of [
      "broken",
      "[]",
      '{"invalid":"first"}',
      '{"sales@example.com":"a","Sales@example.com":"b"}'
    ]) {
      expect(() => inboundEmailRoutes({ AWS_SES_INBOUND_ROUTES: value })).toThrow(
        "Incoming email routing needs attention."
      );
    }
  });
});
