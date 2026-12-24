import type { BeforePush as OpenPoints } from "@scp/shared/wordpress";
import { Send } from "lucide-react";
import { t } from "../../i18n/t.js";
import { Button } from "../../ui/Button.js";
import { Dialog } from "../../ui/Dialog.js";
import s from "./draft.module.css";

/** Whether something about this article is open, so a person should see it before the push. */
export function hasOpenPoints({ images_without_alt: alt, refresh }: OpenPoints): boolean {
  return alt.featured || alt.sections > 0 || alt.text > 0 || refresh;
}

/** The open points of one article. `points` is null when they could not be read. */
export function BeforePush({
  points,
  pushing,
  onPush,
  onClose,
  onShowImages,
}: {
  points: OpenPoints | null;
  pushing: boolean;
  onPush: () => void;
  onClose: () => void;
  onShowImages: () => void;
}) {
  const alt = points?.images_without_alt;
  const live = points?.live_post;
  const toImages = (
    <button type="button" className={s.inlineButton} onClick={onShowImages}>
      {t("draft.before.altFix")}
    </button>
  );
  return (
    <Dialog
      open
      onOpenChange={onClose}
      busy={pushing}
      title={t("draft.before.title")}
      description={t("draft.before.body")}
      footer={
        <>
          <Button onClick={onClose} disabled={pushing}>
            {t("common.cancel")}
          </Button>
          <Button variant="primary" icon={<Send />} loading={pushing} onClick={onPush}>
            {t("draft.push.confirm")}
          </Button>
        </>
      }
    >
      {points === null || !alt ? (
        <p>{t("draft.before.failed")}</p>
      ) : (
        <ul className={s.beforeList}>
          {alt.featured && (
            <li>
              {t("draft.before.altFeatured")} {toImages}
            </li>
          )}
          {alt.sections > 0 && (
            <li>
              {t("draft.before.altSections", { count: alt.sections })} {toImages}
            </li>
          )}
          {alt.text > 0 && <li>{t("draft.before.altText", { count: alt.text })}</li>}
          {points.refresh && !live && <li>{t("draft.before.notCompared")}</li>}
          {live?.modified && <li>{t("draft.before.liveModified")}</li>}
          {live && live.lost_images > 0 && (
            <li>
              {live.lost_images === 1
                ? t("draft.before.lostImagesOne")
                : t("draft.before.lostImages", { count: live.lost_images })}
            </li>
          )}
          {live && live.lost_embeds > 0 && (
            <li>
              {live.lost_embeds === 1
                ? t("draft.before.lostEmbedsOne")
                : t("draft.before.lostEmbeds", { count: live.lost_embeds })}
            </li>
          )}
          {live && live.lost_links > 0 && (
            <li>
              {live.lost_links === 1
                ? t("draft.before.lostLinksOne")
                : t("draft.before.lostLinks", { count: live.lost_links })}
            </li>
          )}
          {live && live.lost_images + live.lost_embeds + live.lost_links > 0 && (
            <li>{t("draft.before.lostNote")}</li>
          )}
          {points.refresh && <li>{t("draft.before.refresh")}</li>}
        </ul>
      )}
    </Dialog>
  );
}
