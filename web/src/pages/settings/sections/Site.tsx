import { t } from "../../../i18n/t.js";
import { Banner } from "../../../ui/Banner.js";
import { Button } from "../../../ui/Button.js";
import { Skeleton } from "../../../ui/Skeleton.js";
import { describeError, Group, SectionLoading, SectionPage, useIsAdmin } from "../common.js";
import { useSiteProfile } from "../profile.js";
import { Documents } from "./site/Documents.js";
import { ProfileForm } from "./site/ProfileForm.js";
import { Voice } from "./site/Voice.js";

export default function Site() {
  const admin = useIsAdmin();
  const profile = useSiteProfile();
  return (
    <SectionPage title={t("settings.nav.site")} lede={t("settings.site.lede")}>
      <Group id="profile" title={t("settings.site.profile")}>
        {profile.isPending ? (
          <SectionLoading>
            <Skeleton lines={6} />
          </SectionLoading>
        ) : profile.isError ? (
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
      <Voice canEdit={admin} language={profile.data?.profile.language ?? "en"} />
    </SectionPage>
  );
}
