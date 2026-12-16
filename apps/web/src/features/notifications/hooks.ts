"use client";

import type { NotificationCategory, NotificationType } from "@suitrade/shared";
import type { NotificationItem, NotificationPage, NotificationPreferences } from "@suitrade/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api";

export const notificationKeys = {
  all: ["notifications"] as const,
  unread: ["notifications", "unread-count"] as const,
  list: (params: NotificationFilters) => ["notifications", "list", params] as const,
  preferences: ["notification-preferences"] as const,
};

export type NotificationFilters = {
  page?: number;
  limit?: number;
  type?: NotificationType;
  category?: NotificationCategory;
  read?: boolean;
};

export function useUnreadCount() {
  return useQuery({
    queryKey: notificationKeys.unread,
    queryFn: () => api<{ unreadCount: number }>("/api/notifications/unread-count"),
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
    staleTime: 15_000,
  });
}

export function useNotifications(filters: NotificationFilters, enabled = true) {
  return useQuery({
    queryKey: notificationKeys.list(filters),
    enabled,
    queryFn: () => {
      const params = new URLSearchParams();
      if (filters.page) params.set("page", String(filters.page));
      if (filters.limit) params.set("limit", String(filters.limit));
      if (filters.type) params.set("type", filters.type);
      if (filters.category) params.set("category", filters.category);
      if (filters.read !== undefined) params.set("read", String(filters.read));
      return api<NotificationPage>(`/api/notifications?${params.toString()}`);
    },
  });
}

export function usePreferences() {
  return useQuery({
    queryKey: notificationKeys.preferences,
    queryFn: () => api<{ preferences: NotificationPreferences }>("/api/notification-preferences"),
    select: (data) => data.preferences,
    staleTime: 5 * 60_000,
  });
}

/** The reader's configured time zone, falling back to UTC while preferences load. */
export function useTimeZone(): string {
  return usePreferences().data?.timezone ?? "UTC";
}

function useRefreshAfterRead() {
  const queryClient = useQueryClient();
  return (unreadCount: number) => {
    // Update the badge at once from the server's count, then refetch the lists.
    queryClient.setQueryData(notificationKeys.unread, { unreadCount });
    void queryClient.invalidateQueries({ queryKey: [...notificationKeys.all, "list"] });
    void queryClient.invalidateQueries({ queryKey: ["dashboard"] });
  };
}

export function useMarkRead() {
  const refresh = useRefreshAfterRead();
  return useMutation({
    mutationFn: (id: string) =>
      api<{ notification: NotificationItem; unreadCount: number }>(`/api/notifications/${id}/read`, { method: "PATCH" }),
    onSuccess: (data) => refresh(data.unreadCount),
  });
}

export function useMarkAllRead() {
  const refresh = useRefreshAfterRead();
  return useMutation({
    mutationFn: (filter: { category?: NotificationCategory } = {}) =>
      api<{ updated: number; unreadCount: number }>("/api/notifications/read-all", {
        method: "PATCH",
        body: JSON.stringify(filter),
      }),
    onSuccess: (data) => refresh(data.unreadCount),
  });
}

export function useUpdatePreferences() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (changes: Partial<Omit<NotificationPreferences, "updatedAt">>) =>
      api<{ preferences: NotificationPreferences }>("/api/notification-preferences", {
        method: "PATCH",
        body: JSON.stringify(changes),
      }),
    onSuccess: (data) => {
      queryClient.setQueryData(notificationKeys.preferences, data);
      void queryClient.invalidateQueries({ queryKey: notificationKeys.all });
    },
  });
}
