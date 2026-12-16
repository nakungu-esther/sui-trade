import type { Metadata } from "next";
import { EmptyModule } from "@/components/shell/empty-module";

export const metadata: Metadata = { title: "Transactions" };

export default function TransactionsPage() {
  return (
    <EmptyModule
      eyebrow="Phase 3"
      title="Transactions"
      description="Verified Sui transactions will appear here with the digest, asset, amount, and a link to the explorer for the configured network. There is nothing to show until a payment has been independently verified."
    />
  );
}
