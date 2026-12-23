import { api } from "../../api/client.js";
import { type WriterSettingValue, writerSettingSchema } from "./schemas.js";

export const getWriterSettings = (signal?: AbortSignal) =>
  api.get("/api/settings/writer_settings", writerSettingSchema, signal ? { signal } : {});

/**
 * Saves some writer settings. The server replaces the whole value, so the change is applied to
 * a freshly read one: the settings edited on another page are kept.
 */
export async function saveWriterSettings(patch: Partial<WriterSettingValue>) {
  const fresh = await getWriterSettings();
  return api.put(
    "/api/settings/writer_settings",
    { value: { ...fresh.value, ...patch } },
    writerSettingSchema,
  );
}
