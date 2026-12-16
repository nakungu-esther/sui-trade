import { createHmac, timingSafeEqual } from "node:crypto";
import { WEBHOOK_TOLERANCE_SECONDS } from "@suitrade/shared";

/**
 * Webhook signatures.
 *
 *   SuiTrade-Signature: t=1766300000,v1=<hex HMAC-SHA256>[,v1=<hex>]
 *
 * The signed string is `${t}.${rawBody}`: the Unix timestamp, a dot, and the exact bytes of the
 * request body. During a secret rotation the header carries one v1 per active secret; a receiver
 * accepts the request if any of them matches its secret. Receivers reject timestamps outside the
 * tolerance and event ids they have already processed (see docs/WEBHOOK_SIGNATURES.md).
 */

export function computeSignature(secret: string, timestamp: number, rawBody: string | Buffer): string {
  const hmac = createHmac("sha256", secret);
  hmac.update(`${timestamp}.`, "utf8");
  hmac.update(rawBody);
  return hmac.digest("hex");
}

export function signatureHeader(secrets: string[], timestamp: number, rawBody: string | Buffer): string {
  return [`t=${timestamp}`, ...secrets.map((secret) => `v1=${computeSignature(secret, timestamp, rawBody)}`)].join(",");
}

export type SignatureCheck =
  | { valid: true; timestamp: number }
  | { valid: false; reason: "MALFORMED_HEADER" | "TIMESTAMP_OUT_OF_TOLERANCE" | "NO_MATCHING_SIGNATURE" };

export function parseSignatureHeader(header: string): { timestamp: number; signatures: string[] } | null {
  let timestamp: number | null = null;
  const signatures: string[] = [];
  for (const part of header.split(",")) {
    const index = part.indexOf("=");
    if (index < 1) return null;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (key === "t") {
      if (!/^\d{1,12}$/.test(value)) return null;
      timestamp = Number(value);
    } else if (key === "v1") {
      if (/^[0-9a-f]{64}$/.test(value)) signatures.push(value);
    }
  }
  if (timestamp === null || signatures.length === 0) return null;
  return { timestamp, signatures };
}

/** The same check the sample receivers in examples/webhooks perform. */
export function verifySignature(input: {
  header: string | undefined;
  rawBody: string | Buffer;
  secret: string;
  toleranceSeconds?: number;
  nowSeconds?: number;
}): SignatureCheck {
  const parsed = input.header ? parseSignatureHeader(input.header) : null;
  if (!parsed) return { valid: false, reason: "MALFORMED_HEADER" };
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - parsed.timestamp) > (input.toleranceSeconds ?? WEBHOOK_TOLERANCE_SECONDS)) {
    return { valid: false, reason: "TIMESTAMP_OUT_OF_TOLERANCE" };
  }
  const expected = Buffer.from(computeSignature(input.secret, parsed.timestamp, input.rawBody), "hex");
  const matches = parsed.signatures.some((candidate) => {
    const actual = Buffer.from(candidate, "hex");
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  });
  return matches ? { valid: true, timestamp: parsed.timestamp } : { valid: false, reason: "NO_MATCHING_SIGNATURE" };
}
