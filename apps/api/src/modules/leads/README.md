# Leads Module

M4 owns manual lead CRUD, list filtering, owner assignment and status updates.

Routes:

- `POST /api/leads`
- `POST /api/leads/intake`
- `GET /api/leads`
- `GET /api/leads/:id`
- `PATCH /api/leads/:id`
- `PATCH /api/leads/:id/assign`
- `PATCH /api/leads/:id/status`

`POST /api/leads` links an existing company and contact. The New Lead form uses
`POST /api/leads/intake` to create or reuse company/contact/lead records atomically.
Both routes require an authenticated active-workspace session.

Intake accepts the existing lead fields plus `idempotencyKey`, `company` and
`contact`. Company/contact values are either `{ "id": "existing-id" }` or their
normal creation fields, excluding the contact's company ID and DNC flag. Website
forms must call this endpoint through an authenticated backend; never embed a CRM
access token in a public page.

Intake defaults the owner to the submitting member, checks explicit owners against
active workspace membership, and keeps ownership `HUMAN_ACTIVE`. The next action
uses the existing persisted task projection. Acknowledgements do not start AI.

The same key and payload return the saved lead; changed payloads return 409.
Matching open leads are reused without overwriting their details or owner.
Ambiguous matches, conflicting details and DNC contacts require human review.
The receipt and connected records commit together, before provider communication.
Run the additive intake-receipt migration before deploying the new form/API.

New lead creation also persists an owner alert in the same transaction. The alert
appears on the existing action dashboard and lead notification list. Acknowledging
it only clears the alert; it does not complete the task or activate AI. Substantive
human completion or a terminal/DNC transition resolves an obsolete assignment alert.

Reassignment checks the lead's workspace and requires an active sales member in that
workspace. It reroutes the current assignment alert and next-action task, refreshes
connected screens, and does not duplicate the alert on retries. Closed/DNC leads do
not receive a new response-needed alert when reassigned. Deploy the additive
`20261026100000_add_lead_assignment_alert` migration before the updated API.
