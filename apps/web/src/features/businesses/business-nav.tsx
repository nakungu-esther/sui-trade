"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

const links = [
  { href: "", label: "Profile" },
  { href: "/edit", label: "Details" },
  { href: "/onboarding", label: "Onboarding" },
  { href: "/verification", label: "Verification" },
  { href: "/team", label: "Team" },
  { href: "/wallets", label: "Wallets" },
  { href: "/currencies", label: "Currencies" },
];

export function BusinessNav({ businessId }: { businessId: string }) {
  const pathname = usePathname();
  return (
    <nav className="mt-6 flex gap-2 overflow-x-auto pb-1">
      {links.map((link) => {
        const href = `/businesses/${businessId}${link.href}`;
        const active = pathname === href;
        return (
          <Link
            key={href}
            href={href}
            className={cn(
              "rounded-full border px-3 py-1.5 text-sm whitespace-nowrap",
              active ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card text-foreground",
            )}
          >
            {link.label}
          </Link>
        );
      })}
    </nav>
  );
}
