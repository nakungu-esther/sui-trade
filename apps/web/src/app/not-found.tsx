import Link from "next/link";
import { Button } from "@/components/ui/button";

export default function NotFound() {
  return (
    <main className="mx-auto flex min-h-screen max-w-lg flex-col justify-center px-6">
      <p className="text-sm uppercase tracking-[0.16em] text-accent">404</p>
      <h1 className="mt-2 font-serif text-4xl">This page is not on SuiTrade.</h1>
      <p className="mt-3 text-sm text-muted-foreground">The address may be mistyped, or the module is not part of this release.</p>
      <Button className="mt-6 w-fit" asChild>
        <Link href="/">Back home</Link>
      </Button>
    </main>
  );
}
