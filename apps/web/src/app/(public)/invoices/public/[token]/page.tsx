import type { Metadata } from "next";
import { PublicInvoiceView } from "@/features/invoices/public-invoice";

// The token is in the URL: keep the page out of search results and out of Referer headers.
export const metadata: Metadata = {
  title: "Invoice",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function PublicInvoicePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <PublicInvoiceView token={token} />;
}
