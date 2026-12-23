import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { api } from "../../api/client.js";
import { qk } from "../../api/keys.js";

export const notificationItemSchema = z.object({
  id: z.string(),
  kind: z.string(),
  title: z.string(),
  body: z.string(),
  link: z.string(),
  read: z.boolean(),
  created_at: z.string(),
});
export type NotificationRow = z.infer<typeof notificationItemSchema>;

const listSchema = z.object({
  unread_count: z.number(),
  items: z.array(notificationItemSchema),
});

/** Unread count, polled every minute and on window focus. */
export function useUnreadNotifications() {
  return useQuery({
    queryKey: qk.notifications.unread(),
    queryFn: ({ signal }) =>
      api.get("/api/notifications", listSchema, { query: { unread: 1 }, signal }),
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
    staleTime: 10_000,
    retry: false,
  });
}

/** The full list, fetched only while the popover is open. */
export function useNotificationList(enabled: boolean) {
  return useQuery({
    queryKey: qk.notifications.list(),
    queryFn: ({ signal }) => api.get("/api/notifications", listSchema, { signal }),
    enabled,
    staleTime: 0,
  });
}

/**
 * The server builds links from its own base URL. The app always opens them as an in-app path,
 * so a link keeps working when the page is served from another address.
 */
export function linkPath(link: string, kind?: string): string {
  try {
    const u = new URL(link, window.location.origin);
    // The server links a usage-limit notice to /settings; the keys and limits live under Models.
    if (kind === "usage_limit_reached" && u.pathname.replace(/\/+$/, "") === "/settings") {
      return "/settings/models";
    }
    return `${u.pathname}${u.search}${u.hash}`;
  } catch {
    return "/";
  }
}
