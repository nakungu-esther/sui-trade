"use client";

import { formatQuote, quoteInvoice, type CurrencyInfo } from "@suitrade/shared";
import type { InvoiceRecord } from "@suitrade/types";
import { invoiceBodySchema, type InvoiceBody } from "@suitrade/validation";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useFieldArray, useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
import { ApiError, api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

type BusinessOption = { id: string; businessName: string; viewerRole: string };

type FormValues = {
  businessId: string;
  invoiceNumber: string;
  buyerName: string;
  buyerEmail: string;
  buyerCompany: string;
  buyerCountry: string;
  buyerAddress: string;
  issueDate: string;
  dueDate: string;
  currency: string;
  items: Array<{ description: string; quantity: string; unitPrice: string }>;
  tax: string;
  discount: string;
  notes: string;
  terms: string;
};

function blankItem() {
  return { description: "", quantity: "1", unitPrice: "0.00" };
}

export function InvoiceForm({ invoice }: { invoice?: InvoiceRecord }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [formError, setFormError] = useState<string | null>(null);
  const businesses = useQuery({
    queryKey: ["businesses"],
    queryFn: () => api<{ businesses: BusinessOption[] }>("/api/businesses/me"),
  });
  const currencies = useQuery({
    queryKey: ["currencies"],
    queryFn: () => api<{ currencies: CurrencyInfo[] }>("/api/currencies"),
    staleTime: 5 * 60_000,
  });
  // Invoices are priced in fiat currencies from the server registry. An existing invoice keeps its currency
  // even if that currency has since been disabled: the server never changes an invoice's currency silently.
  const currencyOptions = (currencies.data?.currencies ?? []).filter((currency) => currency.type === "FIAT");
  if (invoice && !currencyOptions.some((currency) => currency.code === invoice.currency)) {
    currencyOptions.push({ code: invoice.currency, name: `${invoice.currency} (no longer offered for new invoices)`, symbol: "", decimals: invoice.totalAmount.split(".")[1]?.length ?? 0, type: "FIAT", enabled: false });
  }
  const manageable = (businesses.data?.businesses ?? []).filter((business) =>
    ["OWNER", "ADMINISTRATOR", "FINANCE_OFFICER"].includes(business.viewerRole),
  );
  const form = useForm({
    resolver: zodResolver(invoiceBodySchema),
    defaultValues: {
      businessId: invoice?.businessId ?? "",
      invoiceNumber: invoice?.invoiceNumber ?? "",
      buyerName: invoice?.buyerName ?? "",
      buyerEmail: invoice?.buyerEmail ?? "",
      buyerCompany: invoice?.buyerCompany ?? "",
      buyerCountry: invoice?.buyerCountry ?? "UG",
      buyerAddress: invoice?.buyerAddress ?? "",
      issueDate: invoice?.issueDate ?? "2026-12-15",
      dueDate: invoice?.dueDate ?? "2027-01-15",
      currency: invoice?.currency ?? "USD",
      items: invoice?.items.map((item) => ({
        description: item.description,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
      })) ?? [blankItem()],
      tax: invoice?.tax ?? "0",
      discount: invoice?.discount ?? "0",
      notes: invoice?.notes ?? "",
      terms: invoice?.terms ?? "",
    },
  });
  const items = useFieldArray({ control: form.control, name: "items" });
  const watched = useWatch({ control: form.control });
  let preview = "Enter line items to calculate the total.";
  try {
    const currency = watched.currency ?? "USD";
    const info = currencyOptions.find((option) => option.code === currency);
    if (!info) throw new Error("Unknown currency");
    const quote = quoteInvoice({
      currency,
      decimals: info.decimals,
      items: (watched.items ?? []).filter((item) => item?.description && item.quantity && item.unitPrice) as FormValues["items"],
      tax: watched.tax || "0",
      discount: watched.discount || "0",
    });
    const formatted = formatQuote(quote);
    preview = `Subtotal ${formatted.subtotal} ${currency} · Total ${formatted.totalAmount} ${currency}`;
  } catch {
    preview = "Totals update when the quantities and prices are valid.";
  }

  const save = useMutation({
    mutationFn: (values: InvoiceBody) => {
      const payload = invoice ? (({ businessId: _businessId, ...rest }) => rest)(values) : values;
      return api<{ invoice: InvoiceRecord }>(invoice ? `/api/invoices/${invoice.id}` : "/api/invoices", {
        method: invoice ? "PATCH" : "POST",
        body: JSON.stringify(payload),
      });
    },
    onSuccess: async (result) => {
      if (result.invoice.publicToken) sessionStorage.setItem(`invoice-token:${result.invoice.id}`, result.invoice.publicToken);
      await queryClient.invalidateQueries({ queryKey: ["invoices"] });
      toast.success(invoice ? "Draft saved" : "Draft invoice created");
      router.push(`/invoices/${result.invoice.id}`);
    },
    onError: (error) => setFormError(error instanceof ApiError ? error.message : "The invoice could not be saved"),
  });

  return (
    <form className="mt-6 space-y-6" onSubmit={form.handleSubmit((values) => save.mutate(values))} noValidate>
      {invoice ? null : (
        <div className="space-y-2">
          <Label htmlFor="businessId">Business</Label>
          <select id="businessId" className="h-10 w-full rounded-md border border-border bg-card px-3 text-sm" {...form.register("businessId")}>
            <option value="">Choose a business</option>
            {manageable.map((business) => (
              <option key={business.id} value={business.id}>
                {business.businessName}
              </option>
            ))}
          </select>
        </div>
      )}
      <div className="grid gap-4 md:grid-cols-2">
        <Field label="Invoice number" error={form.formState.errors.invoiceNumber?.message}>
          <Input {...form.register("invoiceNumber")} />
        </Field>
        <Field label="Currency" error={form.formState.errors.currency?.message}>
          <select className="h-10 w-full rounded-md border border-border bg-card px-3 text-sm" {...form.register("currency")}>
            {currencyOptions.length === 0 ? <option value={watched.currency ?? "USD"}>{currencies.isLoading ? "Loading currencies…" : "Currencies unavailable"}</option> : null}
            {currencyOptions.map((currency) => (
              <option key={currency.code} value={currency.code} disabled={!currency.enabled && currency.code !== invoice?.currency}>
                {currency.code} · {currency.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Buyer name" error={form.formState.errors.buyerName?.message}>
          <Input {...form.register("buyerName")} />
        </Field>
        <Field label="Buyer email" error={form.formState.errors.buyerEmail?.message}>
          <Input type="email" {...form.register("buyerEmail")} />
        </Field>
        <Field label="Buyer company" error={form.formState.errors.buyerCompany?.message}>
          <Input {...form.register("buyerCompany")} />
        </Field>
        <Field label="Buyer country" error={form.formState.errors.buyerCountry?.message}>
          <Input maxLength={2} {...form.register("buyerCountry")} />
        </Field>
        <Field label="Issue date" error={form.formState.errors.issueDate?.message}>
          <Input type="date" {...form.register("issueDate")} />
        </Field>
        <Field label="Due date" error={form.formState.errors.dueDate?.message}>
          <Input type="date" {...form.register("dueDate")} />
        </Field>
      </div>
      <Field label="Buyer address" error={form.formState.errors.buyerAddress?.message}>
        <Input {...form.register("buyerAddress")} />
      </Field>
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="font-serif text-2xl">Line items</h2>
          <Button type="button" variant="outline" onClick={() => items.append(blankItem())}>
            Add line
          </Button>
        </div>
        {items.fields.map((field, index) => (
          <div key={field.id} className="grid gap-3 rounded-lg border border-border p-3 md:grid-cols-[1fr_8rem_8rem_auto]">
            <Input placeholder="Description" {...form.register(`items.${index}.description`)} />
            <Input placeholder="Quantity" {...form.register(`items.${index}.quantity`)} />
            <Input placeholder="Unit price" {...form.register(`items.${index}.unitPrice`)} />
            <Button type="button" variant="ghost" disabled={items.fields.length === 1} onClick={() => items.remove(index)}>
              Remove
            </Button>
          </div>
        ))}
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <Field label="Tax amount" error={form.formState.errors.tax?.message}>
          <Input {...form.register("tax")} />
        </Field>
        <Field label="Discount amount" error={form.formState.errors.discount?.message}>
          <Input {...form.register("discount")} />
        </Field>
      </div>
      <p className="text-sm font-medium">{preview}</p>
      <Field label="Notes" error={form.formState.errors.notes?.message}>
        <Input {...form.register("notes")} />
      </Field>
      <Field label="Payment terms" error={form.formState.errors.terms?.message}>
        <Input {...form.register("terms")} />
      </Field>
      {formError ? <p className="text-sm text-destructive">{formError}</p> : null}
      <Button type="submit" disabled={save.isPending}>
        {save.isPending ? "Saving" : invoice ? "Save draft" : "Create draft"}
      </Button>
    </form>
  );
}

function Field({ label, error, children }: { label: string; error?: string; children: React.ReactNode }) {
  return (
    <div className="space-y-2">
      <Label>{label}</Label>
      {children}
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
    </div>
  );
}
