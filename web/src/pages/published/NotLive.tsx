import { useState } from "react";
import { formatRelative, t } from "../../i18n/t.js";
import { Banner } from "../../ui/Banner.js";
import { Button } from "../../ui/Button.js";
import { ContentScope } from "../../ui/ContentScope.js";
import { Link } from "../../ui/Link.js";
import { List, ListItem } from "../../ui/List.js";
import { Skeleton } from "../../ui/Skeleton.js";
import s from "./ArticlesTab.module.css";
import { useUnpublished } from "./api.js";

const SHOWN = 5;

/** Pushed articles that are not live yet. Absent when there are none. */
export function NotLive({ lang }: { lang: string }) {
  const query = useUnpublished();
  const [all, setAll] = useState(false);

  if (query.isPending) return <Skeleton lines={2} />;
  if (query.isError) {
    return (
      <Banner tone="danger" title={t("published.notLive.loadFailed")}>
        <Button size="sm" variant="secondary" onClick={() => void query.refetch()}>
          {t("common.retry")}
        </Button>
      </Banner>
    );
  }
  const { articles } = query.data;
  if (articles.length === 0) return null;
  const visible = all ? articles : articles.slice(0, SHOWN);

  return (
    <section aria-labelledby="pub-not-live">
      <h2 id="pub-not-live" className={s.sectionTitle}>
        {t("published.notLive.title")}
      </h2>
      <p className={s.note}>{t("published.notLive.note")}</p>
      <List aria-label={t("published.notLive.title")}>
        {visible.map((a) => (
          <ListItem
            key={a.id}
            href={`/drafts/${a.id}`}
            title={
              <ContentScope lang={lang} as="span">
                {a.title}
              </ContentScope>
            }
            description={
              a.state === "not_published" ? undefined : t(`published.notLive.state.${a.state}`)
            }
            meta={
              a.pushed_at
                ? t("published.fallback.pushed", { when: formatRelative(a.pushed_at) })
                : undefined
            }
            trailing={
              a.url ? (
                <Link to={a.url} external>
                  {t("published.notLive.open")}
                </Link>
              ) : undefined
            }
          />
        ))}
      </List>
      {articles.length > SHOWN && (
        <Button size="sm" variant="secondary" onClick={() => setAll(!all)}>
          {all
            ? t("published.notLive.showFewer")
            : t("published.notLive.showAll", { count: articles.length })}
        </Button>
      )}
    </section>
  );
}
