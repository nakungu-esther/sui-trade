"use client";

import type { BusinessProfile, BusinessWalletProfile } from "@suitrade/types";
import { createWalletSchema, type CreateWalletInput } from "@suitrade/validation";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { ApiError, api } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { BusinessNav } from "./business-nav";
import { FieldError, PageError, PageSkeleton } from "./states";

export function WalletView({ businessId }: { businessId: string }) {
  const queryClient = useQueryClient();
  const [pending, setPending] = useState<BusinessWalletProfile | null>(null);
  const [challenge, setChallenge] = useState<string | null>(null);
  const business = useQuery({
    queryKey: ["business", businessId],
    queryFn: () => api<{ business: BusinessProfile }>(`/api/businesses/${businessId}`),
  });
  const wallets = useQuery({
    queryKey: ["wallets", businessId],
    queryFn: () => api<{ wallets: BusinessWalletProfile[] }>(`/api/businesses/${businessId}/wallets`),
  });
  const form = useForm({
    resolver: zodResolver(createWalletSchema),
    defaultValues: { walletAddress: "", network: "testnet", label: "" },
  });
  const canManage = business.data?.business.viewerRole === "OWNER" || business.data?.business.viewerRole === "ADMINISTRATOR";

  const create = useMutation({
    mutationFn: (values: CreateWalletInput) =>
      api(`/api/businesses/${businessId}/wallets`, { method: "POST", body: JSON.stringify(values) }),
    onSuccess: async () => {
      form.reset({ walletAddress: "", network: "testnet", label: "" });
      await queryClient.invalidateQueries({ queryKey: ["wallets", businessId] });
      toast.success("Wallet address saved. It is not verified yet.");
    },
    onError: (error) => toast.error(error instanceof ApiError ? error.message : "The wallet could not be saved"),
  });

  const remove = useMutation({
    mutationFn: (walletId: string) => api(`/api/businesses/${businessId}/wallets/${walletId}`, { method: "DELETE" }),
    onSuccess: async () => {
      setPending(null);
      await queryClient.invalidateQueries({ queryKey: ["wallets", businessId] });
      toast.success("Wallet removed");
    },
    onError: (error) => toast.error(error instanceof ApiError ? error.message : "The wallet could not be removed"),
  });

  const startChallenge = useMutation({
    mutationFn: (walletId: string) =>
      api<{ challenge: { message: string } }>(`/api/businesses/${businessId}/wallets/${walletId}/challenge`, { method: "POST" }),
    onSuccess: (result) => setChallenge(result.challenge.message),
    onError: (error) => toast.error(error instanceof ApiError ? error.message : "The challenge could not be created"),
  });

  return (
    <div className="mx-auto max-w-5xl">
      <p className="text-sm font-medium uppercase tracking-[0.16em] text-accent">Wallets</p>
      <h1 className="mt-2 font-serif text-4xl">Sui wallets</h1>
      <BusinessNav businessId={businessId} />
      <p className="mt-4 text-sm text-muted-foreground">
        Register a public Testnet or Mainnet address. Saving an address does not prove that the business controls it.
      </p>
      <div className="mt-6 space-y-6">
        {wallets.isLoading ? <PageSkeleton /> : null}
        {wallets.isError ? (
          <PageError message={wallets.error instanceof ApiError ? wallets.error.message : "Wallets could not be loaded"} />
        ) : null}
        <Card className="divide-y divide-border">
          {wallets.data?.wallets.length === 0 ? <p className="px-5 py-4 text-sm text-muted-foreground">No wallet is linked.</p> : null}
          {wallets.data?.wallets.map((wallet) => (
            <div key={wallet.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
              <div>
                <p className="break-all text-sm">{wallet.walletAddress}</p>
                <p className="mt-1 text-sm text-muted-foreground">{wallet.network}</p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={wallet.isVerified ? "success" : "warning"}>{wallet.isVerified ? "Verified" : "Unverified"}</Badge>
                {canManage ? (
                  <>
                    <Button type="button" variant="outline" size="sm" onClick={() => startChallenge.mutate(wallet.id)}>
                      Ownership challenge
                    </Button>
                    <Button type="button" variant="destructive" size="sm" onClick={() => setPending(wallet)}>
                      Remove
                    </Button>
                  </>
                ) : null}
              </div>
            </div>
          ))}
        </Card>
        {challenge ? (
          <Card className="p-5">
            <p className="text-sm font-medium">Sign this message in the wallet, then submit the signature from a trusted client.</p>
            <pre className="mt-3 overflow-x-auto whitespace-pre-wrap text-xs">{challenge}</pre>
          </Card>
        ) : null}
        {canManage ? (
          <Card className="p-5">
            <h2 className="font-serif text-2xl">Link a public address</h2>
            <form className="mt-4 grid gap-4" onSubmit={form.handleSubmit((values) => create.mutate(values))}>
              <div className="space-y-2">
                <Label htmlFor="walletAddress">Sui address</Label>
                <Input id="walletAddress" {...form.register("walletAddress")} />
                <FieldError message={form.formState.errors.walletAddress?.message} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="network">Network</Label>
                <select id="network" className="h-10 w-full rounded-md border border-border bg-card px-3 text-sm" {...form.register("network")}>
                  <option value="testnet">Testnet</option>
                  <option value="mainnet">Mainnet</option>
                </select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="label">Label</Label>
                <Input id="label" placeholder="Optional" {...form.register("label")} />
              </div>
              <Button type="submit" disabled={create.isPending}>
                {create.isPending ? "Saving" : "Save address"}
              </Button>
            </form>
          </Card>
        ) : null}
      </div>
      <Dialog open={Boolean(pending)} onOpenChange={(open) => !open && setPending(null)}>
        <DialogContent>
          <DialogTitle>Remove wallet</DialogTitle>
          <DialogDescription>This removes the public address from the business. It does not touch the wallet itself.</DialogDescription>
          <Button className="mt-4" variant="destructive" type="button" disabled={remove.isPending} onClick={() => pending && remove.mutate(pending.id)}>
            Confirm removal
          </Button>
        </DialogContent>
      </Dialog>
    </div>
  );
}
