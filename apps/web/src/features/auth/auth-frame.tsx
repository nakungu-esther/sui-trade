import Link from "next/link";

export function AuthFrame({
  title,
  lede,
  children,
}: {
  title: string;
  lede: string;
  children: React.ReactNode;
}) {
  return (
    <div className="grid min-h-screen lg:grid-cols-2">
      <section className="hidden bg-primary px-12 py-12 text-primary-foreground lg:flex lg:flex-col lg:justify-between">
        <Link href="/" className="font-serif text-3xl">
          SuiTrade Africa
        </Link>
        <div>
          <h1 className="max-w-md font-serif text-5xl leading-tight">Trade payments with a verification trail.</h1>
          <p className="mt-4 max-w-md text-sm leading-6 text-[#d7e4e2]">
            Built for businesses moving goods across East Africa and beyond. Wallet keys never reach this server.
          </p>
        </div>
        <p className="text-sm text-[#d7c4a3]">Sui Testnet · Uganda first</p>
      </section>
      <section className="flex items-center justify-center px-6 py-16">
        <div className="w-full max-w-md">
          <Link href="/" className="font-serif text-2xl lg:hidden">
            SuiTrade Africa
          </Link>
          <h2 className="mt-8 font-serif text-4xl">{title}</h2>
          <p className="mt-2 text-sm text-muted-foreground">{lede}</p>
          <div className="mt-8">{children}</div>
        </div>
      </section>
    </div>
  );
}
