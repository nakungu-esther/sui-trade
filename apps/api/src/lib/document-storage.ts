import { randomUUID } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { isAbsolute, relative, resolve } from "node:path";
import { env } from "../config/env";

/**
 * Private storage for verification documents and dispute evidence. Callers deal in opaque storage keys only. A key is
 * stored in the database, never returned to a client, and never maps to a public URL. Swap the
 * implementation (for example a private S3 bucket with server-side encryption) without touching callers.
 */
export interface DocumentStorage {
  readonly name: string;
  put(key: string, bytes: Uint8Array, contentType: string): Promise<void>;
  get(key: string): Promise<{ bytes: Uint8Array; contentType: string } | null>;
  delete(key: string): Promise<void>;
}

export type PrivateDocument = {
  storageKey: string;
};

const KEY_PATTERN = /^private:(verification|dispute):[0-9a-f-]{36}$/;

/** Reserves an opaque reference for a private document: verification documents or dispute evidence. */
export function reservePrivateDocument(kind: "verification" | "dispute" = "verification"): PrivateDocument {
  return { storageKey: `private:${kind}:${randomUUID()}` };
}

export function isPrivateDocumentKey(key: string): boolean {
  return KEY_PATTERN.test(key);
}

/**
 * Writes files under a directory outside any web root. Only keys made by reservePrivateDocument are
 * accepted, so a key can never point outside the directory.
 */
export class PrivateFilesystemStorage implements DocumentStorage {
  readonly name = "private-filesystem";
  private readonly root: string;

  constructor(root: string) {
    this.root = resolve(root);
  }

  private pathFor(key: string): string {
    if (!isPrivateDocumentKey(key)) throw new Error("Invalid document storage key");
    const path = resolve(this.root, key.slice(key.lastIndexOf(":") + 1));
    const rel = relative(this.root, path);
    if (rel.startsWith("..") || isAbsolute(rel)) throw new Error("Invalid document storage key");
    return path;
  }

  async put(key: string, bytes: Uint8Array, contentType: string): Promise<void> {
    const path = this.pathFor(key);
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    await writeFile(path, bytes, { mode: 0o600 });
    await writeFile(`${path}.meta.json`, JSON.stringify({ contentType }), { mode: 0o600 });
  }

  async get(key: string): Promise<{ bytes: Uint8Array; contentType: string } | null> {
    const path = this.pathFor(key);
    try {
      const [bytes, meta] = await Promise.all([readFile(path), readFile(`${path}.meta.json`, "utf8")]);
      const { contentType } = JSON.parse(meta) as { contentType: string };
      return { bytes: new Uint8Array(bytes), contentType };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  async delete(key: string): Promise<void> {
    const path = this.pathFor(key);
    await rm(path, { force: true });
    await rm(`${path}.meta.json`, { force: true });
  }
}

let storage: DocumentStorage | null = null;

export function getDocumentStorage(): DocumentStorage {
  if (!storage) storage = new PrivateFilesystemStorage(env.documentStorageDir);
  return storage;
}

/** Tests replace the storage. Pass null to restore the configured one. */
export function setDocumentStorage(next: DocumentStorage | null): void {
  storage = next;
}
