import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import request from "supertest";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../app";
import { PrivateFilesystemStorage, setDocumentStorage } from "../../lib/document-storage";
import { setMalwareScanner } from "../../lib/malware-scanner";
import { prisma } from "../../lib/prisma";
import { signWebhook } from "../../lib/verification/provider";
import { resetDatabase } from "../../test/reset-database";
import { settleEmailVerifications } from "../auth/email-verification.service";
import type { EmailMessage, EmailProvider, EmailSendResult } from "../notifications/email/provider";
import { setEmailProvider } from "../notifications/email/provider";

const app = createApp();
const PDF = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x0a, 0x25, 0x25, 0x45, 0x4f, 0x46]);
const WEBHOOK_SECRET = "test-webhook-secret-0123456789abcdef";

class CapturingEmail implements EmailProvider {
  readonly name = "capture";
  readonly sent: EmailMessage[] = [];
  async send(message: EmailMessage): Promise<EmailSendResult> {
    this.sent.push(message);
    return { outcome: "sent", providerReference: `test-${this.sent.length}` };
  }
}

type Person = Awaited<ReturnType<typeof register>>;

async function register(name: string) {
  const agent = request.agent(app);
  const email = `${name.split(" ")[0]?.toLowerCase() ?? "user"}.${randomUUID().slice(0, 8)}@example.com`;
  const response = await agent.post("/api/auth/register").send({ fullName: name, email, password: "correct-horse-battery-1" });
  return { agent, email, csrf: response.body.data.csrfToken as string, userId: response.body.data.user.id as string };
}

async function reviewer() {
  const person = await register("Platform Reviewer");
  await prisma.user.update({ where: { id: person.userId }, data: { platformRole: "PLATFORM_ADMIN" } });
  return person;
}

async function createBusiness(owner: Person) {
  const created = await owner.agent
    .post("/api/businesses")
    .set("x-csrf-token", owner.csrf)
    .send({
      businessName: "Nakato Exports",
      registrationNumber: `UG-${randomUUID().slice(0, 8)}`,
      businessType: "Limited company",
      country: "UG",
      businessAddress: "Plot 12 Kampala Road",
      contactEmail: "office@nakato.example",
      contactPhone: "+256700000000",
    });
  expect(created.status).toBe(201);
  return created.body.data.business.id as string;
}

const completeProfile = {
  legalName: "Nakato Exports Limited",
  industry: "Agricultural exports",
  operatingCountries: ["UG", "KE"],
  city: "Kampala",
  expectedMonthlyVolume: "FROM_10K_TO_50K",
  mainActivities: "Green coffee exports to regional buyers",
};

async function upload(owner: Person, businessId: string, category: string) {
  return owner.agent
    .post(`/api/onboarding/documents?businessId=${businessId}&category=${category}&fileName=${category.toLowerCase()}.pdf`)
    .set("x-csrf-token", owner.csrf)
    .set("Content-Type", "application/pdf")
    .send(PDF);
}

/** A business with everything needed to submit, and an owner whose email is confirmed. */
async function readyToSubmit(owner: Person) {
  const businessId = await createBusiness(owner);
  await prisma.user.update({ where: { id: owner.userId }, data: { emailVerifiedAt: new Date() } });
  const profile = await owner.agent
    .patch("/api/onboarding/profile")
    .set("x-csrf-token", owner.csrf)
    .send({ businessId, ...completeProfile });
  expect(profile.status).toBe(200);
  expect((await upload(owner, businessId, "REGISTRATION_CERTIFICATE")).status).toBe(201);
  expect((await upload(owner, businessId, "OWNER_IDENTITY")).status).toBe(201);
  const owners = await owner.agent
    .post("/api/onboarding/owners")
    .set("x-csrf-token", owner.csrf)
    .send({ businessId, fullName: "Amina Nakato", roles: ["DIRECTOR", "SHAREHOLDER"], ownershipBasisPoints: 6000, isBeneficialOwner: true });
  expect(owners.status).toBe(201);
  return businessId;
}

async function submit(owner: Person, businessId: string) {
  return owner.agent.post("/api/onboarding/submit").set("x-csrf-token", owner.csrf).send({ businessId, confirmAccuracy: true });
}

let storageDir = "";

beforeEach(async () => {
  await resetDatabase();
  storageDir = await mkdtemp(join(tmpdir(), "suitrade-onboarding-"));
  setDocumentStorage(new PrivateFilesystemStorage(storageDir));
});

afterEach(async () => {
  setDocumentStorage(null);
  setMalwareScanner(null);
  await rm(storageDir, { recursive: true, force: true });
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("email verification", () => {
  it("emails a single-use link at registration and marks the account confirmed", async () => {
    const mail = new CapturingEmail();
    setEmailProvider(mail);
    const owner = await register("Amina Nakato");
    await settleEmailVerifications();
    expect(mail.sent).toHaveLength(1);
    expect(mail.sent[0]?.to).toBe(owner.email);
    const token = /verify-email#token=([A-Za-z0-9_-]{43})/.exec(mail.sent[0]?.text ?? "")?.[1] ?? "";
    expect(token).not.toBe("");
    expect((await prisma.emailVerificationToken.findFirst())?.tokenHash).not.toBe(token);

    const me = await owner.agent.get("/api/auth/me");
    expect(me.body.data.user.emailVerified).toBe(false);

    expect((await request(app).post("/api/auth/email/verify").send({ token: "x".repeat(43) })).status).toBe(400);
    const verified = await request(app).post("/api/auth/email/verify").send({ token });
    expect(verified.status).toBe(200);
    expect((await request(app).post("/api/auth/email/verify").send({ token })).status).toBe(400);
    expect((await owner.agent.get("/api/auth/me")).body.data.user.emailVerified).toBe(true);

    const resend = await owner.agent.post("/api/auth/email/resend").set("x-csrf-token", owner.csrf);
    expect(resend.status).toBe(409);
    expect(await prisma.auditLog.count({ where: { action: "auth.email_verified" } })).toBe(1);
  });

  it("throttles resends", async () => {
    const owner = await register("Amina Nakato");
    await settleEmailVerifications();
    const resend = await owner.agent.post("/api/auth/email/resend").set("x-csrf-token", owner.csrf);
    expect(resend.status).toBe(429);
    expect(resend.body.error.code).toBe("RESEND_TOO_SOON");
  });
});

describe("onboarding", () => {
  it("restricts onboarding data to owners, administrators and reviewers", async () => {
    const owner = await register("Amina Nakato");
    const officer = await register("Sara Namakula");
    const outsider = await register("Peter Outsider");
    const businessId = await createBusiness(owner);
    const invite = await owner.agent
      .post(`/api/businesses/${businessId}/invitations`)
      .set("x-csrf-token", owner.csrf)
      .send({ email: officer.email, role: "FINANCE_OFFICER" });
    await officer.agent.post("/api/invitations/accept").set("x-csrf-token", officer.csrf).send({ token: invite.body.data.token });

    expect((await owner.agent.get(`/api/onboarding/status?businessId=${businessId}`)).status).toBe(200);
    expect((await officer.agent.get(`/api/onboarding/status?businessId=${businessId}`)).status).toBe(403);
    expect((await outsider.agent.get(`/api/onboarding/status?businessId=${businessId}`)).status).toBe(404);
    expect((await outsider.agent.get(`/api/onboarding/status?businessId=not-a-uuid`)).status).toBe(422);
    const admin = await reviewer();
    expect((await admin.agent.get(`/api/onboarding/status?businessId=${businessId}`)).status).toBe(200);
    const reviewerEdits = await admin.agent
      .patch("/api/onboarding/profile")
      .set("x-csrf-token", admin.csrf)
      .send({ businessId, industry: "Changed by reviewer" });
    expect(reviewerEdits.status).toBe(404);
  });

  it("validates the profile, starts the draft, and keeps owners within 100 %", async () => {
    const owner = await register("Amina Nakato");
    const businessId = await createBusiness(owner);
    const status = await owner.agent.get(`/api/onboarding/status?businessId=${businessId}`);
    expect(status.body.data.onboarding.verificationStatus).toBe("NOT_STARTED");
    expect(status.body.data.onboarding.missingProfileFields).toContain("Industry");
    expect(status.body.data.onboarding.missingDocuments).toEqual(["REGISTRATION_CERTIFICATE", "OWNER_IDENTITY"]);
    expect(status.body.data.onboarding.readiness.state).toBe("INCOMPLETE");
    expect(status.body.data.onboarding.readiness.mode).toBe("testnet_demonstration");

    const unsupported = await owner.agent
      .patch("/api/onboarding/profile")
      .set("x-csrf-token", owner.csrf)
      .send({ businessId, country: "ZZ" });
    expect(unsupported.status).toBe(422);
    expect(unsupported.body.error.code).toBe("COUNTRY_NOT_SUPPORTED");
    const badVolume = await owner.agent
      .patch("/api/onboarding/profile")
      .set("x-csrf-token", owner.csrf)
      .send({ businessId, expectedMonthlyVolume: "LOTS" });
    expect(badVolume.status).toBe(422);
    const javascriptSite = await owner.agent
      .patch("/api/onboarding/profile")
      .set("x-csrf-token", owner.csrf)
      .send({ businessId, website: "javascript:alert(1)" });
    expect(javascriptSite.status).toBe(422);

    const saved = await owner.agent
      .patch("/api/onboarding/profile")
      .set("x-csrf-token", owner.csrf)
      .send({ businessId, ...completeProfile, operatingCountries: ["ug", "KE", "UG"] });
    expect(saved.status).toBe(200);
    expect(saved.body.data.onboarding.verificationStatus).toBe("IN_PROGRESS");
    expect(saved.body.data.onboarding.profile.operatingCountries).toEqual(["UG", "KE"]);
    expect(saved.body.data.onboarding.missingProfileFields).toEqual([]);

    const first = await owner.agent
      .post("/api/onboarding/owners")
      .set("x-csrf-token", owner.csrf)
      .send({ businessId, fullName: "Amina Nakato", roles: ["DIRECTOR", "SHAREHOLDER"], ownershipBasisPoints: 7000 });
    expect(first.status).toBe(201);
    const tooMuch = await owner.agent
      .post("/api/onboarding/owners")
      .set("x-csrf-token", owner.csrf)
      .send({ businessId, fullName: "John Okello", roles: ["SHAREHOLDER"], ownershipBasisPoints: 3500 });
    expect(tooMuch.status).toBe(422);
    expect(tooMuch.body.error.code).toBe("OWNERSHIP_EXCEEDS_TOTAL");
    const fractional = await owner.agent
      .post("/api/onboarding/owners")
      .set("x-csrf-token", owner.csrf)
      .send({ businessId, fullName: "John Okello", roles: ["SHAREHOLDER"], ownershipBasisPoints: 12.5 });
    expect(fractional.status).toBe(422);
    const second = await owner.agent
      .post("/api/onboarding/owners")
      .set("x-csrf-token", owner.csrf)
      .send({ businessId, fullName: "John Okello", roles: ["SHAREHOLDER"], ownershipBasisPoints: 3000 });
    expect(second.status).toBe(201);
    const ownerId = second.body.data.owner.id as string;
    const raise = await owner.agent
      .patch(`/api/onboarding/owners/${ownerId}`)
      .set("x-csrf-token", owner.csrf)
      .send({ businessId, ownershipBasisPoints: 3001 });
    expect(raise.status).toBe(422);
    const removed = await owner.agent.delete(`/api/onboarding/owners/${ownerId}?businessId=${businessId}`).set("x-csrf-token", owner.csrf);
    expect(removed.status).toBe(200);
    const owners = await owner.agent.get(`/api/onboarding/owners?businessId=${businessId}`);
    expect(owners.body.data.owners).toHaveLength(1);
    const history = await prisma.businessOwnerHistory.findMany({ where: { ownerId }, orderBy: { createdAt: "asc" } });
    expect(history.map((entry) => entry.action)).toEqual(["CREATED", "REMOVED"]);
    // Removed owners stay on record.
    expect(await prisma.businessOwner.count({ where: { businessId } })).toBe(2);
  });

  it("refuses submission until complete, then locks edits while the review is open", async () => {
    const owner = await register("Amina Nakato");
    const businessId = await createBusiness(owner);
    const incomplete = await submit(owner, businessId);
    expect(incomplete.status).toBe(422);
    expect(incomplete.body.error.code).toBe("ONBOARDING_INCOMPLETE");
    expect(incomplete.body.error.details.problems).toContain("Confirm your email address");

    const ready = await readyToSubmit(owner);
    const unconfirmed = await owner.agent.post("/api/onboarding/submit").set("x-csrf-token", owner.csrf).send({ businessId: ready });
    expect(unconfirmed.status).toBe(422);

    const draft = await upload(owner, ready, "OTHER");
    const draftId = draft.body.data.document.id as string;
    const deleted = await owner.agent.delete(`/api/onboarding/documents/${draftId}?businessId=${ready}`).set("x-csrf-token", owner.csrf);
    expect(deleted.status).toBe(200);

    const submitted = await submit(owner, ready);
    expect(submitted.status).toBe(201);
    expect(submitted.body.data.status.verificationStatus).toBe("SUBMITTED");
    expect(submitted.body.data.status.readiness.state).toBe("UNDER_REVIEW");
    const documents = await prisma.verificationDocument.findMany({ where: { businessId: ready } });
    expect(documents).toHaveLength(2);
    expect(documents.every((document) => document.verificationId === submitted.body.data.verificationId)).toBe(true);

    const locked = await owner.agent
      .patch("/api/onboarding/profile")
      .set("x-csrf-token", owner.csrf)
      .send({ businessId: ready, industry: "Something else" });
    expect(locked.status).toBe(409);
    expect(locked.body.error.code).toBe("VERIFICATION_LOCKED");
    const lateUpload = await upload(owner, ready, "OTHER");
    expect(lateUpload.status).toBe(409);
    const submittedDoc = documents[0]?.id ?? "";
    const deleteSubmitted = await owner.agent
      .delete(`/api/onboarding/documents/${submittedDoc}?businessId=${ready}`)
      .set("x-csrf-token", owner.csrf);
    expect(deleteSubmitted.status).toBe(409);
    expect((await submit(owner, ready)).status).toBe(409);

    // The simulated provider session is labelled as simulated.
    const sessions = await prisma.verificationProviderSession.findMany({ where: { businessId: ready } });
    expect(sessions).toHaveLength(1);
    expect(sessions[0]?.simulated).toBe(true);
  });

  it("runs the review: start, request information, resubmit, approve; approval is final", async () => {
    const owner = await register("Amina Nakato");
    const admin = await reviewer();
    const businessId = await readyToSubmit(owner);
    expect((await submit(owner, businessId)).status).toBe(201);

    const queue = await admin.agent.get("/api/verifications");
    expect(queue.body.data.reviews.map((review: { businessId: string }) => review.businessId)).toContain(businessId);

    const started = await admin.agent.post(`/api/businesses/${businessId}/verification/start-review`).set("x-csrf-token", admin.csrf);
    expect(started.status).toBe(200);
    expect(started.body.data.verification.status).toBe("UNDER_REVIEW");
    expect((await admin.agent.post(`/api/businesses/${businessId}/verification/start-review`).set("x-csrf-token", admin.csrf)).status).toBe(409);

    const noMessage = await admin.agent
      .post(`/api/businesses/${businessId}/verification/request-information`)
      .set("x-csrf-token", admin.csrf)
      .send({});
    expect(noMessage.status).toBe(422);
    const askMore = await admin.agent
      .post(`/api/businesses/${businessId}/verification/request-information`)
      .set("x-csrf-token", admin.csrf)
      .send({ message: "Upload a clearer copy of the registration certificate" });
    expect(askMore.status).toBe(200);
    expect(askMore.body.data.verification.status).toBe("REQUIRES_MORE_INFORMATION");

    const status = await owner.agent.get(`/api/onboarding/status?businessId=${businessId}`);
    expect(status.body.data.onboarding.editable).toBe(true);
    expect(status.body.data.onboarding.requestedInformation).toContain("clearer copy");
    expect((await upload(owner, businessId, "REGISTRATION_CERTIFICATE")).status).toBe(201);
    const resubmitted = await submit(owner, businessId);
    expect(resubmitted.status).toBe(201);
    expect(await prisma.businessVerification.count({ where: { businessId } })).toBe(1);

    const approved = await admin.agent.post(`/api/businesses/${businessId}/verification/approve`).set("x-csrf-token", admin.csrf);
    expect(approved.status).toBe(200);
    expect(approved.body.data.verification.status).toBe("APPROVED");
    expect(approved.body.data.verification.verified).toBe(true);

    // Approval is immutable.
    expect((await admin.agent.post(`/api/businesses/${businessId}/verification/approve`).set("x-csrf-token", admin.csrf)).status).toBe(409);
    const rejectApproved = await admin.agent
      .post(`/api/businesses/${businessId}/verification/reject`)
      .set("x-csrf-token", admin.csrf)
      .send({ reason: "Trying to undo an approval" });
    expect(rejectApproved.status).toBe(409);
    const editApproved = await owner.agent
      .patch("/api/onboarding/profile")
      .set("x-csrf-token", owner.csrf)
      .send({ businessId, legalName: "Another Name Limited" });
    expect(editApproved.status).toBe(409);
    const renameApproved = await owner.agent
      .patch(`/api/businesses/${businessId}`)
      .set("x-csrf-token", owner.csrf)
      .send({ businessName: "Renamed After Approval" });
    expect(renameApproved.status).toBe(409);
    const phoneChange = await owner.agent
      .patch(`/api/businesses/${businessId}`)
      .set("x-csrf-token", owner.csrf)
      .send({ contactPhone: "+256700000009" });
    expect(phoneChange.status).toBe(200);

    const history = await owner.agent.get(`/api/onboarding/history?businessId=${businessId}`);
    expect(history.body.data.events.map((event: { toStatus: string }) => event.toStatus)).toEqual([
      "IN_PROGRESS",
      "SUBMITTED",
      "UNDER_REVIEW",
      "REQUIRES_MORE_INFORMATION",
      "SUBMITTED",
      "APPROVED",
    ]);
    const audit = await prisma.auditLog.findFirst({ where: { action: "business.verification_approved" } });
    expect(audit?.metadata).toMatchObject({ automatedChecks: { identity: "not_performed", sanctionsScreening: "clear", sanctionsScreeningSimulated: true } });

    // Approval alone does not make a merchant ready: wallet, assets and payment flags are still checked.
    const readiness = (await owner.agent.get(`/api/onboarding/status?businessId=${businessId}`)).body.data.onboarding.readiness;
    expect(readiness.state).toBe("INCOMPLETE");
    const failing = readiness.checks.filter((check: { passed: boolean }) => !check.passed).map((check: { key: string }) => check.key);
    expect(failing).toEqual(expect.arrayContaining(["wallet", "assets", "payments_enabled"]));
    expect(failing).not.toContain("business_approved");
  });

  it("requires a rejection reason, blocks readiness after rejection and lets the merchant start again", async () => {
    const owner = await register("Amina Nakato");
    const admin = await reviewer();
    const businessId = await readyToSubmit(owner);
    await submit(owner, businessId);
    const noReason = await admin.agent.post(`/api/businesses/${businessId}/verification/reject`).set("x-csrf-token", admin.csrf).send({});
    expect(noReason.status).toBe(422);
    const rejected = await admin.agent
      .post(`/api/businesses/${businessId}/verification/reject`)
      .set("x-csrf-token", admin.csrf)
      .send({ reason: "The registration number could not be matched" });
    expect(rejected.status).toBe(200);
    const status = (await owner.agent.get(`/api/onboarding/status?businessId=${businessId}`)).body.data.onboarding;
    expect(status.verificationStatus).toBe("REJECTED");
    expect(status.rejectionReason).toContain("registration number");
    expect(status.readiness.state).toBe("BLOCKED");
    // Documents from the rejected submission do not count for a new one.
    expect(status.missingDocuments).toEqual(["REGISTRATION_CERTIFICATE", "OWNER_IDENTITY"]);

    const restart = await owner.agent
      .patch("/api/onboarding/profile")
      .set("x-csrf-token", owner.csrf)
      .send({ businessId, industry: "Coffee exports" });
    expect(restart.body.data.onboarding.verificationStatus).toBe("IN_PROGRESS");
  });

  it("does not let a reviewer decide on a business they belong to", async () => {
    const owner = await register("Amina Nakato");
    await prisma.user.update({ where: { id: owner.userId }, data: { platformRole: "PLATFORM_ADMIN" } });
    const businessId = await readyToSubmit(owner);
    await submit(owner, businessId);
    const selfApprove = await owner.agent.post(`/api/businesses/${businessId}/verification/approve`).set("x-csrf-token", owner.csrf);
    expect(selfApprove.status).toBe(403);
    expect(selfApprove.body.error.code).toBe("REVIEWER_CONFLICT");
  });

  it("refuses a document the malware scanner flags and stores nothing", async () => {
    setMalwareScanner({ name: "test", scan: async () => "INFECTED" });
    const owner = await register("Amina Nakato");
    const businessId = await createBusiness(owner);
    const refused = await upload(owner, businessId, "OTHER");
    expect(refused.status).toBe(422);
    expect(refused.body.error.code).toBe("DOCUMENT_REFUSED");
    expect(await prisma.verificationDocument.count()).toBe(0);
  });
});

describe("verification provider webhook", () => {
  async function sessionReference() {
    const owner = await register("Amina Nakato");
    const businessId = await readyToSubmit(owner);
    await submit(owner, businessId);
    const session = await prisma.verificationProviderSession.findFirstOrThrow({ where: { businessId } });
    return { businessId, reference: session.externalReference };
  }

  function post(body: string, signature?: string) {
    const call = request(app).post("/api/webhooks/verification").set("Content-Type", "application/json");
    return signature ? call.set("x-suitrade-signature", signature).send(body) : call.send(body);
  }

  it("rejects unsigned, tampered and stale deliveries", async () => {
    const { reference } = await sessionReference();
    const body = JSON.stringify({ eventId: "evt_000001", reference, status: "COMPLETED_CLEAR" });
    expect((await post(body)).status).toBe(401);
    expect((await post(body, signWebhook(body, "wrong-secret-wrong-secret-wrong-secret"))).status).toBe(401);
    const tampered = body.replace("COMPLETED_CLEAR", "COMPLETED_REVIEW");
    expect((await post(tampered, signWebhook(body, WEBHOOK_SECRET))).status).toBe(401);
    const stale = signWebhook(body, WEBHOOK_SECRET, Math.floor(Date.now() / 1000) - 3600);
    expect((await post(body, stale)).status).toBe(401);
    expect(await prisma.webhookEvent.count()).toBe(0);
  });

  it("records a signed result once, ignores duplicates and never approves the business", async () => {
    const { businessId, reference } = await sessionReference();
    const body = JSON.stringify({ eventId: "evt_000002", reference, status: "COMPLETED_CLEAR", summary: "Simulated: no issues" });
    const first = await post(body, signWebhook(body, WEBHOOK_SECRET));
    expect(first.status).toBe(200);
    expect(first.body.data.applied).toBe(true);
    const duplicate = await post(body, signWebhook(body, WEBHOOK_SECRET));
    expect(duplicate.status).toBe(200);
    expect(duplicate.body.data.duplicate).toBe(true);

    const session = await prisma.verificationProviderSession.findFirstOrThrow({ where: { businessId } });
    expect(session.status).toBe("COMPLETED_CLEAR");
    expect(session.simulated).toBe(true);
    const business = await prisma.business.findUniqueOrThrow({ where: { id: businessId } });
    expect(business.verificationStatus).toBe("SUBMITTED");

    const later = JSON.stringify({ eventId: "evt_000003", reference, status: "FAILED" });
    const ignored = await post(later, signWebhook(later, WEBHOOK_SECRET));
    expect(ignored.body.data.applied).toBe(false);
    expect((await prisma.verificationProviderSession.findFirstOrThrow({ where: { businessId } })).status).toBe("COMPLETED_CLEAR");
  });
});
