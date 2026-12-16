import { randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../../app";
import { prisma } from "../../lib/prisma";
import { resetDatabase } from "../../test/reset-database";

const app = createApp();

function person(name: string) {
  return {
    fullName: name,
    email: `${name.split(" ")[0]?.toLowerCase() ?? "user"}.${randomUUID().slice(0, 8)}@example.com`,
    password: "correct-horse-battery-1",
  };
}

const businessBody = {
  businessName: "Nakato Exports",
  registrationNumber: `UG-${randomUUID().slice(0, 8)}`,
  businessType: "Limited company",
  country: "ug",
  businessAddress: "Plot 12 Kampala Road",
  contactEmail: "office@nakato.example",
  contactPhone: "+256700000000",
  website: "https://nakato.example",
  description: "Coffee exports",
};

async function register(name: string) {
  const agent = request.agent(app);
  const account = person(name);
  const response = await agent.post("/api/auth/register").send(account);
  return {
    agent,
    account,
    csrf: response.body.data.csrfToken as string,
    userId: response.body.data.user.id as string,
  };
}

beforeEach(async () => {
  await resetDatabase();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("businesses and teams", () => {
  it("creates a business for the authenticated user and assigns the owner", async () => {
    const owner = await register("Amina Nakato");
    const created = await owner.agent.post("/api/businesses").set("x-csrf-token", owner.csrf).send(businessBody);
    expect(created.status).toBe(201);
    expect(created.body.data.business.country).toBe("UG");
    expect(created.body.data.business.viewerRole).toBe("OWNER");
    expect(created.body.data.business.ownerId).toBe(owner.userId);
    expect(created.body.data.business.verificationStatus).toBe("NOT_STARTED");

    const stored = await prisma.businessMember.findFirst({
      where: { businessId: created.body.data.business.id as string, userId: owner.userId },
    });
    expect(stored?.role).toBe("OWNER");
    const audit = await prisma.auditLog.findFirst({ where: { action: "business.create" } });
    expect(audit?.actorUserId).toBe(owner.userId);

    const anonymous = await request(app).post("/api/businesses").send(businessBody);
    expect(anonymous.status).toBe(401);
  });

  it("rejects a duplicate registration number and hides another user's business", async () => {
    const owner = await register("Amina Nakato");
    const other = await register("David Okello");
    const number = `REG-${randomUUID().slice(0, 8)}`;
    const first = await owner.agent
      .post("/api/businesses")
      .set("x-csrf-token", owner.csrf)
      .send({ ...businessBody, registrationNumber: number });
    expect(first.status).toBe(201);
    const duplicate = await other.agent
      .post("/api/businesses")
      .set("x-csrf-token", other.csrf)
      .send({ ...businessBody, businessName: "Other Ltd", registrationNumber: number });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.code).toBe("REGISTRATION_IN_USE");

    const businessId = first.body.data.business.id as string;
    const hidden = await other.agent.get(`/api/businesses/${businessId}`);
    expect(hidden.status).toBe(403);
    const team = await other.agent.get(`/api/businesses/${businessId}/members`);
    expect(team.status).toBe(403);

    const mine = await owner.agent.get("/api/businesses/me");
    expect(mine.status).toBe(200);
    expect(mine.body.data.businesses).toHaveLength(1);
    const others = await other.agent.get("/api/businesses");
    expect(others.body.data.businesses).toHaveLength(0);
  });

  it("lets the owner and an administrator edit the profile and blocks a finance officer", async () => {
    const owner = await register("Amina Nakato");
    const finance = await register("David Okello");
    const created = await owner.agent.post("/api/businesses").set("x-csrf-token", owner.csrf).send(businessBody);
    const businessId = created.body.data.business.id as string;
    await prisma.businessMember.create({
      data: { businessId, userId: finance.userId, role: "FINANCE_OFFICER" },
    });

    const denied = await finance.agent
      .patch(`/api/businesses/${businessId}`)
      .set("x-csrf-token", finance.csrf)
      .send({ businessName: "Changed" });
    expect(denied.status).toBe(403);

    const updated = await owner.agent
      .patch(`/api/businesses/${businessId}`)
      .set("x-csrf-token", owner.csrf)
      .send({ businessName: "Nakato Trading" });
    expect(updated.status).toBe(200);
    expect(updated.body.data.business.businessName).toBe("Nakato Trading");
  });

  it("invites a member once, expires the token, and accepts a fresh invitation", async () => {
    const owner = await register("Amina Nakato");
    const colleague = await register("Sara Namakula");
    const created = await owner.agent.post("/api/businesses").set("x-csrf-token", owner.csrf).send(businessBody);
    const businessId = created.body.data.business.id as string;

    const self = await owner.agent
      .post(`/api/businesses/${businessId}/invitations`)
      .set("x-csrf-token", owner.csrf)
      .send({ email: owner.account.email, role: "FINANCE_OFFICER" });
    expect(self.status).toBe(422);
    expect(self.body.error.code).toBe("CANNOT_INVITE_SELF");

    const invited = await owner.agent
      .post(`/api/businesses/${businessId}/invitations`)
      .set("x-csrf-token", owner.csrf)
      .send({ email: colleague.account.email, role: "FINANCE_OFFICER" });
    expect(invited.status).toBe(201);
    const token = invited.body.data.token as string;
    expect(invited.body.data.invitation.email).toBe(colleague.account.email);
    const stored = await prisma.businessInvitation.findFirst({ where: { email: colleague.account.email } });
    expect(stored?.tokenHash).not.toBe(token);

    const duplicate = await owner.agent
      .post(`/api/businesses/${businessId}/invitations`)
      .set("x-csrf-token", owner.csrf)
      .send({ email: colleague.account.email, role: "ADMINISTRATOR" });
    expect(duplicate.status).toBe(409);

    await prisma.businessInvitation.update({
      where: { id: stored?.id },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    const expired = await colleague.agent.post("/api/invitations/accept").set("x-csrf-token", colleague.csrf).send({ token });
    expect(expired.status).toBe(400);
    expect(expired.body.error.code).toBe("INVITATION_EXPIRED");

    const renewed = await owner.agent
      .post(`/api/businesses/${businessId}/invitations`)
      .set("x-csrf-token", owner.csrf)
      .send({ email: colleague.account.email, role: "ADMINISTRATOR" });
    expect(renewed.status).toBe(201);
    const accepted = await colleague.agent
      .post("/api/invitations/accept")
      .set("x-csrf-token", colleague.csrf)
      .send({ token: renewed.body.data.token });
    expect(accepted.status).toBe(200);
    expect(accepted.body.data.member.role).toBe("ADMINISTRATOR");

    const outsider = await register("Peter Outsider");
    const stolen = await outsider.agent
      .post("/api/invitations/accept")
      .set("x-csrf-token", outsider.csrf)
      .send({ token: renewed.body.data.token });
    expect(stolen.status).toBe(400);
  });

  it("protects the owner and lets only an authorized role change team roles", async () => {
    const owner = await register("Amina Nakato");
    const admin = await register("Sara Namakula");
    const finance = await register("David Okello");
    const created = await owner.agent.post("/api/businesses").set("x-csrf-token", owner.csrf).send(businessBody);
    const businessId = created.body.data.business.id as string;
    const adminMember = await prisma.businessMember.create({
      data: { businessId, userId: admin.userId, role: "ADMINISTRATOR" },
    });
    const financeMember = await prisma.businessMember.create({
      data: { businessId, userId: finance.userId, role: "FINANCE_OFFICER" },
    });
    const ownerMember = await prisma.businessMember.findFirstOrThrow({
      where: { businessId, userId: owner.userId },
    });

    const financeChange = await finance.agent
      .patch(`/api/businesses/${businessId}/members/${adminMember.id}`)
      .set("x-csrf-token", finance.csrf)
      .send({ role: "FINANCE_OFFICER" });
    expect(financeChange.status).toBe(403);

    const adminChangesOwner = await admin.agent
      .patch(`/api/businesses/${businessId}/members/${ownerMember.id}`)
      .set("x-csrf-token", admin.csrf)
      .send({ role: "FINANCE_OFFICER" });
    expect(adminChangesOwner.status).toBe(409);
    expect(adminChangesOwner.body.error.code).toBe("OWNER_REQUIRED");

    const ownerChangesFinance = await owner.agent
      .patch(`/api/businesses/${businessId}/members/${financeMember.id}`)
      .set("x-csrf-token", owner.csrf)
      .send({ role: "ADMINISTRATOR" });
    expect(ownerChangesFinance.status).toBe(200);

    const removeOwner = await owner.agent
      .delete(`/api/businesses/${businessId}/members/${ownerMember.id}`)
      .set("x-csrf-token", owner.csrf);
    expect(removeOwner.status).toBe(409);

    const transfer = await owner.agent
      .post(`/api/businesses/${businessId}/transfer-ownership`)
      .set("x-csrf-token", owner.csrf)
      .send({ memberId: adminMember.id });
    expect(transfer.status).toBe(200);
    const record = await prisma.business.findUnique({ where: { id: businessId } });
    expect(record?.ownerId).toBe(admin.userId);
    const previous = await prisma.businessMember.findUnique({ where: { id: ownerMember.id } });
    expect(previous?.role).toBe("ADMINISTRATOR");
  });

  it("lets only platform administrators see the review queue and refuses decisions with nothing submitted", async () => {
    const owner = await register("Amina Nakato");
    const reviewer = await register("Platform Admin");
    await prisma.user.update({ where: { id: reviewer.userId }, data: { platformRole: "PLATFORM_ADMIN" } });
    const created = await owner.agent.post("/api/businesses").set("x-csrf-token", owner.csrf).send(businessBody);
    const businessId = created.body.data.business.id as string;

    expect((await owner.agent.get("/api/verifications")).status).toBe(403);
    expect((await reviewer.agent.get("/api/verifications")).status).toBe(200);
    const ownerApproves = await owner.agent
      .post(`/api/businesses/${businessId}/verification/approve`)
      .set("x-csrf-token", owner.csrf);
    expect(ownerApproves.status).toBe(403);
    const nothingSubmitted = await reviewer.agent
      .post(`/api/businesses/${businessId}/verification/approve`)
      .set("x-csrf-token", reviewer.csrf);
    expect(nothingSubmitted.status).toBe(409);
    expect(nothingSubmitted.body.error.code).toBe("VERIFICATION_NOT_PENDING");
    const outsider = await register("Peter Outsider");
    expect((await outsider.agent.get(`/api/businesses/${businessId}/verification`)).status).toBe(403);
  });

  it("rejects an invalid wallet address and a duplicate address on the same network", async () => {
    const owner = await register("Amina Nakato");
    const created = await owner.agent.post("/api/businesses").set("x-csrf-token", owner.csrf).send(businessBody);
    const businessId = created.body.data.business.id as string;
    const address = "0x0000000000000000000000000000000000000000000000000000000000000002";

    const invalid = await owner.agent
      .post(`/api/businesses/${businessId}/wallets`)
      .set("x-csrf-token", owner.csrf)
      .send({ walletAddress: "not-a-sui-address", network: "testnet" });
    expect(invalid.status).toBe(422);
    expect(invalid.body.error.code).toBe("INVALID_WALLET");

    const secret = await owner.agent
      .post(`/api/businesses/${businessId}/wallets`)
      .set("x-csrf-token", owner.csrf)
      .send({ walletAddress: address, network: "testnet", privateKey: "secret" });
    expect(secret.status).toBe(422);

    const linked = await owner.agent
      .post(`/api/businesses/${businessId}/wallets`)
      .set("x-csrf-token", owner.csrf)
      .send({ walletAddress: address, network: "testnet" });
    expect(linked.status).toBe(201);
    expect(linked.body.data.wallet.isVerified).toBe(false);
    expect(linked.body.data.wallet.network).toBe("testnet");

    const duplicate = await owner.agent
      .post(`/api/businesses/${businessId}/wallets`)
      .set("x-csrf-token", owner.csrf)
      .send({ walletAddress: address, network: "testnet" });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error.code).toBe("WALLET_IN_USE");

    const mainnet = await owner.agent
      .post(`/api/businesses/${businessId}/wallets`)
      .set("x-csrf-token", owner.csrf)
      .send({ walletAddress: address, network: "mainnet" });
    expect(mainnet.status).toBe(201);

    const other = await register("David Okello");
    expect((await other.agent.get(`/api/businesses/${businessId}/wallets`)).status).toBe(403);

    const challenge = await owner.agent
      .post(`/api/businesses/${businessId}/wallets/${linked.body.data.wallet.id}/challenge`)
      .set("x-csrf-token", owner.csrf);
    expect(challenge.status).toBe(201);
    const failed = await owner.agent
      .post(`/api/businesses/${businessId}/wallets/${linked.body.data.wallet.id}/verify`)
      .set("x-csrf-token", owner.csrf)
      .send({ nonce: challenge.body.data.challenge.nonce, signature: "A".repeat(64) });
    expect(failed.status).toBe(400);
    expect(failed.body.error.code).toBe("WALLET_VERIFICATION_FAILED");
    const still = await prisma.wallet.findUnique({ where: { id: linked.body.data.wallet.id as string } });
    expect(still?.isVerified).toBe(false);
  });
});
