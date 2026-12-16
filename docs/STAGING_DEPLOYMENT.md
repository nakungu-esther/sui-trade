# Staging deployment

Staging runs the same images as production against Sui Testnet with test data only.

## Settings

Use `production.env.example` with these differences:

```
APP_ENV=staging
NODE_ENV=production
SUI_NETWORK=testnet
PAYMENTS_ENABLED=false
MAINNET_PAYMENTS_ENABLED=false
```

Staging may use the filesystem document store and a smaller managed database. It must never point at production data, production Redis, or a Mainnet package.

## Steps

1. Publish the Move package to Testnet ([MOVE_DEPLOYMENT.md](MOVE_DEPLOYMENT.md)) and set `SUI_PACKAGE_ID` and `SUI_REGISTRY_ID`.
2. Add Testnet assets to `supported_assets` for `network = 'testnet'`. Do not reuse Mainnet coin types.
3. `VERSION=<sha> SUITRADE_ENV_FILE=/etc/suitrade/staging.env infrastructure/deploy/deploy.sh`
4. Check `GET /api/platform/status`, sign in, register a business, upload a document, verify a wallet, issue an invoice and open its public link.
5. Record the readiness output with the release.

## Data

Use invented businesses and people only. Never copy production data into staging.
