import type { NotificationSettings } from "@scp/shared/notifications";
import type { Db } from "../../db/client.js";
import { getSetting, setSetting } from "../../settings/store.js";

export const NOTIFICATION_SETTINGS_KEY = "notification_settings";

/**
 * Stored value, or the defaults, read through the settings registry. A stored value that no
 * longer parses is an error (InvalidSettingError), not a silent default.
 */
export async function getNotificationSettings(
  db: Db,
  siteId: string,
): Promise<NotificationSettings> {
  return getSetting(db, siteId, NOTIFICATION_SETTINGS_KEY);
}

export async function setNotificationSettings(
  db: Db,
  siteId: string,
  value: NotificationSettings,
): Promise<void> {
  await setSetting(db, siteId, NOTIFICATION_SETTINGS_KEY, value);
}
