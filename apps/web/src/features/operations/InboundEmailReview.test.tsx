/** @vitest-environment happy-dom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import type { LeadDto } from "@shilabs/shared-types";
import { InboundEmailReview } from "./InboundEmailReview.js";
import { listAllLeads } from "../../services/api-client.js";
import {
  linkInboundReview,
  dismissInboundReview,
  linkWhatsAppReview,
  dismissWhatsAppReview
} from "../../services/api/inbound-review.js";

const { reload, fixture } = vi.hoisted(() => ({
  reload: vi.fn().mockResolvedValue(undefined),
  fixture: { whatsapp: false }
}));
vi.mock("../../hooks/usePersistedResource.js", () => ({
  usePersistedResource: () => ({
    data: fixture.whatsapp
      ? {
          receivingNumbers: ["123456789"],
          total: 1,
          page: 1,
          totalPages: 1,
          pageSize: 20,
          items: [
            {
              id: "incoming-wa",
              fromPhone: "+919876540321",
              textBody: "Please call me about WhatsApp CRM.",
              receivedAt: "2026-10-26T08:00:00Z",
              reason: "No active matching lead"
            }
          ]
        }
      : {
          receivingAddresses: ["sales@example.com"],
          total: 1,
          page: 1,
          totalPages: 1,
          pageSize: 20,
          items: [
            {
              id: "incoming",
              fromEmail: "client@example.com",
              subject: "CRM inquiry",
              textBody: "Please call me about CRM.",
              receivedAt: "2026-10-26T08:00:00Z",
              reason: "No active matching lead"
            }
          ]
        },
    error: null,
    loading: false,
    reload
  })
}));
vi.mock("../../services/api-client.js", async (original) => ({
  ...(await original<typeof import("../../services/api-client.js")>()),
  listAllLeads: vi.fn()
}));
vi.mock("../../services/api/inbound-review.js", () => ({
  listInboundReview: vi.fn(),
  linkInboundReview: vi.fn().mockResolvedValue(undefined),
  dismissInboundReview: vi.fn().mockResolvedValue(undefined),
  listWhatsAppReview: vi.fn(),
  linkWhatsAppReview: vi.fn().mockResolvedValue(undefined),
  dismissWhatsAppReview: vi.fn().mockResolvedValue(undefined)
}));

describe("Incoming email review", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fixture.whatsapp = false;
    vi.mocked(listAllLeads).mockResolvedValue([]);
  });
  afterEach(cleanup);
  it("uses the WhatsApp queue and links only an eligible matching phone number", async () => {
    fixture.whatsapp = true;
    const matching = {
      id: "wa-lead",
      status: "OPEN",
      source: "Website",
      company: { name: "Client Systems" },
      contact: {
        firstName: "Client",
        lastName: "Person",
        normalizedPhone: "+919876540321",
        doNotContact: false
      }
    } as LeadDto;
    vi.mocked(listAllLeads).mockResolvedValue([
      matching,
      { ...matching, id: "dnc", contact: { ...matching.contact, doNotContact: true } },
      {
        ...matching,
        id: "wrong",
        contact: { ...matching.contact, normalizedPhone: "+919876540322" }
      }
    ]);
    render(<InboundEmailReview channel="whatsapp" accessToken="test" onOpenLeads={vi.fn()} />);
    expect(screen.getByText("Incoming WhatsApp review (1)")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    await waitFor(() =>
      expect(
        screen.getByLabelText<HTMLSelectElement>("Matching lead", { selector: "select" }).options
          .length
      ).toBe(2)
    );
    expect(listAllLeads).toHaveBeenCalledWith("test", { search: "919876540321" });
    expect(screen.getByText("Please call me about WhatsApp CRM.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Matching lead", { selector: "select" }), {
      target: { value: "wa-lead" }
    });
    fireEvent.click(screen.getByRole("button", { name: "Link to lead" }));
    await waitFor(() =>
      expect(linkWhatsAppReview).toHaveBeenCalledWith("test", "incoming-wa", "wa-lead")
    );
    expect(linkInboundReview).not.toHaveBeenCalled();
  });
  it("dismisses WhatsApp messages through the WhatsApp endpoint", async () => {
    fixture.whatsapp = true;
    render(<InboundEmailReview channel="whatsapp" accessToken="test" onOpenLeads={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(dismissWhatsAppReview).toHaveBeenCalledWith("test", "incoming-wa"));
    expect(dismissInboundReview).not.toHaveBeenCalled();
  });
  it("shows the stored sender and body without enabling a link when there is no matching lead", async () => {
    render(<InboundEmailReview accessToken="test" onOpenLeads={vi.fn()} />);
    expect(screen.getByText("Incoming email review (1)")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    await screen.findByText("No matching active lead");
    expect(screen.getByText("Please call me about CRM.")).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Link to lead" }).disabled).toBe(
      true
    );
  });
  it("only offers eligible matching senders and links the selected lead", async () => {
    const matching = {
      id: "lead",
      status: "OPEN",
      source: "Website",
      requirement: "CRM setup",
      company: { name: "Client Systems" },
      contact: {
        firstName: "Client",
        lastName: "Person",
        normalizedEmail: "client@example.com",
        doNotContact: false
      }
    } as LeadDto;
    vi.mocked(listAllLeads).mockResolvedValue([
      matching,
      {
        ...matching,
        id: "wrong",
        contact: { ...matching.contact, normalizedEmail: "other@example.com" }
      },
      { ...matching, id: "dnc", contact: { ...matching.contact, doNotContact: true } }
    ]);
    render(<InboundEmailReview accessToken="test" onOpenLeads={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    await waitFor(() =>
      expect(
        screen.getByLabelText<HTMLSelectElement>("Matching lead", { selector: "select" }).options
          .length
      ).toBe(2)
    );
    fireEvent.change(screen.getByLabelText("Matching lead", { selector: "select" }), {
      target: { value: "lead" }
    });
    fireEvent.click(screen.getByRole("button", { name: "Link to lead" }));
    await waitFor(() => expect(linkInboundReview).toHaveBeenCalledWith("test", "incoming", "lead"));
    await waitFor(() => expect(reload).toHaveBeenCalled());
  });
  it("does not claim there are no matching leads when the lookup fails", async () => {
    vi.mocked(listAllLeads).mockRejectedValue(new Error("Lookup unavailable"));
    render(<InboundEmailReview accessToken="test" onOpenLeads={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    await screen.findByRole("alert");
    expect(screen.queryByText("No matching active lead")).toBeNull();
  });
  it("dismisses only after the explicit review action", async () => {
    render(<InboundEmailReview accessToken="test" onOpenLeads={vi.fn()} />);
    expect(dismissInboundReview).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Review" }));
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(dismissInboundReview).toHaveBeenCalledWith("test", "incoming"));
  });
});
