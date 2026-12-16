# Move contracts

`contracts/suitrade` is the SuiTrade Africa Move package, built with the Sui CLI 1.72 package system (edition 2024).

| Module | Purpose |
| --- | --- |
| `registry` | Shared `Registry` object and `AdminCap`. Maps business references to a wallet that confirmed itself, allowed coin types, pause switch, used payment references. |
| `payment` | `pay_invoice<T>`: moves the payer's coin straight to the confirmed business wallet and emits `InvoicePaid`. Holds no funds. |
| `events` | Event structs and the package-only functions that emit them. |

```bash
cd contracts/suitrade
sui move build --lint
sui move test                              # 19 tests
scripts/publish-testnet.sh --dry-run       # simulate a Testnet publish; publishes nothing
```

A build or a passing test is not a deployment. The package is deployed only once `deployments/testnet.json` exists from a real publish and its ids are in the API environment (`SUI_PACKAGE_ID`, `SUI_REGISTRY_ID`). There is no Mainnet publish script.

See [MOVE_CONTRACT_ARCHITECTURE.md](../docs/MOVE_CONTRACT_ARCHITECTURE.md), [MOVE_SECURITY.md](../docs/MOVE_SECURITY.md) and [MOVE_DEPLOYMENT.md](../docs/MOVE_DEPLOYMENT.md).
