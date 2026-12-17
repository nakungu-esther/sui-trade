import type { Metadata } from "next";
import { Suspense } from "react";
import { HomeRedirect, RedirectingNotice } from "@/features/auth/home-redirect";

export const metadata: Metadata = { title: "Signing in", robots: { index: false } };

/** The landing route after sign-in: sends each user to the workspace for their role, or to a safe `next`. */
export default function HomePage() {
  return (
    <Suspense fallback={<RedirectingNotice />}>
      <HomeRedirect />
    </Suspense>
  );
}
