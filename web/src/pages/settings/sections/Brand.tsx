import { useState } from "react";
import { api } from "../../../api/client.js";
import { useBrand } from "../../../brand/useBrand.js";
import { t } from "../../../i18n/t.js";
import { Button } from "../../../ui/Button.js";
import { ConfirmDialog } from "../../../ui/ConfirmDialog.js";
import { Skeleton } from "../../../ui/Skeleton.js";
import { useToast } from "../../../ui/Toast.js";
import { describeError, Group, SectionLoading, SectionPage } from "../common.js";
import { BrandForm } from "./brand/BrandForm.js";
import s from "./brand/brand.module.css";
import { LogoSlot } from "./brand/LogoSlot.js";
import { useBrandCommit } from "./brand/useBrandCommit.js";

/** Settings > Brand (admin): product name, accent colour, logos and favicon. */
export default function Brand() {
  const brand = useBrand();
  const commit = useBrandCommit();
  const toast = useToast();
  const [confirmReset, setConfirmReset] = useState(false);
  // A reset also throws away what was typed.
  const [resets, setResets] = useState(0);

  if (!brand.ready) {
    return (
      <SectionPage title={t("settings.nav.brand")} lede={t("settings.brand.lede")}>
        <SectionLoading>
          <Skeleton lines={4} />
        </SectionLoading>
      </SectionPage>
    );
  }
  // The form works on the server's shape; rebuild it from the app's Brand.
  const dto = {
    name: brand.name,
    accent: brand.accent,
    logo_light_url: brand.logoLightUrl,
    logo_dark_url: brand.logoDarkUrl,
    favicon_url: brand.faviconUrl,
    updated_at: brand.updatedAt,
  };

  async function reset() {
    try {
      await api.send("DELETE", "/api/brand");
      await commit();
      setResets((n) => n + 1);
      toast.show({ tone: "success", title: t("settings.brand.reset.done") });
    } catch (err) {
      toast.show({
        tone: "danger",
        title: t("settings.brand.reset.failed"),
        description: describeError(err),
      });
      throw err;
    }
  }

  return (
    <SectionPage title={t("settings.nav.brand")} lede={t("settings.brand.lede")}>
      <BrandForm key={resets} brand={dto} />
      <Group
        id="logos"
        title={t("settings.brand.logos")}
        description={t("settings.brand.logos.description")}
      >
        <div className={s.slots}>
          <LogoSlot slot="light" brand={dto} name={brand.name} />
          <LogoSlot slot="dark" brand={dto} name={brand.name} />
          <LogoSlot slot="favicon" brand={dto} name={brand.name} />
        </div>
      </Group>
      <div className={s.resetRow}>
        <Button variant="secondary" onClick={() => setConfirmReset(true)}>
          {t("settings.brand.reset")}
        </Button>
      </div>
      <ConfirmDialog
        open={confirmReset}
        onOpenChange={setConfirmReset}
        title={t("settings.brand.reset.title")}
        description={t("settings.brand.reset.body")}
        confirmLabel={t("settings.brand.reset.confirm")}
        danger
        onConfirm={reset}
      />
    </SectionPage>
  );
}
