import type { Metadata } from "next";
import { LoginForm } from "@/features/auth/auth-form";
import { AuthFrame } from "@/features/auth/auth-frame";

export const metadata: Metadata = { title: "Sign in" };

export default function LoginPage() {
  return (
    <AuthFrame
      title="Welcome back"
      lede="Sign in to the account that will own your business profile."
    >
      <LoginForm />
    </AuthFrame>
  );
}
