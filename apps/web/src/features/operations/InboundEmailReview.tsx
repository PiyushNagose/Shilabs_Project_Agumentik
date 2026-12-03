import type React from "react";
import { useEffect, useState } from "react";
import type {
  InboundEmailReviewItemDto,
  InboundWhatsAppReviewItemDto,
  LeadDto
} from "@shilabs/shared-types";
import { Mail, MessageCircle, RefreshCw, Link, X, ArrowLeft, ArrowRight } from "lucide-react";
import { Button, Modal, Select } from "../../components/ui/index.js";
import { StateBlock } from "../../components/StateBlock.js";
import { usePersistedResource } from "../../hooks/usePersistedResource.js";
import {
  listInboundReview,
  linkInboundReview,
  dismissInboundReview,
  listWhatsAppReview,
  linkWhatsAppReview,
  dismissWhatsAppReview
} from "../../services/api/inbound-review.js";
import { apiErrorMessage, listAllLeads } from "../../services/api-client.js";
import { formatDateTime } from "../../utils/date-time.js";

type ReviewItem = InboundEmailReviewItemDto | InboundWhatsAppReviewItemDto;
function sender(item: ReviewItem): string {
  return "fromEmail" in item ? item.fromEmail : item.fromPhone;
}
function subject(item: ReviewItem): string {
  return "subject" in item ? (item.subject ?? "No subject") : "Incoming WhatsApp message";
}
function phone(value: string | null | undefined): string {
  return value?.replace(/\D/gu, "") ?? "";
}

export function InboundEmailReview({
  accessToken,
  onOpenLeads,
  channel = "email"
}: {
  accessToken: string;
  onOpenLeads: () => void;
  channel?: "email" | "whatsapp";
}): React.JSX.Element {
  const channelLabel = channel === "email" ? "email" : "WhatsApp";
  const [page, setPage] = useState(1);
  const resource = usePersistedResource({
    scope: `${accessToken}:${channel}:inbound-review:${String(page)}`,
    load: async () =>
      channel === "email"
        ? listInboundReview(accessToken, page)
        : listWhatsAppReview(accessToken, page),
    accepts: (event) =>
      event.type === "realtime:reconnected" ||
      ["operations", "lead", "contact"].includes(event.entityType),
    errorMessage: `Incoming ${channelLabel} review could not be loaded.`
  });
  const [selected, setSelected] = useState<ReviewItem | null>(null);
  const [leads, setLeads] = useState<LeadDto[]>([]);
  const [leadId, setLeadId] = useState("");
  const [loadingLeads, setLoadingLeads] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!selected) return;
    let active = true;
    setLeads([]);
    setLeadId("");
    setError(null);
    setLoadingLeads(true);
    void listAllLeads(accessToken, {
      search: channel === "email" ? sender(selected) : phone(sender(selected))
    })
      .then((items) => {
        if (!active) return;
        setLeads(
          items.filter(
            (lead) =>
              (channel === "email"
                ? lead.contact.normalizedEmail === sender(selected).toLowerCase()
                : Boolean(phone(sender(selected))) &&
                  [lead.contact.normalizedPhone, lead.contact.phone, lead.contact.whatsappId].some(
                    (value) => phone(value) === phone(sender(selected))
                  )) &&
              !lead.contact.doNotContact &&
              !["WON", "LOST", "DISQUALIFIED"].includes(lead.status)
          )
        );
      })
      .catch((failure: unknown) => {
        if (active) setError(apiErrorMessage(failure, "Matching leads could not be loaded."));
      })
      .finally(() => {
        if (active) setLoadingLeads(false);
      });
    return () => {
      active = false;
    };
  }, [accessToken, selected, channel]);

  async function act(action: "link" | "dismiss"): Promise<void> {
    if (!selected || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (action === "link")
        await (channel === "email"
          ? linkInboundReview(accessToken, selected.id, leadId)
          : linkWhatsAppReview(accessToken, selected.id, leadId));
      else
        await (channel === "email"
          ? dismissInboundReview(accessToken, selected.id)
          : dismissWhatsAppReview(accessToken, selected.id));
      setSelected(null);
      await resource.reload();
    } catch (failure) {
      setError(apiErrorMessage(failure, "The incoming message could not be updated."));
    } finally {
      setBusy(false);
    }
  }
  const data = resource.data;
  const receiving = data
    ? "receivingAddresses" in data
      ? data.receivingAddresses
      : data.receivingNumbers
    : [];
  useEffect(() => {
    if (data && page > Math.max(1, data.totalPages)) setPage(Math.max(1, data.totalPages));
  }, [data, page]);
  return (
    <section className="dashboard-section" aria-label={`Incoming ${channelLabel} review`}>
      <header>
        <h3>
          Incoming {channelLabel} review{data ? ` (${String(data.total)})` : ""}
        </h3>
        <Button
          onClick={() => void resource.reload()}
          disabled={resource.loading}
          aria-label={`Refresh incoming ${channelLabel}`}
        >
          <RefreshCw size={16} />
        </Button>
      </header>
      {resource.error ? (
        <p role="alert" className="form-error">
          {resource.error}
        </p>
      ) : null}
      {!data ? (
        <StateBlock
          title={
            resource.loading
              ? `Loading incoming ${channelLabel}`
              : `Incoming ${channelLabel} unavailable`
          }
        />
      ) : (
        <>
          <p className="inbound-receiving-addresses">
            {receiving.length
              ? receiving.join(", ")
              : channel === "email"
                ? "Receiving address not configured"
                : "Receiving number not configured"}
          </p>
          {data.items.length ? (
            <div className="inbound-review-list">
              {data.items.map((item) => (
                <article key={item.id} className="inbound-review-row">
                  {channel === "email" ? (
                    <Mail size={18} aria-hidden="true" />
                  ) : (
                    <MessageCircle size={18} aria-hidden="true" />
                  )}
                  <div>
                    <strong>{subject(item)}</strong>
                    <span>{sender(item)}</span>
                    <small>{item.reason}</small>
                  </div>
                  <time dateTime={item.receivedAt}>{formatDateTime(item.receivedAt)}</time>
                  <Button onClick={() => setSelected(item)}>Review</Button>
                </article>
              ))}
            </div>
          ) : (
            <StateBlock title={`No ${channelLabel} awaiting review`} />
          )}
          {data.totalPages > 1 ? (
            <footer className="inbound-review-pagination">
              <Button
                aria-label={`Previous incoming ${channelLabel}`}
                disabled={page <= 1 || resource.loading}
                onClick={() => setPage(page - 1)}
              >
                <ArrowLeft size={16} />
              </Button>
              <span>
                Page {String(page)} of {String(data.totalPages)}
              </span>
              <Button
                aria-label={`Next incoming ${channelLabel}`}
                disabled={page >= data.totalPages || resource.loading}
                onClick={() => setPage(page + 1)}
              >
                <ArrowRight size={16} />
              </Button>
            </footer>
          ) : null}
        </>
      )}
      <Modal
        open={Boolean(selected)}
        title={`Review incoming ${channelLabel}`}
        onClose={() => {
          if (!busy) setSelected(null);
        }}
      >
        {selected ? (
          <div className="inbound-review-detail">
            <div>
              <strong>{subject(selected)}</strong>
              <p>{sender(selected)}</p>
              <time dateTime={selected.receivedAt}>{formatDateTime(selected.receivedAt)}</time>
            </div>
            <p className="inbound-review-body">{selected.textBody}</p>
            {error ? (
              <p className="form-error" role="alert">
                {error}
              </p>
            ) : null}
            <label>
              Matching lead
              <Select
                ariaLabel="Matching lead"
                value={leadId}
                onChange={setLeadId}
                disabled={loadingLeads || busy}
                options={[
                  { value: "", label: loadingLeads ? "Loading leads" : "Select a lead" },
                  ...leads.map((lead) => ({
                    value: lead.id,
                    label: `${lead.contact.firstName} ${lead.contact.lastName} / ${lead.company.name} - ${lead.requirement ?? lead.source}`
                  }))
                ]}
              />
            </label>
            {!loadingLeads && !leads.length && !error ? <p>No matching active lead</p> : null}
            <footer className="inbound-review-actions">
              <Button onClick={onOpenLeads} disabled={busy}>
                Open leads
              </Button>
              <Button onClick={() => void act("dismiss")} disabled={busy}>
                <X size={16} />
                Dismiss
              </Button>
              <Button variant="primary" onClick={() => void act("link")} disabled={busy || !leadId}>
                <Link size={16} />
                {busy ? "Saving..." : "Link to lead"}
              </Button>
            </footer>
          </div>
        ) : null}
      </Modal>
    </section>
  );
}
