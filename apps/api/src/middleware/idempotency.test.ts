import { randomUUID } from "node:crypto";
import cookieParser from "cookie-parser";
import express from "express";
import request from "supertest";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../app";
import { prisma } from "../lib/prisma";
import { resetDatabase } from "../test/reset-database";
import { authenticate } from "./authenticate";
import { csrfMiddleware } from "./csrf";
import { errorHandler } from "./error-handler";
import { hashIdempotentRequest, idempotencyMiddleware } from "./idempotency";

const app = createApp();
let calls = 0;

function harness() {
  const server = express();
  server.use(express.json());
  server.use(cookieParser());
  server.post("/api/echo", authenticate, csrfMiddleware, idempotencyMiddleware, (req, res) => {
    calls += 1;
    res.status(201).json({ success: true, data: { calls, name: req.body.name } });
  });
  server.use(errorHandler);
  return server;
}

function cookieHeader(value: string | string[] | undefined): string {
  const cookies = Array.isArray(value) ? value : value ? [value] : [];
  return cookies.map((cookie) => cookie.split(";")[0] ?? "").join("; ");
}

beforeEach(async () => {
  calls = 0;
  await resetDatabase();
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("idempotency", () => {
  it("hashes object keys in a stable order", () => {
    expect(hashIdempotentRequest("POST", "/api/echo", { b: 1, a: 2 })).toBe(
      hashIdempotentRequest("POST", "/api/echo", { a: 2, b: 1 }),
    );
  });

  it("replays a stored response and rejects a different body for the same key", async () => {
    const registered = await request(app).post("/api/auth/register").send({
      fullName: "Amina Nakato",
      email: `amina.${randomUUID().slice(0, 8)}@example.com`,
      password: "correct-horse-battery-1",
    });
    const server = harness();
    const cookie = cookieHeader(registered.headers["set-cookie"]);
    const csrf = registered.body.data.csrfToken as string;
    const key = `payment-${randomUUID()}`;

    const first = await request(server)
      .post("/api/echo")
      .set("cookie", cookie)
      .set("x-csrf-token", csrf)
      .set("idempotency-key", key)
      .send({ name: "Nakato Exports" });
    expect(first.status).toBe(201);
    expect(first.body.data.calls).toBe(1);

    const replay = await request(server)
      .post("/api/echo")
      .set("cookie", cookie)
      .set("x-csrf-token", csrf)
      .set("idempotency-key", key)
      .send({ name: "Nakato Exports" });
    expect(replay.status).toBe(201);
    expect(replay.headers["idempotency-replayed"]).toBe("true");
    expect(replay.body.data.calls).toBe(1);
    expect(calls).toBe(1);

    const conflict = await request(server)
      .post("/api/echo")
      .set("cookie", cookie)
      .set("x-csrf-token", csrf)
      .set("idempotency-key", key)
      .send({ name: "Different payload" });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe("IDEMPOTENCY_CONFLICT");
  });
});
