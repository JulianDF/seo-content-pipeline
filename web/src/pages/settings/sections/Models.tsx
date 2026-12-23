import { t } from "../../../i18n/t.js";
import { SectionPage } from "../common.js";
import { Prices, SpendingLimit } from "./models/Prices.js";
import { Providers } from "./models/Providers.js";
import { Roles } from "./models/Roles.js";

export default function Models() {
  return (
    <SectionPage title={t("settings.nav.models")} lede={t("settings.models.lede")}>
      <Providers />
      <Roles />
      <Prices />
      <SpendingLimit />
    </SectionPage>
  );
}
