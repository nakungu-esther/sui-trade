import type { Metadata } from "next";
import { RegisterForm } from "@/features/auth/auth-form";
import { AuthFrame } from "@/features/auth/auth-frame";
import { safeNextPath } from "@/lib/redirects";

export const metadata: Metadata = { title: "Create account" };

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/** A signed-in visitor does not reach this page: proxy.ts sends them to /home first. */
export default async function RegisterPage({ searchParams }: Props) {
  const raw = (await searchParams).next;
  const next = safeNextPath(Array.isArray(raw) ? undefined : raw);
  return (
    <AuthFrame title="Create your account" lede="This is a personal login. A business profile is added after the account exists.">
      <RegisterForm next={next} />
    </AuthFrame>
  );
}
