"use client";

import { businessRoleLabels, type BusinessPermission } from "@suitrade/shared";
import type { BusinessProfile } from "@suitrade/types";
import { useQuery } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { api } from "@/lib/api";
import { cn } from "@/lib/utils";
import {
  activeBusinessStorageKey,
  navigationPermissions,
  resolveActiveBusiness,
} from "./active-business-state";

type ActiveBusinessValue = {
  /** Businesses the signed-in user belongs to, as the API reported them. */
  businesses: BusinessProfile[];
  /** False until the membership list has loaded (or failed) and the remembered choice was read. */
  ready: boolean;
  activeBusinessId: string | null;
  activeBusiness: BusinessProfile | null;
  /** Permissions that decide what the menu shows. The API still checks every request. */
  permissions: ReadonlySet<BusinessPermission>;
  select: (businessId: string | null) => void;
};

const ActiveBusinessContext = createContext<ActiveBusinessValue | null>(null);

function readStored(userId: string): string | null {
  try {
    return window.localStorage.getItem(activeBusinessStorageKey(userId));
  } catch {
    return null;
  }
}

function writeStored(userId: string, businessId: string | null) {
  try {
    const key = activeBusinessStorageKey(userId);
    if (businessId) window.localStorage.setItem(key, businessId);
    else window.localStorage.removeItem(key);
  } catch {
    // Storage can be unavailable (private mode). The choice then lasts for this page only.
  }
}

export function ActiveBusinessProvider({ userId, children }: { userId: string; children: React.ReactNode }) {
  const memberships = useQuery({
    queryKey: ["businesses"],
    queryFn: () => api<{ businesses: BusinessProfile[] }>("/api/businesses/me"),
  });
  const [stored, setStored] = useState<string | null>(null);
  const [storageRead, setStorageRead] = useState(false);

  useEffect(() => {
    setStored(readStored(userId));
    setStorageRead(true);
  }, [userId]);

  const select = useCallback(
    (businessId: string | null) => {
      setStored(businessId);
      writeStored(userId, businessId);
    },
    [userId],
  );

  const value = useMemo<ActiveBusinessValue>(() => {
    const businesses = memberships.data?.businesses ?? [];
    const activeBusinessId = resolveActiveBusiness(stored, businesses);
    return {
      businesses,
      ready: storageRead && !memberships.isLoading,
      activeBusinessId,
      activeBusiness: businesses.find((business) => business.id === activeBusinessId) ?? null,
      permissions: navigationPermissions(activeBusinessId, businesses),
      select,
    };
  }, [memberships.data, memberships.isLoading, stored, storageRead, select]);

  return <ActiveBusinessContext.Provider value={value}>{children}</ActiveBusinessContext.Provider>;
}

export function useActiveBusiness(): ActiveBusinessValue {
  const value = useContext(ActiveBusinessContext);
  if (!value) throw new Error("useActiveBusiness must be used inside ActiveBusinessProvider");
  return value;
}

const ALL = "";

/** Lists only the user's own memberships. Hidden when the user has none. */
export function BusinessSelector({ className }: { className?: string }) {
  const { businesses, activeBusinessId, ready, select } = useActiveBusiness();
  if (!ready || businesses.length === 0) return null;

  const only = businesses.length === 1 ? businesses[0] : undefined;
  if (only) {
    return (
      <p className={cn("max-w-[16rem] truncate text-sm text-muted-foreground", className)} title={only.businessName}>
        <span className="font-medium text-foreground">{only.businessName}</span> · {businessRoleLabels[only.viewerRole]}
      </p>
    );
  }

  return (
    <div className={cn("flex items-center gap-2", className)}>
      <label htmlFor="active-business" className="sr-only">
        Active business
      </label>
      <select
        id="active-business"
        value={activeBusinessId ?? ALL}
        onChange={(event) => select(event.target.value === ALL ? null : event.target.value)}
        className="h-9 max-w-[18rem] rounded-md border border-border bg-card px-3 text-sm"
      >
        <option value={ALL}>All businesses</option>
        {businesses.map((business) => (
          <option key={business.id} value={business.id}>
            {business.businessName} · {businessRoleLabels[business.viewerRole]}
          </option>
        ))}
      </select>
    </div>
  );
}
