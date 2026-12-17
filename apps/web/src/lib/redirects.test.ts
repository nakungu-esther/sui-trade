import { describe, expect, it } from "vitest";
import { authPageHref, homeHref, landingPathFor, loginHref, postLoginDestination, safeNextPath } from "./redirects";

describe("safeNextPath", () => {
  it.each([
    ["/invoices", "/invoices"],
    ["/invoices/123?tab=items#lines", "/invoices/123?tab=items#lines"],
    ["/businesses/abc/team", "/businesses/abc/team"],
    ["/risk/cases?status=OPEN", "/risk/cases?status=OPEN"],
    ["/dashboard/developers", "/dashboard/developers"],
    ["/a/../dashboard", "/dashboard"],
  ])("keeps the same-site path %s", (raw, expected) => {
    expect(safeNextPath(raw)).toBe(expected);
  });

  it.each([
    ["absolute https URL", "https://evil.example/steal"],
    ["absolute http URL", "http://evil.example"],
    ["protocol-relative URL", "//evil.example/path"],
    ["backslash host", "/\\evil.example"],
    ["double backslash", "\\\\evil.example"],
    ["javascript: scheme", "javascript:alert(1)"],
    ["data: scheme", "data:text/html,hi"],
    ["relative path", "dashboard"],
    ["tab inside the host part", "/\t/evil.example"],
    ["newline", "/dashboard\nSet-Cookie: x"],
    ["null byte", "/dashboard\u0000"],
    ["dot segment that normalises to //", "/.//evil.example"],
    ["parent segment that normalises to //", "/..//evil.example"],
    ["the login page", "/login"],
    ["the login page with a query", "/login?next=/dashboard"],
    ["the register page", "/register"],
    ["the landing route itself", "/home?next=/dashboard"],
    ["an API path", "/api/auth/me"],
    ["empty", ""],
    ["too long", `/${"a".repeat(2048)}`],
  ])("refuses %s", (_label, raw) => {
    expect(safeNextPath(raw)).toBeNull();
  });

  it("refuses values that are not strings", () => {
    expect(safeNextPath(null)).toBeNull();
    expect(safeNextPath(undefined)).toBeNull();
    expect(safeNextPath(["/dashboard"])).toBeNull();
    expect(safeNextPath(42)).toBeNull();
  });

  it("keeps an encoded slash as a path on this site", () => {
    const result = safeNextPath("/%2F%2Fevil.example");
    expect(result).toBe("/%2F%2Fevil.example");
    expect(result?.startsWith("//")).toBe(false);
  });

  it("does not treat a lookalike prefix as blocked", () => {
    expect(safeNextPath("/homework")).toBe("/homework");
    expect(safeNextPath("/login-help")).toBe("/login-help");
  });
});

describe("landing pages", () => {
  it("sends platform administrators and risk reviewers to the administration workspace", () => {
    expect(landingPathFor("PLATFORM_ADMIN")).toBe("/risk");
    expect(landingPathFor("RISK_REVIEWER")).toBe("/risk");
  });

  it("sends business users to the business dashboard", () => {
    expect(landingPathFor("USER")).toBe("/dashboard");
  });

  it("prefers a safe next path over the role's landing page", () => {
    expect(postLoginDestination("USER", "/invoices/42")).toBe("/invoices/42");
    expect(postLoginDestination("PLATFORM_ADMIN", "/reviews")).toBe("/reviews");
  });

  it("falls back to the role's landing page when next is unsafe or missing", () => {
    expect(postLoginDestination("USER", "https://evil.example")).toBe("/dashboard");
    expect(postLoginDestination("RISK_REVIEWER", "//evil.example")).toBe("/risk");
    expect(postLoginDestination("PLATFORM_ADMIN", null)).toBe("/risk");
  });
});

describe("login and home links", () => {
  it("carries a safe next, encoded", () => {
    expect(loginHref("/invoices/42?tab=items")).toBe("/login?next=%2Finvoices%2F42%3Ftab%3Ditems");
    expect(homeHref("/team")).toBe("/home?next=%2Fteam");
  });

  it("drops an unsafe next", () => {
    expect(loginHref("https://evil.example")).toBe("/login");
    expect(homeHref("//evil.example")).toBe("/home");
    expect(homeHref(null)).toBe("/home");
  });
});

describe("switching between sign-in and registration", () => {
  it("keeps a safe next on both pages", () => {
    expect(authPageHref("/register", "/invoices/42")).toBe("/register?next=%2Finvoices%2F42");
    expect(authPageHref("/login", "/team")).toBe("/login?next=%2Fteam");
  });

  it("drops an unsafe next", () => {
    expect(authPageHref("/register", "https://evil.example")).toBe("/register");
    expect(authPageHref("/login", "//evil.example")).toBe("/login");
    expect(authPageHref("/login", null)).toBe("/login");
  });
});
