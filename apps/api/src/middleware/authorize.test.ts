import { randomUUID } from "node:crypto";
import cookieParser from "cookie-parser";
import express from "express";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../app";
import { prisma } from "../lib/prisma";
import { resetDatabase } from "../test/reset-database";
import { authenticate } from "./authenticate";
import { requireBusinessPermission, requireBusinessRole } from "./authorize";
import { errorHandler } from "./error-handler";

const app = createApp();

function harness() {
  const server = express();
  server.use(cookieParser());
  server.get(
    "/api/businesses/:businessId/staff",
    authenticate,
    requireBusinessRole("OWNER", "ADMINISTRATOR"),
    (_req, res) => {
      res.json({ success: true, data: { ok: true } });
    },
  );
  server.get(
    "/api/businesses/:businessId/reports",
    authenticate,
    requireBusinessPermission("report:view"),
    (_req, res) => {
      res.json({ success: true, data: { ok: true } });
    },
  );
  server.use(errorHandler);
  return server;
}

function cookieHeader(value: string | string[] | undefined): string {
  const cookies = Array.isArray(value) ? value : value ? [value] : [];
  return cookies.map((cookie) => cookie.split(";")[0] ?? "").join("; ");
}

async function register(fullName: string) {
  const response = await request(app).post("/api/auth/register").send({
    fullName,
    email: `${fullName.split(" ")[0]?.toLowerCase() ?? "user"}.${randomUUID().slice(0, 8)}@example.com`,
    password: "correct-horse-battery-1",
  });
  return response;
}

beforeEach(async () => {
  await resetDatabase();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("business authorization", () => {
  it("allows the owner to manage staff and denies other roles, including a platform administrator who is not a member", async () => {
    const owner = await register("Amina Nakato");
    const finance = await register("David Okello");
    const administrator = await register("Sara Namakula");
    const outsider = await register("Peter Outsider");
    const admin = await register("Platform Admin");
    expect(owner.status).toBe(201);

    const business = await prisma.business.create({
      data: {
        ownerId: owner.body.data.user.id as string,
        businessName: "Nakato Exports",
        legalName: "Nakato Exports Ltd",
        country: "UG",
        businessType: "Limited company",
        members: {
          create: [
            { userId: owner.body.data.user.id as string, role: "OWNER" },
            { userId: administrator.body.data.user.id as string, role: "ADMINISTRATOR" },
            { userId: finance.body.data.user.id as string, role: "FINANCE_OFFICER" },
          ],
        },
      },
    });
    await prisma.user.update({
      where: { id: admin.body.data.user.id as string },
      data: { platformRole: "PLATFORM_ADMIN" },
    });

    const server = harness();
    const path = `/api/businesses/${business.id}/staff`;

    const ownerResponse = await request(server).get(path).set("cookie", cookieHeader(owner.headers["set-cookie"]));
    expect(ownerResponse.status).toBe(200);

    const administratorResponse = await request(server)
      .get(path)
      .set("cookie", cookieHeader(administrator.headers["set-cookie"]));
    expect(administratorResponse.status).toBe(200);

    const financeResponse = await request(server).get(path).set("cookie", cookieHeader(finance.headers["set-cookie"]));
    expect(financeResponse.status).toBe(403);

    const financeReport = await request(server)
      .get(`/api/businesses/${business.id}/reports`)
      .set("cookie", cookieHeader(finance.headers["set-cookie"]));
    expect(financeReport.status).toBe(200);

    const outsiderResponse = await request(server).get(path).set("cookie", cookieHeader(outsider.headers["set-cookie"]));
    expect(outsiderResponse.status).toBe(403);

    const adminResponse = await request(server).get(path).set("cookie", cookieHeader(admin.headers["set-cookie"]));
    expect(adminResponse.status).toBe(403);

    const anonymous = await request(server).get(path);
    expect(anonymous.status).toBe(401);
  });
});
