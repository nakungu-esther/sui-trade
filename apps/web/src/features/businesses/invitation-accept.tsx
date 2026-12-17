"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter, useSearchParams } from "next/navigation";
import { toast } from "sonner";
import { ApiError, api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";

export function InvitationAccept() {
  const params = useSearchParams();
  const router = useRouter();
  const queryClient = useQueryClient();
  const token = params.get("token") ?? "";
  const accept = useMutation({
    mutationFn: () => api<{ businessId: string }>("/api/invitations/accept", { method: "POST", body: JSON.stringify({ token }) }),
    onSuccess: (result) => {
      toast.success("Invitation accepted");
      // The business selector and menu read this list.
      void queryClient.invalidateQueries({ queryKey: ["businesses"] });
      router.push(`/businesses/${result.businessId}`);
    },
    onError: (error) => toast.error(error instanceof ApiError ? error.message : "The invitation could not be accepted"),
  });
  const decline = useMutation({
    mutationFn: () => api("/api/invitations/decline", { method: "POST", body: JSON.stringify({ token }) }),
    onSuccess: () => {
      toast.success("Invitation declined");
      router.push("/businesses");
    },
    onError: (error) => toast.error(error instanceof ApiError ? error.message : "The invitation could not be declined"),
  });

  return (
    <div className="mx-auto max-w-xl">
      <p className="text-sm font-medium uppercase tracking-[0.16em] text-accent">Invitation</p>
      <h1 className="mt-2 font-serif text-4xl">Join a business</h1>
      <Card className="mt-6 space-y-4 p-5">
        {token ? (
          <p className="text-sm text-muted-foreground">Accept to join with the role chosen by the business. Decline to leave the invitation unused.</p>
        ) : (
          <p role="alert" className="text-sm text-destructive">
            This page needs an invitation token.
          </p>
        )}
        <div className="flex flex-wrap gap-3">
          <Button type="button" disabled={!token || accept.isPending} onClick={() => accept.mutate()}>
            {accept.isPending ? "Accepting" : "Accept invitation"}
          </Button>
          <Button type="button" variant="outline" disabled={!token || decline.isPending} onClick={() => decline.mutate()}>
            Decline
          </Button>
        </div>
      </Card>
    </div>
  );
}
