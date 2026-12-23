import { type SiteProfile, siteProfileSchema } from "@scp/shared/site-profile";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { z } from "zod";
import { api } from "../../api/client.js";
import { qk } from "../../api/keys.js";
import { useAction } from "./common.js";

const profileResponseSchema = z.object({
  profile: siteProfileSchema,
  direction: z.enum(["ltr", "rtl"]),
});

export function useSiteProfile() {
  return useQuery({
    queryKey: qk.settings.item("profile"),
    queryFn: ({ signal }) => api.get("/api/site/profile", profileResponseSchema, { signal }),
  });
}

/**
 * Saves some profile fields. The API replaces the whole profile, so the change is applied to a
 * freshly read one: fields edited on another page are not overwritten with stale values.
 */
export function useSaveProfile() {
  const qc = useQueryClient();
  const { run, pending } = useAction();
  /** The error of the last failed save, so a form can mark the fields the server named. */
  const [error, setError] = useState<unknown>(null);
  async function save(patch: Partial<SiteProfile>, errorTitle: string): Promise<boolean> {
    setError(null);
    const res = await run(
      async () => {
        const fresh = await api.get("/api/site/profile", profileResponseSchema);
        return api.put("/api/site/profile", { ...fresh.profile, ...patch }, profileResponseSchema);
      },
      { title: errorTitle },
    );
    if (!res.ok) setError(res.error);
    if (res.ok) {
      qc.setQueryData(qk.settings.item("profile"), res.value);
      void qc.invalidateQueries({ queryKey: qk.settings.item("setup-status") });
    }
    return res.ok;
  }
  return { save, pending, error };
}
