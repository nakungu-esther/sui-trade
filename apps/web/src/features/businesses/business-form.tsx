"use client";

import { createBusinessSchema, type CreateBusinessInput } from "@suitrade/validation";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import type { BusinessProfile } from "@suitrade/types";
import { ApiError, api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FieldError } from "./states";

const fieldClass =
  "flex min-h-24 w-full rounded-md border border-border bg-card px-3 py-2 text-sm text-foreground shadow-sm outline-none focus-visible:ring-2 focus-visible:ring-ring";

type Props = {
  mode: "create" | "edit";
  business?: BusinessProfile;
};

export function BusinessForm({ mode, business }: Props) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [formError, setFormError] = useState<string | null>(null);
  const form = useForm({
    resolver: zodResolver(createBusinessSchema),
    defaultValues: {
      businessName: business?.businessName ?? "",
      registrationNumber: business?.registrationNumber ?? "",
      businessType: business?.businessType ?? "",
      country: business?.country ?? "UG",
      businessAddress: business?.businessAddress ?? "",
      contactEmail: business?.contactEmail ?? "",
      contactPhone: business?.contactPhone ?? "",
      website: business?.website ?? "",
      description: business?.description ?? "",
    },
  });

  const save = useMutation({
    mutationFn: (values: CreateBusinessInput) => {
      if (mode === "create") {
        return api<{ business: BusinessProfile }>("/api/businesses", {
          method: "POST",
          body: JSON.stringify(values),
        });
      }
      return api<{ business: BusinessProfile }>(`/api/businesses/${business?.id}`, {
        method: "PATCH",
        body: JSON.stringify(values),
      });
    },
    onSuccess: async (result) => {
      await queryClient.invalidateQueries({ queryKey: ["businesses"] });
      toast.success(mode === "create" ? "Business registered" : "Business details saved");
      router.push(`/businesses/${result.business.id}`);
    },
    onError: (error) => {
      setFormError(error instanceof ApiError ? error.message : "The business could not be saved");
    },
  });

  return (
    <form className="mt-6 grid gap-4" onSubmit={form.handleSubmit((values) => save.mutate(values))} noValidate>
      <div className="grid gap-4 md:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="businessName">Business name</Label>
          <Input id="businessName" {...form.register("businessName")} />
          <FieldError message={form.formState.errors.businessName?.message} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="registrationNumber">Registration number</Label>
          <Input id="registrationNumber" {...form.register("registrationNumber")} />
          <FieldError message={form.formState.errors.registrationNumber?.message} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="businessType">Business type</Label>
          <Input id="businessType" {...form.register("businessType")} />
          <FieldError message={form.formState.errors.businessType?.message} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="country">Country</Label>
          <Input id="country" maxLength={2} {...form.register("country")} />
          <FieldError message={form.formState.errors.country?.message} />
        </div>
        <div className="space-y-2 md:col-span-2">
          <Label htmlFor="businessAddress">Business address</Label>
          <Input id="businessAddress" {...form.register("businessAddress")} />
          <FieldError message={form.formState.errors.businessAddress?.message} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="contactEmail">Contact email</Label>
          <Input id="contactEmail" type="email" {...form.register("contactEmail")} />
          <FieldError message={form.formState.errors.contactEmail?.message} />
        </div>
        <div className="space-y-2">
          <Label htmlFor="contactPhone">Contact phone</Label>
          <Input id="contactPhone" {...form.register("contactPhone")} />
          <FieldError message={form.formState.errors.contactPhone?.message} />
        </div>
        <div className="space-y-2 md:col-span-2">
          <Label htmlFor="website">Website</Label>
          <Input id="website" placeholder="Optional" {...form.register("website")} />
          <FieldError message={form.formState.errors.website?.message} />
        </div>
        <div className="space-y-2 md:col-span-2">
          <Label htmlFor="description">Description</Label>
          <textarea id="description" className={fieldClass} {...form.register("description")} />
          <FieldError message={form.formState.errors.description?.message} />
        </div>
      </div>
      {formError ? (
        <p role="alert" className="text-sm text-destructive">
          {formError}
        </p>
      ) : null}
      <Button type="submit" disabled={save.isPending}>
        {save.isPending ? "Saving" : mode === "create" ? "Register business" : "Save details"}
      </Button>
    </form>
  );
}
