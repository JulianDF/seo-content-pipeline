import { t } from "../../../i18n/t.js";
import { Group, SectionPage } from "../common.js";
import s from "../common.module.css";
import { Email } from "./notifications/Email.js";
import { Events } from "./notifications/Events.js";
import { Webhook } from "./notifications/Webhook.js";

export default function Notifications() {
  return (
    <SectionPage title={t("settings.nav.notifications")} lede={t("settings.notif.lede")}>
      <Events />
      <Email />
      <Webhook />
      <Group
        id="signature"
        title={t("settings.notif.signature")}
        description={t("settings.notif.signature.description")}
      >
        <ul className={s.steps}>
          <li>{t("settings.notif.signature.headers")}</li>
          <li>{t("settings.notif.signature.formula")}</li>
          <li>{t("settings.notif.signature.raw")}</li>
          <li>{t("settings.notif.signature.age")}</li>
          <li>{t("settings.notif.signature.noIncoming")}</li>
        </ul>
      </Group>
    </SectionPage>
  );
}
