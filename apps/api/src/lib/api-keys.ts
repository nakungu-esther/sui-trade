import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Merchant API keys look like sk_test_Ab12Cd34Ef56_<43 base64url characters>.
 *
 * The first 20 characters (sk_test_ plus 12 letters and digits) are the public prefix: stored as
 * is, shown in the dashboard and in logs, and used to find the key. The rest is 256 random bits.
 * Only a SHA-256 hash of the whole key is stored. A slow hash adds nothing here: the secret is
 * random, not chosen by a person, so it cannot be guessed from its hash.
 */

const ALPHANUMERIC = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
export const API_KEY_PATTERN = /^(sk_(test|live)_[A-Za-z0-9]{12})_([A-Za-z0-9_-]{43})$/;

/** Unbiased: bytes at or above the largest multiple of 62 are discarded. */
function randomAlphanumeric(length: number): string {
  let out = "";
  while (out.length < length) {
    for (const byte of randomBytes(length * 2)) {
      if (byte < 248 && out.length < length) out += ALPHANUMERIC[byte % 62];
    }
  }
  return out;
}

export function hashApiKey(fullKey: string): string {
  return createHash("sha256").update(fullKey, "utf8").digest("hex");
}

export function generateApiKey(environment: "TEST" | "LIVE"): { prefix: string; fullKey: string; hash: string } {
  const prefix = `sk_${environment.toLowerCase()}_${randomAlphanumeric(12)}`;
  const fullKey = `${prefix}_${randomBytes(32).toString("base64url")}`;
  return { prefix, fullKey, hash: hashApiKey(fullKey) };
}

export function parseApiKey(value: string): { prefix: string; environment: "TEST" | "LIVE" } | null {
  const match = API_KEY_PATTERN.exec(value);
  if (!match) return null;
  return { prefix: match[1]!, environment: match[2] === "live" ? "LIVE" : "TEST" };
}

export function apiKeyMatches(fullKey: string, storedHash: string): boolean {
  const actual = Buffer.from(hashApiKey(fullKey), "hex");
  const expected = Buffer.from(storedHash, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** For log lines and error reports: never more than the public prefix. */
export function redactApiKey(value: string): string {
  const parsed = parseApiKey(value);
  return parsed ? `${parsed.prefix}_…` : "[invalid key]";
}
