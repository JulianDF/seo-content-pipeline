import { z } from "zod";

/** Notification kinds the app can raise. */
export const NOTIFICATION_KINDS = [
  "draft_ready",
  "outline_ready",
  "job_failed",
  "playbook_proposal_pending",
  "source_suggestions_pending",
  "style_proposal_pending",
  "refresh_proposed",
  "usage_limit_reached",
  "connection_error",
] as const;
export const notificationKindSchema = z.enum(NOTIFICATION_KINDS);
export type NotificationKind = z.infer<typeof notificationKindSchema>;

export const NOTIFICATION_DIGESTS = ["immediate", "hourly"] as const;

/** Stored under the settings key `notification_settings`. */
export const notificationSettingsSchema = z.object({
  email_kinds: z.array(notificationKindSchema).max(20),
  webhook_kinds: z.array(notificationKindSchema).max(20),
  digest: z.enum(NOTIFICATION_DIGESTS),
});
export type NotificationSettings = z.infer<typeof notificationSettingsSchema>;

export const DEFAULT_NOTIFICATION_SETTINGS: NotificationSettings = {
  email_kinds: ["draft_ready", "job_failed", "connection_error", "usage_limit_reached"],
  webhook_kinds: [
    "draft_ready",
    "outline_ready",
    "job_failed",
    "playbook_proposal_pending",
    "source_suggestions_pending",
    "style_proposal_pending",
    "refresh_proposed",
    "usage_limit_reached",
    "connection_error",
  ],
  digest: "immediate",
};

export const smtpInputSchema = z.object({
  host: z.string().trim().min(1).max(255),
  port: z.number().int().min(1).max(65535),
  secure: z.enum(["starttls", "tls", "none"]),
  from: z.string().trim().min(3).max(320),
  to: z.array(z.string().trim().min(3).max(320)).min(1).max(20),
  /** Allows `secure: "none"` to a host that is not localhost. Sends mail and login in clear text. */
  allow_private: z.boolean().default(false),
  /** Omit both to keep the stored login. Send both empty strings to remove it. */
  username: z.string().max(320).optional(),
  password: z.string().max(1000).optional(),
});
export type SmtpInput = z.infer<typeof smtpInputSchema>;

export const webhookInputSchema = z.object({
  url: z.string().trim().min(8).max(2000),
  /** Empty means every kind enabled in the settings. */
  events: z.array(notificationKindSchema).max(20).default([]),
  /** Lets the webhook point at a private network address. Only for receivers you run yourself. */
  allow_private: z.boolean().default(false),
});
export type WebhookInput = z.infer<typeof webhookInputSchema>;

export type NotificationItem = {
  id: string;
  kind: NotificationKind | string;
  title: string;
  body: string;
  link: string;
  read: boolean;
  created_at: string;
};
