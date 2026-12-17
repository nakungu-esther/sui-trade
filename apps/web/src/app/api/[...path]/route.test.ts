import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "./route";

/** Runs the real route handler with fetch replaced, and returns the request it sent to the API. */
async function forward(method: "GET" | "POST", path: string[], headers: Record<string, string>) {
  const calls: Array<{ url: string; headers: Headers }> = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: URL | string, init?: RequestInit) => {
      calls.push({ url: String(url), headers: new Headers(init?.headers) });
      return new Response(JSON.stringify({ success: true }), {
        status: 200,
        headers: { "content-type": "application/json", "set-cookie": "st_session=new; Path=/; HttpOnly" },
      });
    }),
  );
  const request = new NextRequest(`http://localhost:3000/api/${path.join("/")}?a=1`, {
    method,
    headers,
    ...(method === "POST" ? { body: JSON.stringify({ email: "x@example.com", password: "wrong-password-1" }) } : {}),
  });
  const handler = method === "GET" ? GET : POST;
  const response = await handler(request, { params: Promise.resolve({ path }) });
  const call = calls[0];
  if (!call) throw new Error("The handler did not call the API");
  return { call, response };
}

beforeEach(() => {
  process.env.API_URL = "http://api.internal:4000";
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.WEB_TRUSTED_PROXY_HOPS;
});

describe("API proxy route", () => {
  it("does not forward a client-supplied x-forwarded-for when no proxy is trusted", async () => {
    const { call } = await forward("POST", ["auth", "login"], { "content-type": "application/json", "x-forwarded-for": "203.0.113.77" });
    expect(call.url).toBe("http://api.internal:4000/api/auth/login?a=1");
    expect(call.headers.has("x-forwarded-for")).toBe(false);
  });

  it("forwards only the address appended by the trusted reverse proxy", async () => {
    process.env.WEB_TRUSTED_PROXY_HOPS = "1";
    const { call } = await forward("POST", ["auth", "login"], {
      "content-type": "application/json",
      "x-forwarded-for": "203.0.113.77, 198.51.100.7",
      "x-real-ip": "203.0.113.77",
    });
    expect(call.headers.get("x-forwarded-for")).toBe("198.51.100.7");
    expect(call.headers.has("x-real-ip")).toBe(false);
  });

  it("sends the API the same address however the client rotates the header", async () => {
    process.env.WEB_TRUSTED_PROXY_HOPS = "1";
    const forwarded = new Set<string | null>();
    for (const spoof of ["203.0.113.1", "203.0.113.2", "10.0.0.1", "unknown"]) {
      const { call } = await forward("POST", ["auth", "login"], { "x-forwarded-for": `${spoof}, 198.51.100.7` });
      forwarded.add(call.headers.get("x-forwarded-for"));
    }
    expect([...forwarded]).toEqual(["198.51.100.7"]);
  });

  it("still passes the session cookie and CSRF header, and returns the API's cookies", async () => {
    const { call, response } = await forward("GET", ["auth", "me"], { cookie: "st_session=abc.def.ghi", "x-csrf-token": "csrf" });
    expect(call.headers.get("cookie")).toBe("st_session=abc.def.ghi");
    expect(call.headers.get("x-csrf-token")).toBe("csrf");
    expect(response.headers.getSetCookie()).toEqual(["st_session=new; Path=/; HttpOnly"]);
  });
});
