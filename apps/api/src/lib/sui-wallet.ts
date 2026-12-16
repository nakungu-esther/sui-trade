import { isValidPersonalMessageSignature } from "@mysten/sui/verify";
import { isValidSuiAddress, normalizeSuiAddress } from "@mysten/sui/utils";
import { AppError } from "./errors";

export function normalizeWalletAddress(value: string): string {
  if (!isValidSuiAddress(value)) {
    throw new AppError(422, "INVALID_WALLET", "Enter a valid Sui address");
  }
  return normalizeSuiAddress(value);
}

export function walletChallengeMessage(input: {
  businessId: string;
  walletAddress: string;
  network: string;
  nonce: string;
}): string {
  return [
    "SuiTrade Africa wallet ownership challenge",
    `Business: ${input.businessId}`,
    `Address: ${input.walletAddress}`,
    `Network: ${input.network}`,
    `Nonce: ${input.nonce}`,
  ].join("\n");
}

export async function signatureControlsAddress(message: string, signature: string, address: string): Promise<boolean> {
  try {
    return await isValidPersonalMessageSignature(message, signature, { offline: true, address });
  } catch {
    return false;
  }
}
