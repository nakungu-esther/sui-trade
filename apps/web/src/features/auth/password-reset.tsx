"use client";

import {
  passwordResetFormSchema,
  passwordResetRequestSchema,
  type PasswordResetRequestInput,
} from "@suitrade/validation";
import { zodResolver } from "@hookform/resolvers/zod";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import type { z } from "zod";
import { ApiError, api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

type ResetFormInput = z.infer<typeof passwordResetFormSchema>;

function FieldError({ message }: { message?: string }) {
  if (!message) return null;
  return <p className="text-sm text-destructive">{message}</p>;
}

export function ForgotPasswordForm() {
  const [done, setDone] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const form = useForm<PasswordResetRequestInput>({
    resolver: zodResolver(passwordResetRequestSchema),
    defaultValues: { email: "" },
  });

  async function onSubmit(values: PasswordResetRequestInput) {
    setFormError(null);
    try {
      const result = await api<{ message: string }>("/api/auth/password-reset/request", {
        method: "POST",
        body: JSON.stringify(values),
      });
      setDone(result.message);
    } catch (error) {
      setFormError(error instanceof ApiError ? error.message : "The request could not be sent");
    }
  }

  if (done) {
    return (
      <div className="space-y-4">
        <p role="status" className="text-sm">
          {done} Check your inbox. The link works once and expires soon.
        </p>
        <Link href="/login" className="text-sm font-medium text-primary underline-offset-4 hover:underline">
          Back to sign in
        </Link>
      </div>
    );
  }

  return (
    <form className="space-y-4" onSubmit={form.handleSubmit(onSubmit)} noValidate>
      <div className="space-y-2">
        <Label htmlFor="email">Email</Label>
        <Input id="email" type="email" autoComplete="email" aria-invalid={Boolean(form.formState.errors.email)} {...form.register("email")} />
        <FieldError message={form.formState.errors.email?.message} />
      </div>
      {formError ? (
        <p role="alert" className="text-sm text-destructive">
          {formError}
        </p>
      ) : null}
      <Button type="submit" className="w-full" disabled={form.formState.isSubmitting}>
        {form.formState.isSubmitting ? "Sending" : "Send reset link"}
      </Button>
      <p className="text-sm text-muted-foreground">
        Remembered it?{" "}
        <Link href="/login" className="font-medium text-primary underline-offset-4 hover:underline">
          Sign in
        </Link>
      </p>
    </form>
  );
}

const TOKEN = /^[A-Za-z0-9_-]{43}$/;

export function ResetPasswordForm() {
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const [done, setDone] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const form = useForm<ResetFormInput>({
    resolver: zodResolver(passwordResetFormSchema),
    defaultValues: { password: "", confirmPassword: "" },
  });

  // The token arrives in the URL fragment. Read it once, then remove it from the address bar and history.
  useEffect(() => {
    const value = new URLSearchParams(window.location.hash.slice(1)).get("token");
    window.history.replaceState(null, "", window.location.pathname);
    setToken(value && TOKEN.test(value) ? value : null);
  }, []);

  async function onSubmit(values: ResetFormInput) {
    if (!token) return;
    setFormError(null);
    try {
      await api("/api/auth/password-reset/confirm", {
        method: "POST",
        body: JSON.stringify({ token, password: values.password }),
      });
      setDone(true);
    } catch (error) {
      setFormError(error instanceof ApiError ? error.message : "The password could not be reset");
    }
  }

  if (token === undefined) return null;
  if (token === null) {
    return (
      <div className="space-y-4">
        <p role="alert" className="text-sm text-destructive">
          This reset link is incomplete. Open the link from the email again, or ask for a new one.
        </p>
        <Link href="/forgot-password" className="text-sm font-medium text-primary underline-offset-4 hover:underline">
          Ask for a new link
        </Link>
      </div>
    );
  }
  if (done) {
    return (
      <div className="space-y-4">
        <p role="status" className="text-sm">
          Your password was changed and every session was signed out. Sign in with the new password.
        </p>
        <Link href="/login" className="text-sm font-medium text-primary underline-offset-4 hover:underline">
          Sign in
        </Link>
      </div>
    );
  }

  return (
    <form className="space-y-4" onSubmit={form.handleSubmit(onSubmit)} noValidate>
      <div className="space-y-2">
        <Label htmlFor="password">New password</Label>
        <Input id="password" type="password" autoComplete="new-password" aria-invalid={Boolean(form.formState.errors.password)} {...form.register("password")} />
        <FieldError message={form.formState.errors.password?.message} />
        <p className="text-xs text-muted-foreground">At least 12 characters, with one letter and one number.</p>
      </div>
      <div className="space-y-2">
        <Label htmlFor="confirmPassword">Confirm new password</Label>
        <Input id="confirmPassword" type="password" autoComplete="new-password" aria-invalid={Boolean(form.formState.errors.confirmPassword)} {...form.register("confirmPassword")} />
        <FieldError message={form.formState.errors.confirmPassword?.message} />
      </div>
      {formError ? (
        <p role="alert" className="text-sm text-destructive">
          {formError}{" "}
          <Link href="/forgot-password" className="underline">
            Ask for a new link
          </Link>
        </p>
      ) : null}
      <Button type="submit" className="w-full" disabled={form.formState.isSubmitting}>
        {form.formState.isSubmitting ? "Saving" : "Set new password"}
      </Button>
    </form>
  );
}
