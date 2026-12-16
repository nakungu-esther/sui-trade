import { describe, expect, it } from "vitest";
import { loginSchema, registerSchema } from "./auth";

describe("registerSchema", () => {
  it("normalizes a valid registration", () => {
    const parsed = registerSchema.parse({
      fullName: "  Amina Nakato  ",
      email: " Amina@Example.com ",
      password: "correct-horse-battery-1",
    });
    expect(parsed).toEqual({
      fullName: "Amina Nakato",
      email: "amina@example.com",
      password: "correct-horse-battery-1",
    });
  });

  it("rejects a short password, an invalid email, and unknown fields", () => {
    expect(registerSchema.safeParse({ fullName: "Amina Nakato", email: "amina@example.com", password: "short1" }).success).toBe(false);
    expect(registerSchema.safeParse({ fullName: "Amina Nakato", email: "not-an-email", password: "correct-horse-battery-1" }).success).toBe(false);
    expect(registerSchema.safeParse({ fullName: "Amina\nNakato", email: "amina@example.com", password: "correct-horse-battery-1" }).success).toBe(false);
    expect(
      registerSchema.safeParse({
        fullName: "Amina Nakato",
        email: "amina@example.com",
        password: "correct-horse-battery-1",
        role: "PLATFORM_ADMIN",
      }).success,
    ).toBe(false);
  });
});

describe("loginSchema", () => {
  it("accepts a password that would fail the registration policy", () => {
    expect(loginSchema.safeParse({ email: "amina@example.com", password: "short" }).success).toBe(true);
  });
});
