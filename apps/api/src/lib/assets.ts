import { isValidStructTag } from "./sui/struct-tag";
import { normalizeCoinType } from "./sui/contract";
import { prisma } from "./prisma";

/**
 * Server-side registry of coins accepted per network, stored in supported_assets. No coin type is
 * hardcoded. A Mainnet asset is usable only after a person records how its issuer and package id
 * were verified (verification_reference). Clients never choose a coin type by string.
 */
export type UsableAsset = { id: string; symbol: string; coinType: string; network: string; decimals: number };

export async function usableAssets(network: string): Promise<UsableAsset[]> {
  const rows = await prisma.supportedAsset.findMany({
    where: { network, isActive: true, ...(network === "mainnet" ? { verifiedAt: { not: null } } : {}) },
    orderBy: { symbol: "asc" },
  });
  return rows.map((row) => ({ id: row.id, symbol: row.symbol, coinType: row.tokenType, network: row.network, decimals: row.decimals }));
}

export function validateAssetInput(input: { symbol: string; coinType: string; network: string; decimals: number; verificationReference?: string | null }): string[] {
  const problems: string[] = [];
  if (!/^[A-Z0-9]{2,12}$/.test(input.symbol)) problems.push("symbol must be 2 to 12 upper-case letters or digits");
  if (!isValidStructTag(input.coinType)) problems.push("coinType must be a full Move type such as 0x…::module::NAME");
  if (!["localnet", "devnet", "testnet", "mainnet"].includes(input.network)) problems.push("network is not a Sui network");
  if (!Number.isInteger(input.decimals) || input.decimals < 0 || input.decimals > 18) problems.push("decimals must be 0 to 18");
  if (input.network === "mainnet" && !input.verificationReference?.trim()) {
    problems.push("Mainnet assets need a verification reference describing how the issuer and package id were checked");
  }
  return problems;
}

export function canonicalCoinType(coinType: string): string {
  return normalizeCoinType(coinType);
}
