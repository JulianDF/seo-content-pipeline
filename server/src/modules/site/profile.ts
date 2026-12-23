import { type SiteProfile, textDirection } from "@scp/shared/site-profile";
import type { Db } from "../../db/client.js";
import { getSetting, setSetting } from "../../settings/store.js";

export { textDirection };

/** The site profile with `outline_review` filled in from the `outline_review` setting. */
export async function getSiteProfile(db: Db, siteId: string): Promise<SiteProfile> {
  const stored = await getSetting(db, siteId, "site_profile");
  const outline = await getSetting(db, siteId, "outline_review");
  return { ...stored, outline_review: outline.enabled };
}

/** Saves a whole profile. `outline_review` goes to its own setting, the rest to `site_profile`. */
export async function saveSiteProfile(
  db: Db,
  siteId: string,
  profile: SiteProfile,
): Promise<SiteProfile> {
  const { outline_review, ...rest } = profile;
  await setSetting(db, siteId, "site_profile", rest);
  await setSetting(db, siteId, "outline_review", { enabled: outline_review });
  return getSiteProfile(db, siteId);
}
