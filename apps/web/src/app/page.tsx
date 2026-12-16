import { ArrowRight, ShieldCheck, Wallet } from "lucide-react";
import Link from "next/link";
import { Button } from "@/components/ui/button";

const steps = [
  {
    title: "Invoice the buyer",
    body: "A business will issue an invoice and a payment intent tied to a public Sui address. That workflow is the next module.",
  },
  {
    title: "Pay in a supported stablecoin",
    body: "The buyer signs in a wallet they control. SuiTrade never asks for a seed phrase or private key.",
  },
  {
    title: "Verify on Sui",
    body: "The API will accept a payment only after a trusted node confirms the recipient, asset, amount, and success.",
  },
  {
    title: "Settle in local currency",
    body: "Fiat payout belongs to a licensed partner. Until that partner is connected, settlement stays a clearly marked sandbox.",
  },
];

export default function HomePage() {
  return (
    <div className="min-h-screen">
      <header className="mx-auto flex max-w-6xl items-center justify-between px-6 py-6">
        <div>
          <p className="font-serif text-2xl">SuiTrade</p>
          <p className="text-xs uppercase tracking-[0.18em] text-accent">Africa</p>
        </div>
        <div className="flex gap-2">
          <Button variant="ghost" asChild>
            <Link href="/login">Sign in</Link>
          </Button>
          <Button asChild>
            <Link href="/register">Create account</Link>
          </Button>
        </div>
      </header>
      <main>
        <section className="mx-auto grid max-w-6xl gap-12 px-6 pb-16 pt-8 lg:grid-cols-[1.2fr_0.8fr] lg:items-end">
          <div>
            <p className="text-sm font-medium uppercase tracking-[0.18em] text-accent">Uganda first. Built for regional trade.</p>
            <h1 className="mt-4 max-w-3xl font-serif text-5xl leading-tight text-foreground sm:text-6xl">
              Cross-border business payments, settled with a record you can verify.
            </h1>
            <p className="mt-6 max-w-2xl text-lg leading-8 text-muted-foreground">
              SuiTrade Africa helps exporters, importers, and suppliers track invoices and stablecoin payments on Sui.
              Local-currency payout runs through licensed partners, and that connection is not live yet.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <Button size="lg" asChild>
                <Link href="/register">
                  Open an account
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </Link>
              </Button>
              <Button size="lg" variant="outline" asChild>
                <Link href="/login">Sign in</Link>
              </Button>
            </div>
          </div>
          <aside className="rounded-lg border border-border bg-primary p-6 text-primary-foreground shadow-sm">
            <p className="text-xs uppercase tracking-[0.16em] text-[#d7c4a3]">Development network</p>
            <p className="mt-4 font-serif text-3xl">Sui Testnet</p>
            <p className="mt-3 text-sm leading-6 text-[#e7efe9]">
              This MVP does not move mainnet funds and does not pretend a bank or mobile-money payout is connected.
              Accounts, sessions, and the ledger schema are live. Payment verification comes next.
            </p>
            <div className="mt-6 grid gap-3 text-sm">
              <p className="flex gap-2">
                <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                Private keys stay in the signer&apos;s wallet.
              </p>
              <p className="flex gap-2">
                <Wallet className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                A transaction digest alone will never mark an invoice paid.
              </p>
            </div>
          </aside>
        </section>
        <section className="border-y border-border bg-card">
          <div className="mx-auto grid max-w-6xl gap-8 px-6 py-14 md:grid-cols-2">
            {steps.map((step, index) => (
              <article key={step.title}>
                <p className="text-sm text-accent">0{index + 1}</p>
                <h2 className="mt-2 font-serif text-2xl">{step.title}</h2>
                <p className="mt-2 text-sm leading-6 text-muted-foreground">{step.body}</p>
              </article>
            ))}
          </div>
        </section>
      </main>
      <footer className="mx-auto flex max-w-6xl flex-col gap-2 px-6 py-8 text-sm text-muted-foreground sm:flex-row sm:justify-between">
        <p>SuiTrade Africa</p>
        <p>Testnet software. Not a licensed payment institution.</p>
      </footer>
    </div>
  );
}
