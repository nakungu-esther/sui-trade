# Compliance readiness

Written for founders, engineers and the advisers who will review SuiTrade Africa before launch.

**SuiTrade Africa is not licensed, registered or certified by any regulator, and this document does not say it is compliant with any law.** It lists what the software does today that could support compliance work, and the decisions that need qualified legal and compliance advice in each country of operation. It does not state what the law requires.

## What the platform does today

| Area | In the software |
| --- | --- |
| Customer identification | Business registration with company details; owner submits documents; a platform administrator approves or rejects manually. Reviewer and time are recorded. |
| Automated KYC/KYB | Interface only (`apps/api/src/lib/compliance/providers.ts`). No provider is integrated. Approvals record `not_performed`. |
| Sanctions screening | Interface only. No provider, no lists, no screening. Approvals record `not_performed`. A configured provider that flags a business blocks approval. |
| Transaction monitoring | None. |
| Record keeping | Append-only audit trail with actor, time, IP, user agent, request id and business id. Invoices and audit rows are never deleted by account deactivation. |
| Data subject access | Self-service JSON export of a person's own data. |
| Account closure | Self-service deactivation; records kept. |
| Erasure | Not automated. Needs a case-by-case process that weighs retention duties. |
| Data minimisation | Wallet public addresses only; no private keys or seed phrases; documents in private storage; storage keys never exposed. |
| Security | See [SECURITY.md](SECURITY.md) and [THREAT_MODEL.md](THREAT_MODEL.md). |
| Custody | Non-custodial by design: payments go wallet to wallet through the Move package, which holds no funds. Whether this affects licensing is a legal question. |

## Decisions that need qualified advice

Each of these depends on the countries served, the product design and partners, and must be answered by counsel before real customers or real money are involved:

1. Which licences or registrations (if any) apply to the platform's activities in each country, including any rules for virtual assets, payment services or money transmission, and whether the non-custodial design changes that.
2. What customer due diligence is required, for whom (businesses, owners, beneficial owners, buyers), and at what thresholds.
3. Which sanctions lists must be screened, when, and how matches are handled and reported.
4. Whether transaction monitoring and suspicious activity reporting obligations apply, and to whom reports go.
5. How long each kind of record must be kept, and how that interacts with data protection rights such as erasure.
6. Which data protection laws apply (for example, in Uganda, Kenya, Tanzania, Rwanda, the EU or elsewhere), where data may be stored, and whether cross-border transfer rules apply.
7. What terms of service, privacy notice and consent wording are needed.
8. Which stablecoins may be offered in each country, and what diligence on each issuer is needed.
9. Whether fiat payout partners impose their own KYC, screening or reporting requirements.

## Before production

- Choose and contract KYC/KYB and sanctions screening providers; implement them behind the existing interfaces; never record a result the provider did not return.
- Written policies: customer acceptance, screening and escalation, record retention, incident response, data protection.
- Named compliance owner.
- Privacy notice and terms reviewed by counsel.
- Independent security review and Move package audit.
