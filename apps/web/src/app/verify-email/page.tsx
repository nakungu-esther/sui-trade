import type { Metadata } from "next";
import { AuthFrame } from "@/features/auth/auth-frame";
import { VerifyEmail } from "@/features/auth/email-verification";

export const metadata: Metadata = {
  title: "Confirm your email",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function VerifyEmailPage() {
  return (
    <AuthFrame title="Confirm your email" lede="Confirming your address lets you submit a business for review.">
      <VerifyEmail />
    </AuthFrame>
  );
}
