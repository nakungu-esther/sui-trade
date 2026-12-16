import type { Metadata } from "next";
import { AuthFrame } from "@/features/auth/auth-frame";
import { ForgotPasswordForm } from "@/features/auth/password-reset";

export const metadata: Metadata = { title: "Reset password", robots: { index: false, follow: false } };

export default function ForgotPasswordPage() {
  return (
    <AuthFrame title="Reset your password" lede="Enter the email you sign in with. We will send a link to choose a new password.">
      <ForgotPasswordForm />
    </AuthFrame>
  );
}
