# Dispute management

A dispute records a merchant's problem with a **payment verified on chain** and a reviewer's decision on it. A dispute decision never moves funds. If money should go back, a refund is requested separately and goes through its own approvals (see [REFUND_WORKFLOW.md](REFUND_WORKFLOW.md)).

Disputes are testnet and simulated-workflow only in this release. SuiTrade does not offer chargebacks: no connected payment provider supports them.

## Data model

| Table | Purpose |
| --- | --- |
| `disputes` | One row per dispute: business, payment, optional invoice, reference (`DSP-YYYYMMDD-XXXXXXXX`), type, description, status, priority, opener, assigned reviewer, resolution, resolution notes, timestamps. |
| `dispute_evidence` | Uploaded files. `file_reference` is an opaque private storage key (`private:dispute:<uuid>`), never returned to clients and never a URL. Size, SHA-256 and malware-scan status are stored. |
| `dispute_events` | Append-only history: opened, status changes, assignments, information requests, merchant replies, internal notes, evidence, decisions. Each entry is `MERCHANT` or `INTERNAL` visibility. |

Database triggers keep this history trustworthy:

- disputes, evidence and events cannot be deleted;
- the subject of a dispute (business, payment, type, description, opener) cannot change;
- a decision cannot be changed once recorded, and a closed dispute is frozen;
- events and evidence are append-only.

A partial unique index allows **one active dispute per payment and type** (`OPEN`, `UNDER_REVIEW`, `AWAITING_INFORMATION`, `ESCALATED`). A second one returns `409 DUPLICATE_DISPUTE`. Once the first is decided, a new one may be opened.

## Types and statuses

Types: `PAYMENT_NOT_RECEIVED`, `DUPLICATE_PAYMENT`, `INCORRECT_AMOUNT`, `WRONG_RECIPIENT`, `SERVICE_NOT_DELIVERED`, `UNAUTHORIZED_PAYMENT` (opened at HIGH priority), `OTHER`.

```
OPEN ──assign──▶ UNDER_REVIEW ◀──merchant reply── AWAITING_INFORMATION
  │                   │  ▲                               ▲
  │                   │  └──────── request information ──┘
  │                   ▼
  └────────────▶ ESCALATED (platform administrators decide)
                      │
        RESOLVED / REJECTED (decision + merchant-visible notes) ──▶ CLOSED
```

Any active status can move to `RESOLVED` or `REJECTED`. Only a decided dispute can be closed.

Resolutions: `REFUND_AUTHORIZED` (the merchant may request a refund; nothing is created automatically), `NO_REFUND`, `INFORMATION_CORRECTED`, `REFERRED_EXTERNALLY`, `OTHER`.

## Who can do what

| Action | Who |
| --- | --- |
| Open, reply, upload evidence | Business `OWNER`, `ADMINISTRATOR`, `FINANCE_OFFICER` (`dispute:manage`), for their own business's payments only |
| View dispute and download evidence | The same roles (`dispute:view`) |
| Queue, view, internal notes, evidence review | `RISK_REVIEWER` and `PLATFORM_ADMIN` who are **not members** of the business (`403 REVIEWER_CONFLICT` otherwise) |
| Assign | Reviewers assign themselves; only `PLATFORM_ADMIN` assigns others. The assignee must be an eligible reviewer. |
| Request information, escalate, decide | The assigned reviewer, or any `PLATFORM_ADMIN` |
| Decide an escalated dispute | `PLATFORM_ADMIN` only |
| Close a decided dispute | Any eligible reviewer |

Someone outside the business who asks for a dispute or payment by id gets `404`, so ids do not reveal what exists.

## What merchants see

Merchants see their dispute, its `MERCHANT` history, all evidence and the decision text. They do not see:

- internal notes, or the reason for an escalation;
- assignment entries;
- the reviewer's name: reviewer actions appear as "SuiTrade review team".

Notifications carry the dispute reference and status only, never descriptions, notes or names.

## Evidence

Evidence is PDF, JPEG or PNG, at most 5 MB, at most 10 files per dispute. Merchants and reviewers can both upload, and only while the dispute is active.

Each upload is handled like this:

1. The file's content must match its declared type.
2. It is malware-scanned when a scanner is configured.
3. It is stored through the existing private document storage abstraction (`lib/document-storage.ts`).

Downloads stream through the API with `Content-Disposition: attachment`, `Cache-Control: no-store` and `nosniff`. Every download is audited (`dispute.evidence_downloaded`).

## Audit

Every action writes an audit log entry:

- `dispute.opened`, `dispute.merchant_responded`, `dispute.assigned`, `dispute.information_requested`, `dispute.note_added`;
- `dispute.escalated`, `dispute.resolved` or `dispute.rejected`, `dispute.closed`;
- `dispute.viewed` (reviewers), `dispute.evidence_added`, `dispute.evidence_refused`, `dispute.evidence_downloaded`.

Audit metadata holds ids and codes, not descriptions or file contents.

## API

See [API.md](API.md#disputes-and-refunds). The merchant routes are under `/api/disputes`, and the reviewer routes are under `/api/admin/disputes`, including `GET /api/admin/disputes/report` for aggregate counts.

## Testing

`apps/api/src/modules/disputes/disputes.test.ts` covers:

- ownership, buyer-role refusal and unverified payments;
- duplicate prevention;
- evidence privacy and reviewer conflicts;
- internal-note and reviewer-name hiding;
- information request and reply;
- escalation to administrators;
- immutable history.

Run it with `pnpm --filter @suitrade/api exec vitest run src/modules/disputes`.

To try it by hand, see "Trying it locally" in [REFUND_WORKFLOW.md](REFUND_WORKFLOW.md#trying-it-locally).
