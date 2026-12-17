import { describe, expect, it } from "vitest";
import { clientAddressFrom, normaliseAddress, trustedProxyHops, upstreamRequestHeaders } from "./forwarded";

describe("trustedProxyHops", () => {
  it.each([
    [undefined, 0],
    ["", 0],
    ["0", 0],
    ["1", 1],
    ["2", 2],
    ["5", 5],
    ["6", 0],
    ["-1", 0],
    ["1.5", 0],
    ["one", 0],
  ])("reads %s as %i", (raw, expected) => {
    expect(trustedProxyHops(raw)).toBe(expected);
  });
});

describe("normaliseAddress", () => {
  it.each([
    ["198.51.100.7", "198.51.100.7"],
    [" 198.51.100.7 ", "198.51.100.7"],
    ["198.51.100.7:5123", "198.51.100.7"],
    ["2001:db8::1", "2001:db8::1"],
    ["[2001:db8::1]:443", "2001:db8::1"],
    ["::ffff:198.51.100.7", "198.51.100.7"],
  ])("accepts %s", (raw, expected) => {
    expect(normaliseAddress(raw)).toBe(expected);
  });

  it.each(["unknown", "evil.example", "", "198.51.100", "1.2.3.4.5", "<script>", "a".repeat(80)])("refuses %s", (raw) => {
    expect(normaliseAddress(raw)).toBeNull();
  });
});

describe("clientAddressFrom", () => {
  it("claims no address when no proxy is trusted, whatever the client sends", () => {
    expect(clientAddressFrom("203.0.113.9", 0)).toBeNull();
    expect(clientAddressFrom("203.0.113.9, 198.51.100.7", 0)).toBeNull();
  });

  it("takes the address appended by the one trusted proxy, ignoring what the client wrote before it", () => {
    // Client sent "203.0.113.9"; the reverse proxy appended the real peer.
    expect(clientAddressFrom("203.0.113.9, 198.51.100.7", 1)).toBe("198.51.100.7");
    expect(clientAddressFrom("1.1.1.1, 2.2.2.2, 3.3.3.3, 198.51.100.7", 1)).toBe("198.51.100.7");
  });

  it("counts from the right for several trusted proxies", () => {
    // client-written, real client (appended by the CDN), CDN address (appended by the load balancer)
    expect(clientAddressFrom("203.0.113.9, 198.51.100.7, 10.0.0.5", 2)).toBe("198.51.100.7");
  });

  it("claims nothing when the chain is shorter than the configured proxies", () => {
    expect(clientAddressFrom("198.51.100.7", 2)).toBeNull();
    expect(clientAddressFrom("", 1)).toBeNull();
    expect(clientAddressFrom(null, 1)).toBeNull();
  });

  it("claims nothing when the trusted entry is not an IP address", () => {
    expect(clientAddressFrom("198.51.100.7, unknown", 1)).toBeNull();
  });
});

describe("upstreamRequestHeaders", () => {
  function incoming(extra: Record<string, string>) {
    return new Headers({
      cookie: "st_session=abc",
      "content-type": "application/json",
      "x-csrf-token": "token",
      host: "app.example.com",
      connection: "keep-alive",
      ...extra,
    });
  }

  it("never passes client-supplied address headers on", () => {
    const headers = upstreamRequestHeaders(
      incoming({
        "x-forwarded-for": "203.0.113.9",
        forwarded: "for=203.0.113.9",
        "x-real-ip": "203.0.113.9",
        "true-client-ip": "203.0.113.9",
        "cf-connecting-ip": "203.0.113.9",
      }),
      0,
    );
    for (const name of ["x-forwarded-for", "forwarded", "x-real-ip", "true-client-ip", "cf-connecting-ip"]) {
      expect(headers.has(name)).toBe(false);
    }
  });

  it("forwards exactly one trusted address", () => {
    const headers = upstreamRequestHeaders(incoming({ "x-forwarded-for": "203.0.113.9, 10.9.9.9, 198.51.100.7" }), 1);
    expect(headers.get("x-forwarded-for")).toBe("198.51.100.7");
  });

  it("keeps the session cookie, CSRF token and content type, and drops hop-by-hop headers", () => {
    const headers = upstreamRequestHeaders(incoming({}), 1);
    expect(headers.get("cookie")).toBe("st_session=abc");
    expect(headers.get("x-csrf-token")).toBe("token");
    expect(headers.get("content-type")).toBe("application/json");
    expect(headers.has("host")).toBe(false);
    expect(headers.has("connection")).toBe(false);
  });

  it("gives every spoofed value the same upstream address (the bypass that was confirmed)", () => {
    const seen = new Set<string | null>();
    for (let i = 1; i <= 20; i += 1) {
      const headers = upstreamRequestHeaders(incoming({ "x-forwarded-for": `203.0.113.${i}, 198.51.100.7` }), 1);
      seen.add(headers.get("x-forwarded-for"));
    }
    expect([...seen]).toEqual(["198.51.100.7"]);
  });
});
