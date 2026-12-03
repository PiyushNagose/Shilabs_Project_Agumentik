# WhatsApp inbound review

Meta and Twilio webhooks use the existing signature verification and message/reply-processing
services. Unknown or ambiguous senders are persisted without creating CRM records or sending
anything to the customer.

Configure `WHATSAPP_INBOUND_ROUTES` on the API server to map receiving business identities
to active workspace IDs:

```json
{"meta:123456789":"workspace-id","twilio:+14155238886":"workspace-id"}
```

Meta uses the signed `metadata.phone_number_id`; Twilio uses the signed `To` number.
Unmapped or inactive routes are quarantined when this map is configured. Empty routing
preserves existing known-sender matching; unknown events remain unscoped and cannot be
claimed from a workspace. Legacy failures do not appear in the new review queue.

Workspace managers use **Operations → Incoming WhatsApp review** to inspect a message,
create a lead through CRM if needed, then explicitly link it to an active lead with the
same WhatsApp/phone number, or dismiss it. DNC and terminal leads cannot be selected.
Ambiguous inbound replies pause all matching candidates in the receiving workspace.

Linking reuses normal conversation persistence and human handoff, preserves original time,
media references and reply context, and does not require a live sending credential. Optional
AI analysis failure is audited while the saved reply remains available for a human response.
Concurrent receipts and review actions are serialized and deduplicated. Linking and dismissal
are audited and update other browsers through existing workspace realtime events.

Provider account approval, webhook registration and real credentials remain external setup.
Neither this queue nor test adapters claim a live provider send succeeded.
