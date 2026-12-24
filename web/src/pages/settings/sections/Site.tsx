import { Navigate, useLocation } from "react-router-dom";
import { t } from "../../../i18n/t.js";
import { Banner } from "../../../ui/Banner.js";
import { Button } from "../../../ui/Button.js";
import { Skeleton } from "../../../ui/Skeleton.js";
import {
  describeError,
  Group,
  MovedToStyleGuide,
  SectionLoading,
  SectionPage,
  useIsAdmin,
} from "../common.js";
import { useSiteProfile } from "../profile.js";
import { Documents } from "./site/Documents.js";
import { ProfileForm } from "./site/ProfileForm.js";

export default function Site() {
  const admin = useIsAdmin();
  const profile = useSiteProfile();
  // Old links to the voice profile, which was part of this section.
  if (useLocation().hash === "#voice") return <Navigate to="/style-guide?tab=voice" replace />;
  return (
    <SectionPage title={t("settings.nav.site")} lede={t("settings.site.lede")}>
      <Group id="profile" title={t("settings.site.profile")}>
        {profile.isPending ? (
          <SectionLoading>
            <Skeleton lines={6} />
          </SectionLoading>
        ) : profile.isError && !profile.data ? (
          <Banner
            tone="danger"
            title={t("settings.site.loadFailed")}
            action={
              <Button size="sm" onClick={() => void profile.refetch()}>
                {t("common.retry")}
              </Button>
            }
          >
            {describeError(profile.error)}
          </Banner>
        ) : (
          <ProfileForm initial={profile.data.profile} canEdit={admin} />
        )}
      </Group>
      <Documents canEdit={admin} />
      <MovedToStyleGuide />
    </SectionPage>
  );
}
