# Merchant onboarding

How a business goes from a new account to a submission a SuiTrade Africa reviewer can check.

Onboarding collects information for a **manual review**. It does not perform identity verification (KYC/KYB) or sanctions screening, and completing it is not a licence or regulatory approval. See [BUSINESS_VERIFICATION.md](BUSINESS_VERIFICATION.md) for the review itself and [MERCHANT_ACTIVATION.md](MERCHANT_ACTIVATION.md) for what must be true before payments can start.

## Steps

The web app shows these at `/businesses/:id/onboarding`.

1. **Confirm email.** Registration emails a single-use link (`/verify-email#token=…`, valid 48 hours). The token is in the URL fragment, so it is not sent to servers or in `Referer`, and the page removes it from history. Only a SHA-256 hash is stored. A new link can be requested once a minute.
2. **Business details.** Legal name, trading name, registration number, business type, industry, country of registration, countries of operation, address, city, contact email and phone, website, expected monthly volume, main activities, description.
3. **Owners, directors and signatories.** Name, roles (director, shareholder, signatory, other), optional ownership share, country of residence, beneficial-owner flag.
4. **Documents.** PDF, JPEG or PNG, up to 5 MB, each with a category.
5. **Submit.** The merchant confirms the information is accurate. The submission goes to the review queue.
6. **Activation checklist.** Server-computed readiness. See [MERCHANT_ACTIVATION.md](MERCHANT_ACTIVATION.md).

## Countries

Countries that can onboard are listed in `packages/shared/src/onboarding.ts` (`onboardingCountries`). Uganda is the first. Adding a country means adding an entry with its name, currency and the documents SuiTrade Africa will ask for. A business registered elsewhere can still be created, but its onboarding cannot be submitted (`COUNTRY_NOT_SUPPORTED`).

The required document list for each country is a **platform review policy**, chosen so a reviewer has something to check. It is not a statement of what the law of that country requires, and it has not been reviewed by counsel. Uganda currently asks for a certificate of registration and an identity document of an owner or director.

## Who can do what

| Action | Owner | Administrator | Finance officer | Platform administrator |
| --- | --- | --- | --- | --- |
| Read onboarding status, owners, documents | Yes | Yes | No | Yes (reviewer) |
| Edit profile, owners, documents; submit | Yes | Yes | No | No |
| Download a document | Yes | Yes | No | Yes, audited |
| Start review, approve, reject, request information | No | No | No | Yes, unless a member of the business |

Owner details and identity documents are personal data, so finance officers do not see them. Non-members get `404` so business ids cannot be probed.

## Editing rules

- Edits are allowed in `NOT_STARTED`, `IN_PROGRESS`, `REQUIRES_MORE_INFORMATION` and `REJECTED`. The first edit moves `NOT_STARTED` or `REJECTED` to `IN_PROGRESS`.
- While `SUBMITTED` or `UNDER_REVIEW`, onboarding data is locked (`VERIFICATION_LOCKED`).
- After `APPROVED`, legal identity (name, registration number, type, country) cannot change, either through onboarding or `PATCH /api/businesses/:id`. Contact details can.
- Only draft documents can be deleted. Submitted documents are attached to the submission and kept as part of the review record.
- Owners are never deleted. Removal sets `removed_at`. Every create, update and removal is copied to `business_owner_history` as a snapshot.
- Ownership is stored in basis points (1 = 0.01 %, 10000 = 100 %) so no floating-point arithmetic is involved. The total across current owners cannot pass 10000. Owner changes take a per-business advisory lock so two requests cannot together exceed it.

## Documents

- Type is checked twice: the `Content-Type` must be PDF, JPEG or PNG, and the leading bytes must match it.
- Files are stored by the private filesystem store (`DOCUMENT_STORAGE_DIR`) under random keys. The key is never returned by the API.
- Downloads are attachments with `nosniff` and `no-store`, and every read is audited.
- **Signed URLs are not supported** by the filesystem store. Downloads always go through the API, which checks access each time. A future object-store backend could add short-lived signed URLs behind the same `DocumentStorage` interface.
- **Malware scanning is not configured.** `lib/malware-scanner.ts` defines the interface. Without a scanner every document is stored as `NOT_SCANNED`, and reviewers see that label. With a scanner, a file flagged `INFECTED` or a scan that `FAILED` is refused and not stored.

## Data model

| Table | Purpose |
| --- | --- |
| `businesses` | Profile fields, including `industry`, `operating_countries`, `expected_monthly_volume`, `main_activities`, and `verification_status`. |
| `email_verification_tokens` | Hashed single-use email tokens. |
| `verification_documents` | Belongs to a business; `verification_id` is null while a draft. `category`, `scan_status`, `uploaded_by_user_id`. |
| `business_owners`, `business_owner_history` | Declared people and every change to them. |
| `business_verifications` | One row per submission, with the snapshot reviewed and the decision. |
| `business_verification_events` | Every status change, with actor type (merchant, reviewer, provider, system). |
| `verification_provider_sessions`, `webhook_events` | Provider sessions and webhook idempotency. |

Migration: `apps/api/prisma/migrations/20261217090000_merchant_onboarding`. It renames the old statuses (`UNVERIFIED` → `NOT_STARTED`, `PENDING_REVIEW` → `SUBMITTED`, `VERIFIED` → `APPROVED`) and backfills `business_id` on existing documents.
