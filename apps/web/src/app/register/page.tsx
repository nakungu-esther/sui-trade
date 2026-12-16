import type { Metadata } from "next";
import { RegisterForm } from "@/features/auth/auth-form";
import { AuthFrame } from "@/features/auth/auth-frame";

export const metadata: Metadata = { title: "Create account" };

export default function RegisterPage() {
  return (
    <AuthFrame title="Create your account" lede="This is a personal login. A business profile is added after the account exists.">
      <RegisterForm />
    </AuthFrame>
  );
}
