"use client";

import { changePasswordSchema, type ChangePasswordInput } from "@suitrade/validation";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { ApiError, api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

function errorText(error: unknown, fallback: string): string {
  return error instanceof ApiError ? error.message : fallback;
}

function ChangePassword() {
  const form = useForm<ChangePasswordInput>({
    resolver: zodResolver(changePasswordSchema),
    defaultValues: { currentPassword: "", newPassword: "" },
  });

  async function onSubmit(values: ChangePasswordInput) {
    try {
      await api("/api/auth/password", { method: "POST", body: JSON.stringify(values) });
      form.reset();
      toast.success("Password changed. Other sessions were signed out.");
    } catch (error) {
      form.setError("currentPassword", { message: errorText(error, "The password could not be changed") });
    }
  }

  return (
    <Card className="space-y-4 p-5">
      <div>
        <h2 className="font-medium">Change password</h2>
        <p className="mt-1 text-sm text-muted-foreground">Changing it signs out every other session. This one stays signed in.</p>
      </div>
      <form className="space-y-4" onSubmit={form.handleSubmit(onSubmit)} noValidate>
        <div className="space-y-2">
          <Label htmlFor="currentPassword">Current password</Label>
          <Input id="currentPassword" type="password" autoComplete="current-password" {...form.register("currentPassword")} />
          {form.formState.errors.currentPassword ? (
            <p className="text-sm text-destructive">{form.formState.errors.currentPassword.message}</p>
          ) : null}
        </div>
        <div className="space-y-2">
          <Label htmlFor="newPassword">New password</Label>
          <Input id="newPassword" type="password" autoComplete="new-password" {...form.register("newPassword")} />
          {form.formState.errors.newPassword ? (
            <p className="text-sm text-destructive">{form.formState.errors.newPassword.message}</p>
          ) : (
            <p className="text-xs text-muted-foreground">At least 12 characters, with one letter and one number.</p>
          )}
        </div>
        <Button type="submit" disabled={form.formState.isSubmitting}>
          {form.formState.isSubmitting ? "Saving" : "Change password"}
        </Button>
      </form>
    </Card>
  );
}

function Sessions() {
  const revoke = useMutation({
    mutationFn: () => api<{ revoked: number }>("/api/auth/sessions/revoke-others", { method: "POST" }),
    onSuccess: (result) =>
      toast.success(result.revoked === 1 ? "1 other session signed out" : `${result.revoked} other sessions signed out`),
    onError: (error) => toast.error(errorText(error, "Sessions could not be signed out")),
  });
  return (
    <Card className="flex flex-wrap items-center justify-between gap-4 p-5">
      <div>
        <h2 className="font-medium">Other sessions</h2>
        <p className="mt-1 text-sm text-muted-foreground">Sign out of SuiTrade Africa on every other browser and device.</p>
      </div>
      <Button type="button" variant="outline" disabled={revoke.isPending} onClick={() => revoke.mutate()}>
        {revoke.isPending ? "Signing out" : "Sign out other sessions"}
      </Button>
    </Card>
  );
}

function DataExport() {
  const [busy, setBusy] = useState(false);
  async function download() {
    setBusy(true);
    try {
      const data = await api<unknown>("/api/account/export");
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "suitrade-account-export.json";
      link.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      toast.error(errorText(error, "The export could not be created"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card className="flex flex-wrap items-center justify-between gap-4 p-5">
      <div>
        <h2 className="font-medium">Download your data</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          A JSON file with your profile, memberships, sessions, notifications and activity. Passwords and keys are never included.
        </p>
      </div>
      <Button type="button" variant="outline" disabled={busy} onClick={() => void download()}>
        {busy ? "Preparing" : "Download"}
      </Button>
    </Card>
  );
}

function Deactivate() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const deactivate = useMutation({
    mutationFn: () => api("/api/account/deactivate", { method: "POST", body: JSON.stringify({ password, confirm }) }),
    onSuccess: () => {
      queryClient.clear();
      router.push("/login");
    },
    onError: (error) => toast.error(errorText(error, "The account could not be deactivated")),
  });
  return (
    <Card className="flex flex-wrap items-center justify-between gap-4 border-destructive/40 p-5">
      <div>
        <h2 className="font-medium">Deactivate account</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          You will be signed out and unable to sign in. Records that businesses must keep, such as invoices and the audit trail, are not deleted.
          Transfer ownership of any business you own first.
        </p>
      </div>
      <Button type="button" variant="destructive" onClick={() => setOpen(true)}>
        Deactivate
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogTitle>Deactivate your account</DialogTitle>
          <DialogDescription>Enter your password and type DEACTIVATE to confirm.</DialogDescription>
          <div className="mt-4 space-y-2">
            <Label htmlFor="deactivatePassword">Password</Label>
            <Input id="deactivatePassword" type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} />
          </div>
          <div className="mt-3 space-y-2">
            <Label htmlFor="deactivateConfirm">Type DEACTIVATE</Label>
            <Input id="deactivateConfirm" value={confirm} onChange={(event) => setConfirm(event.target.value)} />
          </div>
          <Button
            className="mt-4"
            type="button"
            variant="destructive"
            disabled={!password || confirm !== "DEACTIVATE" || deactivate.isPending}
            onClick={() => deactivate.mutate()}
          >
            {deactivate.isPending ? "Deactivating" : "Deactivate account"}
          </Button>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

export function SecuritySettings() {
  return (
    <div className="mx-auto max-w-3xl">
      <p className="text-sm font-medium uppercase tracking-[0.16em] text-accent">Settings</p>
      <h1 className="mt-2 font-serif text-4xl">Security and privacy</h1>
      <div className="mt-6 space-y-4">
        <ChangePassword />
        <Sessions />
        <DataExport />
        <Deactivate />
      </div>
    </div>
  );
}
