import { MAX_EXEMPLAR_POSTS } from "@scp/shared/articles";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { qk } from "../../api/keys.js";
import { t } from "../../i18n/t.js";
import { Banner } from "../../ui/Banner.js";
import { Button } from "../../ui/Button.js";
import { Skeleton } from "../../ui/Skeleton.js";
import { useToast } from "../../ui/Toast.js";
import { describeError, useAction } from "../settings/common.js";
import { getWriterSettings, saveWriterSettings } from "../settings/writer.js";
import { useReferences } from "./api.js";
import { ExamplePosts } from "./ExamplePosts.js";
import { References } from "./References.js";
import s from "./voice.module.css";

/**
 * Pinned posts and pinned texts, which share one limit. The pinned posts are a writer setting,
 * which only admins may read, so editors see the texts alone.
 */
export function Examples({ isAdmin, lang }: { isAdmin: boolean; lang: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const { run, pending } = useAction();
  const refs = useReferences();
  const writer = useQuery({
    queryKey: qk.settings.item("writer"),
    enabled: isAdmin,
    queryFn: ({ signal }) => getWriterSettings(signal),
  });
  const posts = writer.data?.value.exemplar_post_ids;
  const pinnedTexts = refs.data?.references.filter((r) => r.pinned).length ?? 0;
  const pinned = (posts?.length ?? 0) + pinnedTexts;

  async function pinPosts(ids: string[]) {
    const res = await run(() => saveWriterSettings({ exemplar_post_ids: ids }), {
      title: t("styleGuide.posts.saveFailed"),
    });
    if (!res.ok) return;
    qc.setQueryData(qk.settings.item("writer"), res.value);
    toast.show({ tone: "success", title: t("styleGuide.posts.saved") });
  }

  return (
    <div className={s.stack}>
      <section className={s.section} aria-labelledby="examples-heading">
        <h2 id="examples-heading" className={s.heading}>
          {t("styleGuide.refs.heading")}
        </h2>
        <p className={s.muted}>{t("styleGuide.refs.intro")}</p>
        <p className={s.muted}>{t("styleGuide.refs.order")}</p>
        {posts && refs.data && (
          <p className={s.label} aria-live="polite">
            {t("styleGuide.examples.pinned", { count: pinned, max: MAX_EXEMPLAR_POSTS })}
          </p>
        )}
        {posts && pinned > MAX_EXEMPLAR_POSTS && (
          <Banner tone="warning">{t("styleGuide.examples.over")}</Banner>
        )}
      </section>

      {isAdmin && (
        <section className={s.section} aria-labelledby="posts-heading">
          <h2 id="posts-heading" className={s.heading}>
            {t("styleGuide.posts.heading")}
          </h2>
          {writer.data ? (
            <ExamplePosts
              selected={writer.data.value.exemplar_post_ids}
              pinnedTexts={pinnedTexts}
              disabled={pending}
              onChange={(ids) => void pinPosts(ids)}
            />
          ) : writer.isError ? (
            <Banner
              tone="danger"
              title={t("styleGuide.posts.loadFailed")}
              action={
                <Button size="sm" onClick={() => void writer.refetch()}>
                  {t("common.retry")}
                </Button>
              }
            >
              {describeError(writer.error)}
            </Banner>
          ) : (
            <Skeleton lines={4} />
          )}
        </section>
      )}

      <References isAdmin={isAdmin} lang={lang} pinFull={pinned >= MAX_EXEMPLAR_POSTS} />
    </div>
  );
}
