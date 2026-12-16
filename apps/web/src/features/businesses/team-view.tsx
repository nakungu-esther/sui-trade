"use client";

import type { AuthSession, BusinessInvitationProfile, BusinessMemberProfile, BusinessProfile } from "@suitrade/types";
import { businessRoleLabels } from "@suitrade/shared";
import { inviteMemberSchema, type InviteMemberInput } from "@suitrade/validation";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { ApiError, api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { BusinessNav } from "./business-nav";
import { FieldError, PageError, PageSkeleton } from "./states";

export function TeamView({ businessId }: { businessId: string }) {
  const queryClient = useQueryClient();
  const [inviteLink, setInviteLink] = useState<string | null>(null);
  const [pendingRemoval, setPendingRemoval] = useState<BusinessMemberProfile | null>(null);
  const session = useQuery({ queryKey: ["me"], queryFn: () => api<AuthSession>("/api/auth/me") });
  const business = useQuery({
    queryKey: ["business", businessId],
    queryFn: () => api<{ business: BusinessProfile }>(`/api/businesses/${businessId}`),
  });
  const members = useQuery({
    queryKey: ["members", businessId],
    queryFn: () => api<{ members: BusinessMemberProfile[] }>(`/api/businesses/${businessId}/members`),
  });
  const invitations = useQuery({
    queryKey: ["invitations", businessId],
    queryFn: () => api<{ invitations: BusinessInvitationProfile[] }>(`/api/businesses/${businessId}/invitations`),
    enabled: business.data?.business.viewerRole === "OWNER" || business.data?.business.viewerRole === "ADMINISTRATOR",
  });
  const form = useForm<InviteMemberInput>({
    resolver: zodResolver(inviteMemberSchema),
    defaultValues: { email: "", role: "FINANCE_OFFICER" },
  });
  const canManage = business.data?.business.viewerRole === "OWNER" || business.data?.business.viewerRole === "ADMINISTRATOR";
  const isOwner = session.data?.user.id === business.data?.business.ownerId;

  const invite = useMutation({
    mutationFn: (values: InviteMemberInput) =>
      api<{ acceptUrl: string }>(`/api/businesses/${businessId}/invitations`, {
        method: "POST",
        body: JSON.stringify(values),
      }),
    onSuccess: async (result) => {
      setInviteLink(result.acceptUrl);
      form.reset({ email: "", role: "FINANCE_OFFICER" });
      await queryClient.invalidateQueries({ queryKey: ["invitations", businessId] });
      toast.success("Invitation created");
    },
    onError: (error) => toast.error(error instanceof ApiError ? error.message : "Invitation failed"),
  });

  const remove = useMutation({
    mutationFn: (memberId: string) => api(`/api/businesses/${businessId}/members/${memberId}`, { method: "DELETE" }),
    onSuccess: async () => {
      setPendingRemoval(null);
      await queryClient.invalidateQueries({ queryKey: ["members", businessId] });
      toast.success("Team member removed");
    },
    onError: (error) => toast.error(error instanceof ApiError ? error.message : "Removal failed"),
  });

  const transfer = useMutation({
    mutationFn: (memberId: string) =>
      api(`/api/businesses/${businessId}/transfer-ownership`, {
        method: "POST",
        body: JSON.stringify({ memberId }),
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["business", businessId] });
      await queryClient.invalidateQueries({ queryKey: ["members", businessId] });
      toast.success("Ownership transferred");
    },
    onError: (error) => toast.error(error instanceof ApiError ? error.message : "Transfer failed"),
  });

  return (
    <div className="mx-auto max-w-5xl">
      <p className="text-sm font-medium uppercase tracking-[0.16em] text-accent">Team</p>
      <h1 className="mt-2 font-serif text-4xl">Team management</h1>
      <BusinessNav businessId={businessId} />
      <div className="mt-6 space-y-6">
        {members.isLoading ? <PageSkeleton /> : null}
        {members.isError ? (
          <PageError message={members.error instanceof ApiError ? members.error.message : "The team could not be loaded"} />
        ) : null}
        <Card className="divide-y divide-border">
          {members.data?.members.map((member) => (
            <div key={member.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
              <div>
                <p className="text-sm font-medium">{member.fullName}</p>
                <p className="text-sm text-muted-foreground">{member.email}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm">{businessRoleLabels[member.role]}</span>
                {canManage && member.userId !== business.data?.business.ownerId ? (
                  <Button type="button" variant="outline" size="sm" onClick={() => setPendingRemoval(member)}>
                    Remove
                  </Button>
                ) : null}
                {isOwner && member.userId !== session.data?.user.id ? (
                  <Button type="button" variant="ghost" size="sm" onClick={() => transfer.mutate(member.id)} disabled={transfer.isPending}>
                    Make owner
                  </Button>
                ) : null}
              </div>
            </div>
          ))}
        </Card>
        {canManage ? (
          <Card className="p-5">
            <h2 className="font-serif text-2xl">Invite a team member</h2>
            <form className="mt-4 grid gap-4 md:grid-cols-[1fr_12rem_auto]" onSubmit={form.handleSubmit((values) => invite.mutate(values))}>
              <div className="space-y-2">
                <Label htmlFor="email">Email</Label>
                <Input id="email" type="email" {...form.register("email")} />
                <FieldError message={form.formState.errors.email?.message} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="role">Role</Label>
                <select id="role" className="h-10 w-full rounded-md border border-border bg-card px-3 text-sm" {...form.register("role")}>
                  {business.data?.business.viewerRole === "OWNER" ? <option value="ADMINISTRATOR">Administrator</option> : null}
                  <option value="FINANCE_OFFICER">Finance officer</option>
                </select>
              </div>
              <Button className="self-end" type="submit" disabled={invite.isPending}>
                {invite.isPending ? "Sending" : "Create invitation"}
              </Button>
            </form>
            {inviteLink ? (
              <p className="mt-4 break-all text-sm">
                Share this acceptance link. It expires in 7 days: {inviteLink}
              </p>
            ) : null}
            {invitations.data?.invitations.length ? (
              <ul className="mt-4 space-y-2 text-sm text-muted-foreground">
                {invitations.data.invitations.map((invitation) => (
                  <li key={invitation.id}>
                    {invitation.email} · {businessRoleLabels[invitation.role]} · expires {new Date(invitation.expiresAt).toLocaleDateString()}
                  </li>
                ))}
              </ul>
            ) : null}
          </Card>
        ) : null}
      </div>
      <Dialog open={Boolean(pendingRemoval)} onOpenChange={(open) => !open && setPendingRemoval(null)}>
        <DialogContent>
          <DialogTitle>Remove team member</DialogTitle>
          <DialogDescription>
            {pendingRemoval ? `${pendingRemoval.fullName} will lose access to this business.` : ""}
          </DialogDescription>
          <Button
            className="mt-4"
            variant="destructive"
            type="button"
            disabled={remove.isPending}
            onClick={() => pendingRemoval && remove.mutate(pendingRemoval.id)}
          >
            Confirm removal
          </Button>
        </DialogContent>
      </Dialog>
    </div>
  );
}
