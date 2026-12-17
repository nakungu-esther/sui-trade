import type { Metadata } from "next";
import { LoginForm } from "@/features/auth/auth-form";
import { AuthFrame } from "@/features/auth/auth-frame";
import { safeNextPath } from "@/lib/redirects";

export const metadata: Metadata = { title: "Sign in" };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/** A signed-in visitor does not reach this page: proxy.ts sends them to /home first. */
export default async function LoginPage({ searchParams }: Props) {
  const raw = (await searchParams).next;
  const next = safeNextPath(Array.isArray(raw) ? undefined : raw);
  return (
    <AuthFrame
      title="Welcome back"
      lede="Sign in to the account that will own your business profile."
    >
      <LoginForm next={next} />
    </AuthFrame>
  );
}
