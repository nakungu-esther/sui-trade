# Disaster recovery

Targets proposed for the first production phase, to be confirmed by the business: recovery point objective 15 minutes, recovery time objective 4 hours.

## What to protect

| Data | Where | Backup |
| --- | --- | --- |
| Database (accounts, businesses, invoices, audit trail) | Managed PostgreSQL | Automated daily snapshots, point-in-time recovery (7+ days), plus a snapshot before each release |
| Verification documents | Private object storage | Versioning on, cross-region replication, deletion protection |
| Redis | Managed Redis | Not a system of record. Delivery and reminder state is rebuilt from the database outbox |
| Secrets | Secret manager | Managed by the provider; access logged |
| On-chain state | Sui | Not ours to back up. Ids are in `deployments/<network>.json` |
| AdminCap / UpgradeCap | Multisig | Key holders keep their own backups. Losing a quorum loses control of the registry |

## Restore the database

1. Engage the kill switch (or confirm payments are off).
2. Stop the API and worker.
3. Restore a point-in-time copy to a **new** database instance. Never restore over the live one.
4. Point a staging stack at it and run readiness and smoke checks.
5. Switch `DATABASE_URL` and start the services.
6. Reconcile anything that happened between the restore point and the outage, including on-chain payments that the restored database does not know about (once payments exist).
7. Keep the old instance until the incident review closes.

## Drills

Restore the latest snapshot into an isolated environment every quarter and record how long it took and what failed.

## Never

- Run `prisma migrate reset`, `db push --accept-data-loss` or manual drops on staging or production.
- Delete audit rows or invoices to "clean up" after an incident.
