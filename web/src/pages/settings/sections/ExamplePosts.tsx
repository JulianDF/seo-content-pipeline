import { MAX_EXEMPLAR_POSTS } from "@scp/shared/articles";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Pin, PinOff, Search } from "lucide-react";
import { useState } from "react";
import { api } from "../../../api/client.js";
import { qk } from "../../../api/keys.js";
import { useSiteLanguage } from "../../../hooks/useSiteLanguage.js";
import { formatDate, t } from "../../../i18n/t.js";
import { Banner } from "../../../ui/Banner.js";
import { Button } from "../../../ui/Button.js";
import { ContentScope } from "../../../ui/ContentScope.js";
import { EmptyState } from "../../../ui/EmptyState.js";
import { Field } from "../../../ui/Field.js";
import { Link } from "../../../ui/Link.js";
import { Pagination } from "../../../ui/Pagination.js";
import { Skeleton } from "../../../ui/Skeleton.js";
import { Tag } from "../../../ui/Tag.js";
import { TextInput } from "../../../ui/TextInput.js";
import { describeError } from "../common.js";
import s from "../common.module.css";
import { type WordPressPostPage, wordpressPostPageSchema } from "../schemas.js";
import p from "./examplePosts.module.css";

/** The most pages looked through to find the titles of posts that are already pinned. */
const RESOLVE_PAGES = 8;

type PostRow = WordPressPostPage["posts"][number];

/**
 * Pick up to three synced posts as examples of the site's voice. The posts list has no lookup
 * by id, so titles of pinned posts are read from the first pages of the list.
 */
export function ExamplePosts({
  selected,
  disabled,
  onChange,
}: {
  selected: string[];
  disabled: boolean;
  onChange: (ids: string[]) => void;
}) {
  const lang = useSiteLanguage();
  const [term, setTerm] = useState("");
  const [page, setPage] = useState(1);
  const q = term.trim();

  const list = useQuery({
    queryKey: qk.settings.item("example-posts", q, page),
    placeholderData: keepPreviousData,
    queryFn: ({ signal }) =>
      api.get("/api/wordpress/posts", wordpressPostPageSchema, {
        signal,
        query: { ...(q ? { q } : {}), page },
      }),
  });

  const known = new Map<string, PostRow>();
  for (const post of list.data?.posts ?? []) known.set(post.id, post);

  // Pinned posts that are not on the visible page: look for them in the first pages.
  const missing = selected.filter((id) => !known.has(id));
  const resolved = useQuery({
    queryKey: qk.settings.item("example-posts-resolve", [...missing].sort().join(",")),
    enabled: missing.length > 0,
    staleTime: 5 * 60_000,
    queryFn: async ({ signal }) => {
      const found: PostRow[] = [];
      const want = new Set(missing);
      for (let n = 1; n <= RESOLVE_PAGES && want.size > 0; n += 1) {
        const res = await api.get("/api/wordpress/posts", wordpressPostPageSchema, {
          signal,
          query: { page: n },
        });
        for (const post of res.posts) {
          if (want.delete(post.id)) found.push(post);
        }
        if (n * res.page_size >= res.total) break;
      }
      return found;
    },
  });
  for (const post of resolved.data ?? []) known.set(post.id, post);

  const full = selected.length >= MAX_EXEMPLAR_POSTS;
  const titleOf = (id: string) => known.get(id)?.title || t("settings.writing.examples.unknown");
  const pageCount = list.data ? Math.max(1, Math.ceil(list.data.total / list.data.page_size)) : 1;

  return (
    <div className={s.form}>
      <div className={p.pinned}>
        <p className={s.muted} aria-live="polite">
          {t("settings.writing.examples.pinned", {
            count: selected.length,
            max: MAX_EXEMPLAR_POSTS,
          })}
        </p>
        {selected.length === 0 ? (
          <p className={s.muted}>{t("settings.writing.examples.none")}</p>
        ) : (
          <ul className={p.list}>
            {selected.map((id) => (
              <li key={id} className={p.item}>
                <ContentScope lang={lang} as="span" className={p.title}>
                  {titleOf(id)}
                </ContentScope>
                <Button
                  size="sm"
                  variant="quiet"
                  icon={<PinOff aria-hidden="true" />}
                  disabled={disabled}
                  aria-label={t("settings.writing.examples.unpinLabel", { title: titleOf(id) })}
                  onClick={() => onChange(selected.filter((x) => x !== id))}
                >
                  {t("settings.writing.examples.unpin")}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <Field label={t("settings.writing.examples.search")}>
        <TextInput
          type="search"
          prefix={<Search aria-hidden="true" size={16} />}
          value={term}
          placeholder={t("settings.writing.examples.searchPlaceholder")}
          onChange={(e) => {
            setTerm(e.target.value);
            setPage(1);
          }}
        />
      </Field>

      {list.isPending ? (
        <Skeleton lines={4} />
      ) : list.isError ? (
        <Banner
          tone="danger"
          title={t("settings.writing.examples.loadFailed")}
          action={
            <Button size="sm" onClick={() => void list.refetch()}>
              {t("common.retry")}
            </Button>
          }
        >
          {describeError(list.error)}
        </Banner>
      ) : list.data.posts.length === 0 ? (
        q ? (
          <p className={s.muted}>{t("settings.writing.examples.noMatch")}</p>
        ) : (
          <EmptyState title={t("settings.writing.examples.empty")} />
        )
      ) : (
        <>
          {full && <p className={s.muted}>{t("settings.writing.examples.full")}</p>}
          <ul className={p.list}>
            {list.data.posts.map((post) => {
              const on = selected.includes(post.id);
              return (
                <li key={post.id} className={p.item}>
                  <div className={p.main}>
                    <ContentScope lang={lang} as="span" className={p.title}>
                      {post.url ? (
                        <Link to={post.url} external>
                          {post.title}
                        </Link>
                      ) : (
                        post.title
                      )}
                    </ContentScope>
                    <span className={s.muted}>
                      {[
                        post.published_at ? formatDate(post.published_at) : null,
                        post.word_count
                          ? t("settings.writing.examples.words", { count: post.word_count })
                          : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </div>
                  {on ? <Tag tone="accent">{t("settings.writing.examples.pinnedTag")}</Tag> : null}
                  <Button
                    size="sm"
                    variant={on ? "quiet" : "secondary"}
                    icon={on ? <PinOff aria-hidden="true" /> : <Pin aria-hidden="true" />}
                    disabled={disabled || (!on && full)}
                    aria-label={t(
                      on
                        ? "settings.writing.examples.unpinLabel"
                        : "settings.writing.examples.pinLabel",
                      { title: post.title },
                    )}
                    onClick={() =>
                      onChange(on ? selected.filter((x) => x !== post.id) : [...selected, post.id])
                    }
                  >
                    {on ? t("settings.writing.examples.unpin") : t("settings.writing.examples.pin")}
                  </Button>
                </li>
              );
            })}
          </ul>
          {pageCount > 1 && (
            <Pagination
              page={page}
              pageCount={pageCount}
              onPageChange={setPage}
              total={list.data.total}
              pageSize={list.data.page_size}
            />
          )}
        </>
      )}
      <p className={s.muted}>
        <Link to="/style-guide">{t("settings.writing.examples.styleLink")}</Link>
      </p>
    </div>
  );
}
