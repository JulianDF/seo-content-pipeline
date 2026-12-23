import { siteProfileSchema } from "@scp/shared/site-profile";
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { api } from "../api/client.js";
import { qk } from "../api/keys.js";

const profileEnvelope = z.object({ profile: siteProfileSchema });

/**
 * The language article text is written in (a BCP 47 tag from the site profile). Pass it to
 * `<ContentScope lang={...}>` around anything that shows article titles, keywords or text.
 * Falls back to English until the profile has loaded.
 */
export function useSiteLanguage(): string {
  const q = useQuery({
    queryKey: qk.site.profile(),
    staleTime: 5 * 60_000,
    queryFn: ({ signal }) => api.get("/api/site/profile", profileEnvelope, { signal }),
  });
  return q.data?.profile.language ?? "en";
}
