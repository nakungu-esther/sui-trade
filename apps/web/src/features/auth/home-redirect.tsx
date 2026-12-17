"use client";

import type { AuthSession } from "@suitrade/types";
import { useQuery } from "@tanstack/react-query";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect } from "react";
import { api } from "@/lib/api";
import { loginHref, postLoginDestination, safeNextPath } from "@/lib/redirects";

export function RedirectingNotice() {
  return (
    <main className="flex min-h-screen items-center justify-center p-6">
      <p role="status" className="text-sm text-muted-foreground">
        Opening your workspace…
      </p>
    </main>
  );
}

export function HomeRedirect() {
  const router = useRouter();
  const next = safeNextPath(useSearchParams().get("next"));
  const session = useQuery({
    queryKey: ["me"],
    queryFn: () => api<AuthSession>("/api/auth/me"),
  });

  useEffect(() => {
    if (session.isError) router.replace(loginHref(next));
    else if (session.data) router.replace(postLoginDestination(session.data.user.platformRole, next));
  }, [router, next, session.isError, session.data]);

  return <RedirectingNotice />;
}
