import { normalizeStructTag, normalizeSuiAddress } from "@mysten/sui/utils";
import { env } from "../../config/env";

export type SuiNetwork = "localnet" | "devnet" | "testnet" | "mainnet";

/** Where the published `suitrade` package lives. Null until the package is published and configured. */
export type SuitradeContract = {
  network: SuiNetwork;
  /** The original package id. Event types keep this id after upgrades. */
  packageId: string;
  registryId: string;
};

export function suitradeContract(): SuitradeContract | null {
  if (!env.suiPackageId || !env.suiRegistryId) return null;
  return {
    network: env.suiNetwork,
    packageId: normalizeSuiAddress(env.suiPackageId),
    registryId: normalizeSuiAddress(env.suiRegistryId),
  };
}

export const SUITRADE_EVENTS = [
  "BusinessRegistered",
  "RecipientProposed",
  "RecipientConfirmed",
  "BusinessStatusChanged",
  "CoinTypeChanged",
  "RegistryPauseChanged",
  "InvoicePaid",
] as const;
export type SuitradeEventName = (typeof SUITRADE_EVENTS)[number];

export function eventType(packageId: string, name: SuitradeEventName): string {
  return `${normalizeSuiAddress(packageId)}::events::${name}`;
}

/**
 * Coin types are compared in one canonical form. Move's type_name drops the 0x prefix, so add it
 * back before normalizing.
 */
export function normalizeCoinType(coinType: string): string {
  const withPrefix = coinType.startsWith("0x") ? coinType : `0x${coinType}`;
  return normalizeStructTag(withPrefix);
}

const REFERENCE_MAX_BYTES = 64;
const encoder = new TextEncoder();

/** Business, invoice and payment references are sent to the contract as UTF-8 bytes. */
export function referenceBytes(reference: string): Uint8Array {
  const bytes = encoder.encode(reference);
  if (bytes.length === 0 || bytes.length > REFERENCE_MAX_BYTES) {
    throw new Error("Contract references must be 1 to 64 bytes");
  }
  return bytes;
}
