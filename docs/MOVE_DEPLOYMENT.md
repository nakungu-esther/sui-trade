# Move package deployment

## Status

Built and tested locally with `sui 1.72.1`. A Testnet dry run succeeded (estimated cost about 1.1 SUI in gas). **The package has not been published to any network.** No package id exists yet.

## Testnet

Prerequisites: Sui CLI with a Testnet environment, an active address with Testnet SUI for gas (about 1.1 SUI at the time of the dry run).

```bash
cd contracts/suitrade
sui client switch --env testnet
scripts/publish-testnet.sh --dry-run    # simulate
scripts/publish-testnet.sh              # publish
```

The script refuses to run unless the active environment is `testnet` and the node reports the Testnet chain id `4c78adac`. It runs the Move tests first. It uses the key already in the CLI keystore and never asks for or prints a private key. On success it writes the public ids to `deployments/testnet.json`:

```json
{ "network": "testnet", "packageId": "0x…", "registryId": "0x…", "adminCapId": "0x…", "upgradeCapId": "0x…", "digest": "…" }
```

Then:

1. Set `SUI_PACKAGE_ID` and `SUI_REGISTRY_ID` in the API environment. Leave them blank until the publish succeeds: the API treats a missing id as "not deployed".
2. Allow the Testnet coin type(s) the demo will use: `sui client call --package <pkg> --module registry --function allow_coin_type --type-args <coin type> --args <adminCapId> <registryId>`.
3. Register a business wallet with `register_business`, then confirm from that wallet with `confirm_recipient`.

## Mainnet

There is no Mainnet script on purpose. Before Mainnet:

- third-party audit of the package and the API verification path;
- AdminCap and UpgradeCap transferred to a multisig, and an upgrade policy chosen;
- a reviewed asset registry entry for each Mainnet coin type, with the issuer's package id checked;
- the production payment flag and kill switch from the deployment plan in place;
- a written publish runbook signed off by the people who will hold the caps.

## Upgrades

Bump `VERSION` in `registry.move` when an upgrade changes how the registry is used, and add a `migrate` function guarded by `AdminCap`. Event types keep the original package id after an upgrade, so `SUI_PACKAGE_ID` stays the original id for event checks. Calls must target the upgraded package, so the first upgrade also needs a separate setting for the latest package id in the transaction builders. That setting does not exist yet because no upgrade has happened.
