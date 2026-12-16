import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";
import { env } from "../../config/env";

/**
 * Webhook signing secrets are needed in clear text to sign each delivery, so they cannot be stored
 * as a hash alone. They are encrypted with AES-256-GCM under WEBHOOK_SECRET_ENCRYPTION_KEY, and a
 * SHA-256 hash is kept beside them so a secret can be recognised without decrypting it.
 *
 * In development only, when the key is unset, one is derived from SESSION_SECRET (env.ts refuses
 * to start other environments without the key).
 */

const VERSION = "v1";

function encryptionKey(): Buffer {
  if (env.webhooks.encryptionKey) return env.webhooks.encryptionKey;
  return Buffer.from(hkdfSync("sha256", env.sessionSecret, "suitrade-webhooks", "webhook-secret-encryption", 32));
}

export function generateSigningSecret(): string {
  return `whsec_${randomBytes(32).toString("base64url")}`;
}

export function hashSigningSecret(secret: string): string {
  return createHash("sha256").update(secret, "utf8").digest("hex");
}

export function signingSecretMatches(secret: string, storedHash: string): boolean {
  const actual = Buffer.from(hashSigningSecret(secret), "hex");
  const expected = Buffer.from(storedHash, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function encryptSecret(secret: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv.toString("base64url"), tag.toString("base64url"), ciphertext.toString("base64url")].join(".");
}

export function decryptSecret(sealed: string): string {
  const [version, iv, tag, ciphertext] = sealed.split(".");
  if (version !== VERSION || !iv || !tag || !ciphertext) throw new Error("Unrecognised webhook secret format");
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(iv, "base64url"));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(ciphertext, "base64url")), decipher.final()]).toString("utf8");
}
