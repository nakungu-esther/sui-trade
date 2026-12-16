import { afterEach, describe, expect, it } from "vitest";
import { env } from "../../config/env";
import { apiKeyMatches, generateApiKey, hashApiKey, parseApiKey, redactApiKey } from "../api-keys";
import { retryDelaySeconds } from "../../modules/developer/webhook-delivery";
import { decryptSecret, encryptSecret, generateSigningSecret, hashSigningSecret, signingSecretMatches } from "./secret-box";
import { computeSignature, signatureHeader, verifySignature } from "./signing";
import { assertAllowedWebhookUrl, BlockedTargetError, guardedLookup, isBlockedAddress } from "./url-guard";

afterEach(() => {
  env.webhooks.allowPrivateTargets = true;
  env.webhooks.requireHttps = false;
});

describe("API keys", () => {
  it("generates random keys whose hash, not the key, identifies them", () => {
    const test = generateApiKey("TEST");
    const live = generateApiKey("LIVE");
    expect(test.fullKey).toMatch(/^sk_test_[A-Za-z0-9]{12}_[A-Za-z0-9_-]{43}$/);
    expect(live.fullKey.startsWith("sk_live_")).toBe(true);
    expect(test.fullKey.startsWith(`${test.prefix}_`)).toBe(true);
    expect(test.hash).toMatch(/^[0-9a-f]{64}$/);
    expect(test.hash).toBe(hashApiKey(test.fullKey));
    expect(test.hash).not.toContain(test.fullKey.slice(21));
    expect(parseApiKey(test.fullKey)).toEqual({ prefix: test.prefix, environment: "TEST" });
    expect(parseApiKey(live.fullKey)?.environment).toBe("LIVE");

    expect(apiKeyMatches(test.fullKey, test.hash)).toBe(true);
    const tampered = `${test.fullKey.slice(0, -1)}${test.fullKey.endsWith("A") ? "B" : "A"}`;
    expect(apiKeyMatches(tampered, test.hash)).toBe(false);
    expect(apiKeyMatches(live.fullKey, test.hash)).toBe(false);

    const prefixes = new Set(Array.from({ length: 200 }, () => generateApiKey("TEST").prefix));
    expect(prefixes.size).toBe(200);
  });

  it("rejects malformed keys and never redacts to more than the prefix", () => {
    for (const bad of ["", "sk_test_short", "pk_test_AAAAAAAAAAAA_" + "a".repeat(43), "sk_prod_AAAAAAAAAAAA_" + "a".repeat(43), "Bearer sk_test_x"]) {
      expect(parseApiKey(bad)).toBeNull();
    }
    const key = generateApiKey("TEST");
    expect(redactApiKey(key.fullKey)).toBe(`${key.prefix}_…`);
    expect(redactApiKey("garbage")).toBe("[invalid key]");
  });
});

describe("webhook signing secrets", () => {
  it("encrypts secrets at rest and recognises them by hash", () => {
    const secret = generateSigningSecret();
    expect(secret).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/);
    const sealed = encryptSecret(secret);
    expect(sealed).not.toContain(secret.slice(6));
    expect(decryptSecret(sealed)).toBe(secret);
    expect(encryptSecret(secret)).not.toBe(sealed);
    expect(signingSecretMatches(secret, hashSigningSecret(secret))).toBe(true);
    expect(signingSecretMatches(generateSigningSecret(), hashSigningSecret(secret))).toBe(false);
    const [version, iv, tag, body] = sealed.split(".");
    const flipped = `${body!.slice(0, -2)}${body!.endsWith("AA") ? "BB" : "AA"}`;
    expect(() => decryptSecret([version, iv, tag, flipped].join("."))).toThrow();
  });
});

describe("webhook signatures", () => {
  const secret = "whsec_test_secret_value_for_signatures_0123456789";
  const body = JSON.stringify({ id: "evt", type: "invoice.created", data: { object: { total: "30.25" } } });
  const now = 1_766_300_000;

  it("accepts a valid signature over the exact raw body", () => {
    const header = signatureHeader([secret], now, body);
    expect(header).toMatch(/^t=1766300000,v1=[0-9a-f]{64}$/);
    expect(verifySignature({ header, rawBody: body, secret, nowSeconds: now })).toEqual({ valid: true, timestamp: now });
    expect(verifySignature({ header, rawBody: Buffer.from(body), secret, nowSeconds: now + 299 }).valid).toBe(true);
  });

  it("rejects a changed body, a wrong secret and a malformed header", () => {
    const header = signatureHeader([secret], now, body);
    expect(verifySignature({ header, rawBody: body.replace("30.25", "99.99"), secret, nowSeconds: now })).toEqual({ valid: false, reason: "NO_MATCHING_SIGNATURE" });
    expect(verifySignature({ header, rawBody: JSON.stringify(JSON.parse(body), null, 2), secret, nowSeconds: now }).valid).toBe(false);
    expect(verifySignature({ header, rawBody: body, secret: "whsec_other", nowSeconds: now }).valid).toBe(false);
    for (const bad of [undefined, "", "v1=abc", `t=${now}`, `t=abc,v1=${"0".repeat(64)}`]) {
      expect(verifySignature({ header: bad, rawBody: body, secret, nowSeconds: now })).toEqual({ valid: false, reason: "MALFORMED_HEADER" });
    }
  });

  it("rejects replays outside the timestamp tolerance, even with a valid signature", () => {
    const header = signatureHeader([secret], now, body);
    expect(verifySignature({ header, rawBody: body, secret, nowSeconds: now + 301 })).toEqual({ valid: false, reason: "TIMESTAMP_OUT_OF_TOLERANCE" });
    expect(verifySignature({ header, rawBody: body, secret, nowSeconds: now - 301 }).valid).toBe(false);
    // Moving the timestamp forward invalidates the signature, because the timestamp is signed.
    const replayed = header.replace(`t=${now}`, `t=${now + 3600}`);
    expect(verifySignature({ header: replayed, rawBody: body, secret, nowSeconds: now + 3600 })).toEqual({ valid: false, reason: "NO_MATCHING_SIGNATURE" });
  });

  it("signs with every active secret during a rotation", () => {
    const previous = "whsec_previous_secret_value_0123456789abcdef";
    const header = signatureHeader([secret, previous], now, body);
    expect(header.split(",").filter((part) => part.startsWith("v1="))).toHaveLength(2);
    expect(verifySignature({ header, rawBody: body, secret, nowSeconds: now }).valid).toBe(true);
    expect(verifySignature({ header, rawBody: body, secret: previous, nowSeconds: now }).valid).toBe(true);
    expect(header).toContain(computeSignature(previous, now, body));
  });
});

describe("webhook URL guard (SSRF)", () => {
  it("blocks private, loopback, link-local, metadata and reserved addresses", () => {
    for (const address of [
      "127.0.0.1",
      "10.1.2.3",
      "172.16.5.4",
      "192.168.1.1",
      "169.254.169.254",
      "100.64.0.1",
      "0.0.0.0",
      "224.0.0.1",
      "255.255.255.255",
      "::1",
      "::",
      "fe80::1",
      "fd00::1",
      "::ffff:127.0.0.1",
      "::ffff:8.8.8.8",
      "64:ff9b::a00:1",
      "not-an-ip",
    ]) {
      expect(isBlockedAddress(address), address).toBe(true);
    }
    for (const address of ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111", "41.90.64.1"]) {
      expect(isBlockedAddress(address), address).toBe(false);
    }
  });

  it("refuses unsafe URLs when private targets are not allowed", () => {
    env.webhooks.allowPrivateTargets = false;
    env.webhooks.requireHttps = true;
    for (const url of [
      "http://example.com/hook",
      "https://localhost/hook",
      "https://api.localhost/hook",
      "https://127.0.0.1/hook",
      "https://169.254.169.254/latest/meta-data",
      "https://metadata.google.internal/computeMetadata/v1",
      "https://service.internal/hook",
      "https://printer.local/hook",
      "https://[::1]/hook",
      "https://10.0.0.5:8443/hook",
      "https://user:pass@example.com/hook",
      "https://intranet/hook",
      "ftp://example.com/hook",
      "not a url",
    ]) {
      expect(() => assertAllowedWebhookUrl(url), url).toThrow(BlockedTargetError);
    }
    expect(assertAllowedWebhookUrl("https://hooks.example.com/suitrade?source=x").hostname).toBe("hooks.example.com");
    expect(assertAllowedWebhookUrl("https://8.8.8.8/hook").hostname).toBe("8.8.8.8");
  });

  it("refuses a public-looking name that resolves to a private address at delivery time", async () => {
    env.webhooks.allowPrivateTargets = false;
    const outcome = await new Promise<{ error: unknown }>((resolve) => {
      guardedLookup("localhost", { all: true }, (error) => resolve({ error }));
    });
    expect(outcome.error).toBeInstanceOf(BlockedTargetError);
  });
});

describe("webhook retry backoff", () => {
  it("doubles from the base delay and is capped", () => {
    const noJitter = () => 0;
    expect(retryDelaySeconds(1, 30, noJitter)).toBe(30);
    expect(retryDelaySeconds(2, 30, noJitter)).toBe(60);
    expect(retryDelaySeconds(3, 30, noJitter)).toBe(120);
    expect(retryDelaySeconds(7, 30, noJitter)).toBe(1920);
    expect(retryDelaySeconds(30, 30, noJitter)).toBe(6 * 60 * 60);
    expect(retryDelaySeconds(2, 30, () => 0.999)).toBeLessThanOrEqual(66);
    expect(retryDelaySeconds(2, 30, () => 0.999)).toBeGreaterThan(60);
  });
});
