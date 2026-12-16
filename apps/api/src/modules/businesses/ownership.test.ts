import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import request from "supertest";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../app";
import {
  PrivateFilesystemStorage,
  reservePrivateDocument,
  setDocumentStorage,
} from "../../lib/document-storage";
import { prisma } from "../../lib/prisma";
import { resetDatabase } from "../../test/reset-database";

const app = createApp();
const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x0a, 0x25, 0x25, 0x45, 0x4f, 0x46]);

async function register(name: string) {
  const agent = request.agent(app);
  const email = `${name.split(" ")[0]?.toLowerCase() ?? "user"}.${randomUUID().slice(0, 8)}@example.com`;
  const response = await agent.post("/api/auth/register").send({ fullName: name, email, password: "correct-horse-battery-1" });
  return { agent, email, csrf: response.body.data.csrfToken as string, userId: response.body.data.user.id as string };
}

async function createBusiness(owner: Awaited<ReturnType<typeof register>>) {
  const created = await owner.agent
    .post("/api/businesses")
    .set("x-csrf-token", owner.csrf)
    .send({
      businessName: "Kigali Coffee Traders",
      registrationNumber: `RW-${randomUUID().slice(0, 8)}`,
      businessType: "Limited company",
      country: "rw",
      businessAddress: "KN 4 Ave, Kigali",
      contactEmail: "office@kigali.example",
      contactPhone: "+250788000000",
      website: "https://kigali.example",
      description: "Coffee trading",
    });
  expect(created.status).toBe(201);
  return created.body.data.business.id as string;
}

let storageDir = "";

beforeEach(async () => {
  await resetDatabase();
  storageDir = await mkdtemp(join(tmpdir(), "suitrade-docs-"));
  setDocumentStorage(new PrivateFilesystemStorage(storageDir));
});

afterEach(async () => {
  setDocumentStorage(null);
  await rm(storageDir, { recursive: true, force: true });
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("private document storage", () => {
  it("round-trips a file and refuses keys that could leave the storage directory", async () => {
    const storage = new PrivateFilesystemStorage(storageDir);
    const { storageKey } = reservePrivateDocument();
    await storage.put(storageKey, PDF, "application/pdf");
    const read = await storage.get(storageKey);
    expect(read?.contentType).toBe("application/pdf");
    expect(Array.from(read?.bytes ?? [])).toEqual(Array.from(PDF));

    for (const key of ["../../etc/passwd", "private:verification:../../x", "private:verification:abc", ""]) {
      await expect(storage.put(key, PDF, "application/pdf")).rejects.toThrow("Invalid document storage key");
      await expect(storage.get(key)).rejects.toThrow("Invalid document storage key");
    }

    await storage.delete(storageKey);
    expect(await storage.get(storageKey)).toBeNull();
    expect(await readdir(storageDir)).toEqual([]);
  });
});

describe("verification documents", () => {
  it("accepts a matching file from the owner, restricts reads and never exposes the storage key", async () => {
    const owner = await register("Amina Nakato");
    const officer = await register("Sara Namakula");
    const businessId = await createBusiness(owner);
    const invite = await owner.agent
      .post(`/api/businesses/${businessId}/invitations`)
      .set("x-csrf-token", owner.csrf)
      .send({ email: officer.email, role: "FINANCE_OFFICER" });
    await officer.agent.post("/api/invitations/accept").set("x-csrf-token", officer.csrf).send({ token: invite.body.data.token });

    const uploadUrl = `/api/onboarding/documents?businessId=${businessId}&category=REGISTRATION_CERTIFICATE&fileName=certificate.pdf`;
    const disguised = await owner.agent
      .post(uploadUrl)
      .set("x-csrf-token", owner.csrf)
      .set("Content-Type", "application/pdf")
      .send(Buffer.from("<html><script>alert(1)</script></html>"));
    expect(disguised.status).toBe(415);
    expect(disguised.body.error.code).toBe("DOCUMENT_TYPE");

    const wrongType = await owner.agent
      .post(uploadUrl)
      .set("x-csrf-token", owner.csrf)
      .set("Content-Type", "text/html")
      .send("<html></html>");
    expect(wrongType.status).toBe(415);

    const byFinanceOfficer = await officer.agent
      .post(uploadUrl)
      .set("x-csrf-token", officer.csrf)
      .set("Content-Type", "application/pdf")
      .send(Buffer.from(PDF));
    expect(byFinanceOfficer.status).toBe(403);

    const tooLarge = await owner.agent
      .post(uploadUrl)
      .set("x-csrf-token", owner.csrf)
      .set("Content-Type", "application/pdf")
      .send(Buffer.concat([Buffer.from(PDF), Buffer.alloc(5 * 1024 * 1024)]));
    expect(tooLarge.status).toBe(413);
    expect(tooLarge.body.error.code).toBe("PAYLOAD_TOO_LARGE");

    const uploaded = await owner.agent
      .post(uploadUrl)
      .set("x-csrf-token", owner.csrf)
      .set("Content-Type", "application/pdf")
      .send(Buffer.from(PDF));
    expect(uploaded.status).toBe(201);
    expect(uploaded.body.data.document.sizeBytes).toBe(PDF.byteLength);
    expect(uploaded.body.data.document.category).toBe("REGISTRATION_CERTIFICATE");
    expect(uploaded.body.data.document.scanStatus).toBe("NOT_SCANNED");
    expect(JSON.stringify(uploaded.body)).not.toContain("private:verification");
    const documentId = uploaded.body.data.document.id as string;
    const url = `/api/businesses/${businessId}/verification/documents/${documentId}/content`;

    const download = await owner.agent.get(url).buffer(true);
    expect(download.status).toBe(200);
    expect(download.headers["content-type"]).toBe("application/pdf");
    expect(download.headers["content-disposition"]).toBe('attachment; filename="certificate.pdf"');
    expect(download.headers["x-content-type-options"]).toBe("nosniff");
    expect(download.headers["cache-control"]).toBe("no-store");

    expect((await officer.agent.get(url)).status).toBe(404);
    const outsider = await register("Peter Outsider");
    expect((await outsider.agent.get(url)).status).toBe(404);

    const reviewer = await register("Platform Admin");
    await prisma.user.update({ where: { id: reviewer.userId }, data: { platformRole: "PLATFORM_ADMIN" } });
    expect((await reviewer.agent.get(url)).status).toBe(200);

    const reads = await prisma.auditLog.count({ where: { action: "verification.document_read", entityId: documentId } });
    expect(reads).toBe(2);
    expect(await prisma.auditLog.count({ where: { action: "verification.document_uploaded" } })).toBe(1);
  });

  it("returns 400 for a malformed JSON body instead of a server error", async () => {
    const owner = await register("Amina Nakato");
    const response = await owner.agent
      .post("/api/businesses")
      .set("x-csrf-token", owner.csrf)
      .set("Content-Type", "application/json")
      .send("{not json");
    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("MALFORMED_REQUEST");
    expect(response.body.error.requestId).toBe(response.headers["x-request-id"]);
  });
});

describe("wallet ownership", () => {
  it("verifies a real wallet signature once and rejects replay, a different key and an expired challenge", async () => {
    const owner = await register("Amina Nakato");
    const businessId = await createBusiness(owner);
    const keypair = Ed25519Keypair.generate();
    const intruder = Ed25519Keypair.generate();

    const linked = await owner.agent
      .post(`/api/businesses/${businessId}/wallets`)
      .set("x-csrf-token", owner.csrf)
      .send({ walletAddress: keypair.toSuiAddress(), network: "testnet", label: "Treasury" });
    expect(linked.status).toBe(201);
    const walletId = linked.body.data.wallet.id as string;
    const base = `/api/businesses/${businessId}/wallets/${walletId}`;

    // A signature from a different key does not prove ownership, and the challenge stays usable.
    const first = await owner.agent.post(`${base}/challenge`).set("x-csrf-token", owner.csrf);
    const challenge = first.body.data.challenge as { message: string; nonce: string };
    expect(challenge.message).toContain(keypair.toSuiAddress());
    expect(challenge.message).toContain("Network: testnet");
    const forged = await intruder.signPersonalMessage(new TextEncoder().encode(challenge.message));
    const wrongKey = await owner.agent
      .post(`${base}/verify`)
      .set("x-csrf-token", owner.csrf)
      .send({ nonce: challenge.nonce, signature: forged.signature });
    expect(wrongKey.status).toBe(400);
    expect(wrongKey.body.error.code).toBe("WALLET_VERIFICATION_FAILED");

    // Signing a different message (for example another business's challenge) is rejected too.
    const otherMessage = await keypair.signPersonalMessage(new TextEncoder().encode(challenge.message.replace(businessId, randomUUID())));
    const wrongMessage = await owner.agent
      .post(`${base}/verify`)
      .set("x-csrf-token", owner.csrf)
      .send({ nonce: challenge.nonce, signature: otherMessage.signature });
    expect(wrongMessage.body.error.code).toBe("WALLET_VERIFICATION_FAILED");

    const signed = await keypair.signPersonalMessage(new TextEncoder().encode(challenge.message));
    const verified = await owner.agent
      .post(`${base}/verify`)
      .set("x-csrf-token", owner.csrf)
      .send({ nonce: challenge.nonce, signature: signed.signature });
    expect(verified.status).toBe(200);
    expect(verified.body.data.wallet.isVerified).toBe(true);

    const replay = await owner.agent
      .post(`${base}/verify`)
      .set("x-csrf-token", owner.csrf)
      .send({ nonce: challenge.nonce, signature: signed.signature });
    expect(replay.status).toBe(400);
    expect(replay.body.error.code).toBe("CHALLENGE_INVALID");

    // A second wallet with an expired challenge cannot be verified even with a valid signature.
    const second = Ed25519Keypair.generate();
    const other = await owner.agent
      .post(`/api/businesses/${businessId}/wallets`)
      .set("x-csrf-token", owner.csrf)
      .send({ walletAddress: second.toSuiAddress(), network: "testnet" });
    const otherBase = `/api/businesses/${businessId}/wallets/${other.body.data.wallet.id as string}`;
    const issued = await owner.agent.post(`${otherBase}/challenge`).set("x-csrf-token", owner.csrf);
    await prisma.walletVerificationChallenge.updateMany({
      where: { walletId: other.body.data.wallet.id as string },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const late = await second.signPersonalMessage(new TextEncoder().encode(issued.body.data.challenge.message as string));
    const expired = await owner.agent
      .post(`${otherBase}/verify`)
      .set("x-csrf-token", owner.csrf)
      .send({ nonce: issued.body.data.challenge.nonce, signature: late.signature });
    expect(expired.status).toBe(400);
    expect(expired.body.error.code).toBe("CHALLENGE_INVALID");

    // A newer challenge invalidates an older one.
    const older = await owner.agent.post(`${otherBase}/challenge`).set("x-csrf-token", owner.csrf);
    await owner.agent.post(`${otherBase}/challenge`).set("x-csrf-token", owner.csrf);
    const stale = await second.signPersonalMessage(new TextEncoder().encode(older.body.data.challenge.message as string));
    const superseded = await owner.agent
      .post(`${otherBase}/verify`)
      .set("x-csrf-token", owner.csrf)
      .send({ nonce: older.body.data.challenge.nonce, signature: stale.signature });
    expect(superseded.body.error.code).toBe("CHALLENGE_INVALID");

    const stored = await prisma.wallet.findMany({ where: { businessId }, orderBy: { createdAt: "asc" } });
    expect(stored.map((wallet) => wallet.isVerified)).toEqual([true, false]);
    expect(await prisma.auditLog.count({ where: { action: "wallet.verified" } })).toBe(1);
  });
});

describe("invitation decline", () => {
  it("lets the invited person decline, and the declined token cannot be accepted later", async () => {
    const owner = await register("Amina Nakato");
    const invitee = await register("Sara Namakula");
    const businessId = await createBusiness(owner);
    const invited = await owner.agent
      .post(`/api/businesses/${businessId}/invitations`)
      .set("x-csrf-token", owner.csrf)
      .send({ email: invitee.email, role: "FINANCE_OFFICER" });
    const token = invited.body.data.token as string;

    const outsider = await register("Peter Outsider");
    const notTheirs = await outsider.agent.post("/api/invitations/decline").set("x-csrf-token", outsider.csrf).send({ token });
    expect(notTheirs.status).toBe(400);

    const declined = await invitee.agent.post("/api/invitations/decline").set("x-csrf-token", invitee.csrf).send({ token });
    expect(declined.status).toBe(200);
    expect(declined.body.data.declined).toBe(true);

    const accept = await invitee.agent.post("/api/invitations/accept").set("x-csrf-token", invitee.csrf).send({ token });
    expect(accept.status).toBe(400);
    expect(await prisma.businessMember.count({ where: { businessId, userId: invitee.userId } })).toBe(0);
    expect(await prisma.auditLog.count({ where: { action: "invitation.decline" } })).toBe(1);

    const reinvited = await owner.agent
      .post(`/api/businesses/${businessId}/invitations`)
      .set("x-csrf-token", owner.csrf)
      .send({ email: invitee.email, role: "FINANCE_OFFICER" });
    expect(reinvited.status).toBe(201);
  });
});
