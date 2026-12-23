import { t } from "../../../i18n/t.js";
import { CopyField } from "../../../ui/CopyField.js";
import { Group, SectionPage } from "../common.js";
import s from "../common.module.css";

export default function Backup() {
  return (
    <SectionPage title={t("settings.nav.backup")} lede={t("settings.backup.lede")}>
      <Group
        id="backup"
        title={t("settings.backup.run")}
        description={t("settings.backup.run.description")}
      >
        <div className={s.form}>
          <CopyField
            label={t("settings.backup.cmd.backup")}
            value="scripts/backup.sh [folder]"
            help={t("settings.backup.cmd.backup.help")}
          />
          <ul className={s.steps}>
            <li>{t("settings.backup.what")}</li>
            <li>{t("settings.backup.running")}</li>
            <li>{t("settings.backup.private")}</li>
          </ul>
        </div>
      </Group>
      <Group
        id="restore"
        title={t("settings.backup.restore")}
        description={t("settings.backup.restore.description")}
      >
        <div className={s.form}>
          <CopyField
            label={t("settings.backup.cmd.restore")}
            value="scripts/restore.sh <file.tar> --yes"
            help={t("settings.backup.cmd.restore.help")}
          />
          <ul className={s.steps}>
            <li>{t("settings.backup.restore.check")}</li>
            <li>{t("settings.backup.restore.replaces")}</li>
            <li>{t("settings.backup.restore.dry")}</li>
          </ul>
        </div>
      </Group>
      <Group id="secret" title={t("settings.backup.secret")}>
        <p className={s.lede}>{t("settings.backup.secret.body")}</p>
        <p className={s.lede}>{t("settings.backup.advice")}</p>
      </Group>
    </SectionPage>
  );
}
