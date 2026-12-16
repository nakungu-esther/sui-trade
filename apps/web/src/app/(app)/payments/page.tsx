import type { Metadata } from "next";
import { EmptyModule } from "@/components/shell/empty-module";

export const metadata: Metadata = { title: "Payments" };

export default function PaymentsPage() {
  return (
    <EmptyModule
      eyebrow="Phase 3"
      title="Payments"
      description="Wallet checkout is not connected. A payment will be marked confirmed only after the API verifies execution, recipient, asset, and amount on Sui. A digest submitted by the browser is not proof."
    />
  );
}
