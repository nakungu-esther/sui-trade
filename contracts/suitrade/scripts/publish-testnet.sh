#!/usr/bin/env bash
# Publishes the suitrade package to Sui Testnet with the active Sui CLI address.
#
#   scripts/publish-testnet.sh --dry-run   # build, test and simulate; publishes nothing
#   scripts/publish-testnet.sh             # publish and write deployments/testnet.json
#
# Safety:
# - Refuses unless the active CLI environment is testnet and the node reports the Testnet chain id.
# - There is no Mainnet path in this script. Mainnet publication needs its own reviewed procedure
#   (see docs/MOVE_DEPLOYMENT.md) and a multisig-held UpgradeCap and AdminCap.
# - Uses the key already in the Sui CLI keystore. It never reads, prints or asks for a private key.
# - Writes only public object ids to deployments/testnet.json.
set -euo pipefail

TESTNET_CHAIN_ID="4c78adac"
# Leave GAS_BUDGET unset to let the CLI estimate it from a simulation.
GAS_ARGS=()
[[ -n "${GAS_BUDGET:-}" ]] && GAS_ARGS=(--gas-budget "$GAS_BUDGET")
DRY_RUN=false
[[ "${1:-}" == "--dry-run" ]] && DRY_RUN=true

cd "$(dirname "$0")/.."

env_name="$(sui client active-env 2>/dev/null | tail -n 1 | tr -d '[:space:]')"
if [[ "$env_name" != "testnet" ]]; then
  echo "BLOCKED: active Sui environment is '$env_name'. Run 'sui client switch --env testnet' first." >&2
  exit 1
fi
chain_id="$(sui client chain-identifier 2>/dev/null | tail -n 1 | tr -d '[:space:]')"
if [[ "$chain_id" != "$TESTNET_CHAIN_ID" ]]; then
  echo "BLOCKED: the RPC reports chain '$chain_id', not Testnet ($TESTNET_CHAIN_ID)." >&2
  exit 1
fi

echo "Publisher: $(sui client active-address)"
echo "Running Move tests..."
sui move test >/dev/null
echo "Move tests passed."

if $DRY_RUN; then
  sui client publish --dry-run "${GAS_ARGS[@]}"
  echo "Dry run only. Nothing was published."
  exit 0
fi

output="$(sui client publish --json "${GAS_ARGS[@]}")"
mkdir -p deployments
printf '%s' "$output" | node scripts/record-deployment.mjs testnet > deployments/testnet.json
echo "Published. Public ids written to deployments/testnet.json:"
cat deployments/testnet.json
echo
echo "Next: set SUI_PACKAGE_ID and SUI_REGISTRY_ID in the API environment, then move the AdminCap and UpgradeCap"
echo "to the operator wallet that should hold them."
