import { randomBytes, scrypt as scryptCallback } from "node:crypto";
import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "./password";

function scrypt(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCallback(password, salt, 32, { N: 16_384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (error, derived) => {
      if (error) reject(error);
      else resolve(derived);
    });
  });
}

describe("password hashing", () => {
  it("stores a bcrypt hash and verifies only the original password", async () => {
    const encoded = await hashPassword("correct-horse-battery-1");
    expect(encoded.startsWith("$2")).toBe(true);
    expect(encoded).not.toContain("correct-horse-battery-1");
    expect(await verifyPassword("correct-horse-battery-1", encoded)).toBe(true);
    expect(await verifyPassword("correct-horse-battery-2", encoded)).toBe(false);
  });

  it("rejects a tampered hash", async () => {
    const encoded = await hashPassword("correct-horse-battery-1");
    const tampered = `${encoded.slice(0, -2)}aa`;
    expect(await verifyPassword("correct-horse-battery-1", tampered)).toBe(false);
    expect(await verifyPassword("correct-horse-battery-1", "not-a-hash")).toBe(false);
  });

  it("still verifies a password stored with the earlier scrypt format", async () => {
    const password = "correct-horse-battery-1";
    const salt = randomBytes(16);
    const derived = await scrypt(password, salt);
    const encoded = ["scrypt", 16_384, 8, 1, salt.toString("base64url"), derived.toString("base64url")].join("$");
    expect(await verifyPassword(password, encoded)).toBe(true);
    expect(await verifyPassword("correct-horse-battery-2", encoded)).toBe(false);
  });
});
