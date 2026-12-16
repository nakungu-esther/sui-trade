import { scrypt as scryptCallback, timingSafeEqual } from "node:crypto";
import { compare, hash } from "bcryptjs";

type ScryptOptions = { N: number; r: number; p: number; maxmem: number };

const KEY_LENGTH = 32;
const BCRYPT_COST = 12;

function scrypt(password: string, salt: Buffer, keyLength: number, options: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCallback(password, salt, keyLength, options, (error, derived) => {
      if (error) reject(error);
      else resolve(derived);
    });
  });
}

export async function hashPassword(password: string): Promise<string> {
  if (password.length < 1 || password.length > 128) {
    throw new Error("Password length is invalid");
  }
  return hash(password, BCRYPT_COST);
}

async function verifyBcrypt(password: string, encoded: string): Promise<boolean> {
  return compare(password, encoded);
}

async function verifyScrypt(password: string, encoded: string): Promise<boolean> {
  const parts = encoded.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;
  const cost = Number(parts[1]);
  const blockSize = Number(parts[2]);
  const parallel = Number(parts[3]);
  const saltPart = parts[4];
  const hashPart = parts[5];
  if (!saltPart || !hashPart) return false;
  if (!Number.isInteger(cost) || cost < 2 ** 14 || cost > 2 ** 20) return false;
  if (!Number.isInteger(blockSize) || !Number.isInteger(parallel) || blockSize < 1 || parallel < 1) return false;

  const salt = Buffer.from(saltPart, "base64url");
  const expected = Buffer.from(hashPart, "base64url");
  if (salt.length < 16 || expected.length !== KEY_LENGTH) return false;

  const derived = (await scrypt(password, salt, expected.length, {
    N: cost,
    r: blockSize,
    p: parallel,
    maxmem: 64 * 1024 * 1024,
  })) as Buffer;
  if (derived.length !== expected.length) return false;
  return timingSafeEqual(derived, expected);
}

export async function verifyPassword(password: string, encoded: string): Promise<boolean> {
  if (encoded.startsWith("$2a$") || encoded.startsWith("$2b$") || encoded.startsWith("$2y$")) {
    return verifyBcrypt(password, encoded);
  }
  if (encoded.startsWith("scrypt$")) return verifyScrypt(password, encoded);
  return false;
}

let dummyHash: Promise<string> | undefined;

export function dummyPasswordHash(): Promise<string> {
  dummyHash ??= hashPassword("dummy-password-not-a-credential");
  return dummyHash;
}
