import type { Metadata } from "next";
import { AuthFrame } from "@/features/auth/auth-frame";
import { ResetPasswordForm } from "@/features/auth/password-reset";

export const metadata: Metadata = {
  title: "Choose a new password",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function ResetPasswordPage() {
  return (
    <AuthFrame title="Choose a new password" lede="Saving a new password signs out every session on every device.">
      <ResetPasswordForm />
    </AuthFrame>
  );
}
