"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ApiError, api } from "@/lib/api";
import { Button } from "@/components/ui/button";

const TOKEN = /^[A-Za-z0-9_-]{43}$/;

type State = { kind: "reading" } | { kind: "missing" } | { kind: "working" } | { kind: "done" } | { kind: "failed"; message: string };

/** Confirms the email address from the link. The token is in the URL fragment and is removed from history at once. */
export function VerifyEmail() {
  const [state, setState] = useState<State>({ kind: "reading" });

  useEffect(() => {
    const token = new URLSearchParams(window.location.hash.slice(1)).get("token");
    window.history.replaceState(null, "", window.location.pathname);
    if (!token || !TOKEN.test(token)) {
      setState({ kind: "missing" });
      return;
    }
    setState({ kind: "working" });
    api("/api/auth/email/verify", { method: "POST", body: JSON.stringify({ token }) })
      .then(() => setState({ kind: "done" }))
      .catch((error: unknown) =>
        setState({ kind: "failed", message: error instanceof ApiError ? error.message : "The email address could not be confirmed" }),
      );
  }, []);

  if (state.kind === "reading" || state.kind === "working") {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Confirming your email address…
      </p>
    );
  }
  if (state.kind === "done") {
    return (
      <div className="space-y-4">
        <p role="status" className="text-sm">
          Your email address is confirmed.
        </p>
        <Link href="/dashboard" className="text-sm font-medium text-primary underline-offset-4 hover:underline">
          Continue
        </Link>
      </div>
    );
  }
  return (
    <div className="space-y-4">
      <p role="alert" className="text-sm text-destructive">
        {state.kind === "missing" ? "This link is incomplete. Open the link from the email again." : state.message}
      </p>
      <p className="text-sm text-muted-foreground">Signed in? Ask for a new link from the onboarding page.</p>
    </div>
  );
}

export function ResendEmailButton() {
  const [message, setMessage] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={pending}
        onClick={async () => {
          setPending(true);
          try {
            const result = await api<{ message: string }>("/api/auth/email/resend", { method: "POST" });
            setMessage(result.message);
          } catch (error) {
            setMessage(error instanceof ApiError ? error.message : "The link could not be sent");
          } finally {
            setPending(false);
          }
        }}
      >
        {pending ? "Sending" : "Send a new confirmation link"}
      </Button>
      {message ? (
        <p role="status" className="text-sm text-muted-foreground">
          {message}
        </p>
      ) : null}
    </div>
  );
}
