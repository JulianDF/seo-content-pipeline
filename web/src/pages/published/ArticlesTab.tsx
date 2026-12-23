import { useMemo } from "react";
import { Link as RouterLink } from "react-router-dom";
import { useSiteLanguage } from "../../hooks/useSiteLanguage.js";
import { formatDate, formatNumber, formatRelative, t } from "../../i18n/t.js";
import { Banner } from "../../ui/Banner.js";
import { Button } from "../../ui/Button.js";
import { Checkbox } from "../../ui/Checkbox.js";
import { ContentScope } from "../../ui/ContentScope.js";
import { EmptyState } from "../../ui/EmptyState.js";
import { Link } from "../../ui/Link.js";
import { List, ListItem } from "../../ui/List.js";
import { Pagination } from "../../ui/Pagination.js";
import { Skeleton } from "../../ui/Skeleton.js";
import { Table, type TableColumn, type TableSort } from "../../ui/Table.js";
import { TextInput } from "../../ui/TextInput.js";
import { ToggleGroup } from "../../ui/ToggleGroup.js";
import s from "./ArticlesTab.module.css";
import {
  type PageRow,
  useAllPages,
  useConnection,
  usePushedArticles,
  useSummary,
  useSyncedPosts,
  useUnpublished,
} from "./api.js";
import { Change } from "./Change.js";
import { formatCtr, formatPosition } from "./format.js";
import { NotLive } from "./NotLive.js";
import { filterAndSortRows } from "./rows.js";
import { Summary } from "./Summary.js";
import type { ListState } from "./state.js";

const PAGE_SIZE = 25;
const SETTINGS_PATH = "/settings/performance";

function FallbackLists({ lang }: { lang: string }) {
  const articles = usePushedArticles(true);
  const posts = useSyncedPosts(true);
  // Articles listed as not yet published are not repeated here.
  const notLive = useUnpublished();
  const notLiveIds = new Set(notLive.data?.articles.map((a) => a.id));
  const live = articles.data?.articles.filter((a) => !notLiveIds.has(a.id)) ?? [];
  const allAbove = live.length === 0 && (articles.data?.articles.length ?? 0) > 0;
  const nothing =
    articles.data?.articles.length === 0 &&
    posts.data?.posts.length === 0 &&
    !articles.isError &&
    !posts.isError;
  if (nothing) {
    return (
      <EmptyState
        title={t("published.empty.title")}
        action={<Link to="/drafts">{t("published.empty.action")}</Link>}
      >
        {t("published.empty.body")}
      </EmptyState>
    );
  }
  return (
    <div className={s.fallback}>
      {!allAbove && (
        <section aria-labelledby="pub-fb-articles">
          <h2 id="pub-fb-articles" className={s.sectionTitle}>
            {t("published.fallback.articles")}
          </h2>
          {articles.isPending || notLive.isPending ? (
            <Skeleton lines={3} />
          ) : articles.isError ? (
            <p className={s.error}>{t("published.table.loadFailed")}</p>
          ) : live.length === 0 ? (
            <p className={s.muted}>{t("published.fallback.articlesEmpty")}</p>
          ) : (
            <List aria-label={t("published.fallback.articles")}>
              {live.map((a) => (
                <ListItem
                  key={a.id}
                  href={`/drafts/${a.id}`}
                  title={
                    <ContentScope lang={lang} as="span">
                      {a.title}
                    </ContentScope>
                  }
                  meta={t("published.fallback.pushed", { when: formatRelative(a.updated_at) })}
                />
              ))}
            </List>
          )}
        </section>
      )}
      <section aria-labelledby="pub-fb-posts">
        <h2 id="pub-fb-posts" className={s.sectionTitle}>
          {t("published.fallback.posts")}
        </h2>
        {posts.isPending ? (
          <Skeleton lines={3} />
        ) : posts.isError ? (
          <p className={s.error}>{t("published.table.loadFailed")}</p>
        ) : posts.data.posts.length === 0 ? (
          <p className={s.muted}>{t("published.fallback.postsEmpty")}</p>
        ) : (
          <ul className={s.postList}>
            {posts.data.posts.map((p) => (
              <li key={p.id} className={s.postItem}>
                <ContentScope lang={lang} as="span" className={s.postTitle}>
                  <Link to={p.url} external>
                    {p.title}
                  </Link>
                </ContentScope>
                {p.published_at && (
                  <span className={s.muted}>
                    {t("published.fallback.published", { date: formatDate(p.published_at) })}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

export function ArticlesTab({ state }: { state: ListState }) {
  const lang = useSiteLanguage();
  const summary = useSummary();
  const connection = useConnection();
  const pages = useAllPages(state.days);

  const connected = summary.data?.connected ?? false;
  const hasData = (summary.data?.period ?? null) !== null && (summary.data?.posts ?? 0) > 0;
  const connError = connection.data?.connection?.status === "error";

  const filtered = useMemo(
    () =>
      filterAndSortRows(pages.data?.rows ?? [], {
        q: state.q,
        slipping: state.slipping,
        sort: state.sort,
        dir: state.dir,
      }),
    [pages.data, state.q, state.slipping, state.sort, state.dir],
  );

  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const page = Math.min(state.page, pageCount);
  const visible = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  const columns: TableColumn<PageRow>[] = [
    {
      key: "title",
      header: t("published.table.title"),
      sortable: true,
      width: "wide",
      cell: (p) => <TitleCell p={p} lang={lang} />,
    },
    {
      key: "clicks",
      header: t("published.table.clicks"),
      sortable: true,
      numeric: true,
      cell: (p) => formatNumber(p.clicks),
    },
    {
      key: "impressions",
      header: t("published.table.impressions"),
      sortable: true,
      numeric: true,
      priority: "low",
      cell: (p) => formatNumber(p.impressions),
    },
    {
      key: "ctr",
      header: t("published.table.ctr"),
      sortable: true,
      numeric: true,
      priority: "low",
      cell: (p) => formatCtr(p.ctr),
    },
    {
      key: "position",
      header: t("published.table.position"),
      sortable: true,
      numeric: true,
      priority: "low",
      cell: (p) => formatPosition(p.position),
    },
    {
      key: "change",
      header: t("published.table.change"),
      sortable: true,
      numeric: true,
      cell: (p) => (
        <Change
          rel={p.change.clicks_rel}
          abs={p.change.clicks_abs}
          confidence={p.confidence}
          unit={t("published.table.clicks").toLowerCase()}
        />
      ),
    },
  ];

  const bannerAction = (
    <RouterLink to={SETTINGS_PATH} className={s.bannerLink}>
      {t("published.banner.action")}
    </RouterLink>
  );

  return (
    <div className={s.root}>
      <NotLive lang={lang} />

      <Summary />

      {summary.isSuccess && !connected && (
        <Banner
          tone="info"
          title={hasData ? t("published.banner.staleTitle") : t("published.banner.title")}
          action={bannerAction}
        >
          {hasData ? t("published.banner.staleBody") : t("published.banner.body")}
        </Banner>
      )}
      {connected && connError && (
        <Banner
          tone="warning"
          title={t("published.banner.errorTitle")}
          action={
            <RouterLink to={SETTINGS_PATH} className={s.bannerLink}>
              {t("published.banner.errorAction")}
            </RouterLink>
          }
        >
          {connection.data?.connection?.last_error ?? ""}
        </Banner>
      )}
      {connected && !connError && summary.isSuccess && !hasData && (
        <Banner tone="info" title={t("published.banner.waitingTitle")}>
          {t("published.banner.waitingBody")}
        </Banner>
      )}

      {summary.isPending ? null : !hasData ? (
        <FallbackLists lang={lang} />
      ) : (
        <section className={s.listing} aria-labelledby="pub-list-title">
          <div className={s.toolbar}>
            <h2 id="pub-list-title" className="visually-hidden">
              {t("published.table.caption")}
            </h2>
            <div className={s.search}>
              <TextInput
                type="search"
                size="sm"
                aria-label={t("published.search")}
                placeholder={t("published.search.placeholder")}
                value={state.q}
                onChange={(e) => state.set({ q: e.target.value, page: 1 }, true)}
              />
            </div>
            <ToggleGroup
              size="sm"
              label={t("published.period")}
              value={String(state.days)}
              onValueChange={(v) => state.set({ days: v === "90" ? 90 : 28, page: 1 })}
              options={[
                { value: "28", label: t("published.period.28") },
                { value: "90", label: t("published.period.90") },
              ]}
            />
            <Checkbox
              checked={state.slipping}
              onChange={(e) => state.set({ slipping: e.target.checked, page: 1 })}
            >
              {t("published.slipping")}
            </Checkbox>
          </div>

          {state.slipping && <p className={s.note}>{t("published.slipping.help")}</p>}
          {pages.isError ? (
            <Banner tone="danger" title={t("published.table.loadFailed")}>
              <Button size="sm" variant="secondary" onClick={() => void pages.refetch()}>
                {t("common.retry")}
              </Button>
            </Banner>
          ) : (
            <Table
              caption={t("published.table.caption")}
              hideCaption
              columns={columns}
              rows={visible}
              getRowId={(p) => p.wp_post_id}
              getRowLabel={(p) => p.title}
              sort={{ key: state.sort, direction: state.dir }}
              onSortChange={(next: TableSort) =>
                state.set({ sort: next.key, dir: next.direction, page: 1 })
              }
              loading={pages.isPending}
              empty={
                <EmptyState
                  title={t("published.table.empty")}
                  align="center"
                  action={
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => state.set({ q: "", slipping: false, page: 1 })}
                    >
                      {t("published.table.clear")}
                    </Button>
                  }
                >
                  {t("published.table.emptyFiltered")}
                </EmptyState>
              }
            />
          )}
          {filtered.length > PAGE_SIZE && (
            <Pagination
              page={page}
              pageCount={pageCount}
              total={filtered.length}
              pageSize={PAGE_SIZE}
              onPageChange={(p) => state.set({ page: p })}
            />
          )}
          <p className={s.note}>{t("published.correlation")}</p>
        </section>
      )}
    </div>
  );
}

function TitleCell({ p, lang }: { p: PageRow; lang: string }) {
  const fromTool = p.article_id !== null;
  return (
    <div className={s.titleCell}>
      <ContentScope lang={lang} as="span" className={s.titleLine}>
        <RouterLink to={`?post=${p.wp_post_id}`} className={s.titleLink}>
          {p.title}
        </RouterLink>
      </ContentScope>
      <span className={s.meta}>
        {fromTool ? (
          <>
            <span>{t("published.origin.tool")}</span>
            {p.article_id && (
              <RouterLink to={`/drafts/${p.article_id}`} className={s.metaLink}>
                {t("published.origin.draftLink")}
              </RouterLink>
            )}
            {p.length_band && <span>{t("published.meta.length", { band: p.length_band })}</span>}
            {p.playbook_version !== null && (
              <span>{t("published.meta.playbook", { version: String(p.playbook_version) })}</span>
            )}
          </>
        ) : (
          <span>{t("published.origin.existing")}</span>
        )}
      </span>
    </div>
  );
}
