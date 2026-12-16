"use client";

import { Skeleton } from "@/components/ui/skeleton";

export function PageSkeleton() {
  return <Skeleton className="h-64" />;
}

export function PageError({ message }: { message: string }) {
  return (
    <p role="alert" className="rounded-md border border-destructive/30 bg-[#f8e4e4] px-4 py-3 text-sm text-destructive">
      {message}
    </p>
  );
}

export function FieldError({ message }: { message?: string }) {
  if (!message) return null;
  return <p className="text-sm text-destructive">{message}</p>;
}
