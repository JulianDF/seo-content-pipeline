import { IMAGE_PAGE_SIZE, NEEDS_DESCRIPTION_TAG } from "@scp/shared/images";
import { IMAGE_ORIGINS, type ImageOrigin } from "@scp/shared/model";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ImagePlus, LayoutGrid, Rows3 } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "../../api/client.js";
import { qk } from "../../api/keys.js";
import { formatBytes, t } from "../../i18n/t.js";
import { Page } from "../../shell/Page.js";
import { Banner } from "../../ui/Banner.js";
import { Button } from "../../ui/Button.js";
import { EmptyState } from "../../ui/EmptyState.js";
import { Field } from "../../ui/Field.js";
import { IconButton } from "../../ui/IconButton.js";
import { Link } from "../../ui/Link.js";
import { Pagination } from "../../ui/Pagination.js";
import { Robot } from "../../ui/Robot.js";
import { Select } from "../../ui/Select.js";
import { Skeleton } from "../../ui/Skeleton.js";
import { Tag } from "../../ui/Tag.js";
import { TextInput } from "../../ui/TextInput.js";
import { useToast } from "../../ui/Toast.js";
import { describeError, useAction } from "../settings/common.js";
import { GenerateDialog } from "./GenerateDialog.js";
import { ImageDetail } from "./ImageDetail.js";
import s from "./images.module.css";
import {
  capabilitiesSchema,
  type Image,
  imageListSchema,
  imageOneSchema,
  okSchema,
} from "./schemas.js";
import { UploadDialog } from "./UploadDialog.js";

type View = "grid" | "list";
type Show = "all" | "needs" | "unused";

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setV(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return v;
}

function label(img: Image): string {
  return img.description || img.alt_text || t("images.untitled");
}

function usedLabel(img: Image): string {
  const n = img.used_in_count ?? 0;
  return n === 0
    ? t("images.unused")
    : t(n === 1 ? "images.usedIn.one" : "images.usedIn.many", { count: n });
}

export default function ImagesPage() {
  const [view, setView] = useState<View>(() => {
    try {
      return localStorage.getItem("scp.images.view") === "list" ? "list" : "grid";
    } catch {
      return "grid";
    }
  });
  const [search, setSearch] = useState("");
  const [origin, setOrigin] = useState<ImageOrigin | "">("");
  const [show, setShow] = useState<Show>("all");
  const [tag, setTag] = useState("");
  const [page, setPage] = useState(1);
  const [openId, setOpenId] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [generating, setGenerating] = useState(false);
  const q = useDebounced(search.trim(), 250);
  const tagQ = useDebounced(tag.trim(), 250);

  // biome-ignore lint/correctness/useExhaustiveDependencies: any filter change returns to page 1
  useEffect(() => setPage(1), [q, origin, show, tagQ]);

  const effectiveTag = show === "needs" ? NEEDS_DESCRIPTION_TAG : tagQ;
  const filters = { q, origin, tag: effectiveTag, unused: show === "unused", page };
  const list = useQuery({
    queryKey: qk.images.list(filters),
    queryFn: ({ signal }) =>
      api.get("/api/images", imageListSchema, {
        query: {
          q: q || undefined,
          origin: origin || undefined,
          tag: effectiveTag || undefined,
          unused: show === "unused" ? "1" : undefined,
          page,
        },
        signal,
      }),
    placeholderData: (prev) => prev,
  });
  const caps = useQuery({
    queryKey: qk.images.capabilities(),
    queryFn: ({ signal }) => api.get("/api/images/capabilities", capabilitiesSchema, { signal }),
  });
  const proposals = useQuery({
    queryKey: qk.images.list({ status: "proposal" }),
    queryFn: ({ signal }) =>
      api.get("/api/images", imageListSchema, { query: { status: "proposal" }, signal }),
  });

  function chooseView(v: View) {
    setView(v);
    try {
      localStorage.setItem("scp.images.view", v);
    } catch {
      // The choice just does not persist.
    }
  }

  const generationUsable = caps.data?.generation.usable === true;
  const filtered = q !== "" || origin !== "" || show !== "all" || tagQ !== "";
  const pageCount = Math.max(
    1,
    Math.ceil((list.data?.total ?? 0) / (list.data?.page_size ?? IMAGE_PAGE_SIZE)),
  );

  return (
    <Page
      title={t("page.images.title")}
      description={t("images.description")}
      actions={
        <>
          {generationUsable && (
            <Button icon={<Robot as="images" size="text" />} onClick={() => setGenerating(true)}>
              {t("images.generate")}
            </Button>
          )}
          <Button
            variant="primary"
            icon={<ImagePlus aria-hidden="true" />}
            onClick={() => setUploading(true)}
          >
            {t("images.upload")}
          </Button>
        </>
      }
    >
      <div className={s.results}>
        {caps.isSuccess && !generationUsable && (
          <p className={s.rowSub}>
            {t("images.generate.unavailable")}{" "}
            <Link to="/settings/models">{t("images.goto.models")}</Link>
          </p>
        )}
        {proposals.data && proposals.data.items.length > 0 && (
          <Proposals items={proposals.data.items} onOpen={setOpenId} />
        )}
        <search className={s.toolbar} aria-label={t("images.filters")}>
          <Field label={t("images.search")} className={s.search}>
            <TextInput
              type="search"
              value={search}
              placeholder={t("images.search.placeholder")}
              onChange={(e) => setSearch(e.target.value)}
            />
          </Field>
          <Field label={t("images.filter.origin")} className={s.filter}>
            <Select value={origin} onChange={(e) => setOrigin(e.target.value as ImageOrigin | "")}>
              <option value="">{t("images.filter.origin.all")}</option>
              {IMAGE_ORIGINS.map((o) => (
                <option key={o} value={o}>
                  {t(`images.origin.${o}`)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t("images.filter.show")} className={s.filter}>
            <Select value={show} onChange={(e) => setShow(e.target.value as Show)}>
              <option value="all">{t("images.filter.show.all")}</option>
              <option value="needs">{t("images.filter.show.needs")}</option>
              <option value="unused">{t("images.filter.show.unused")}</option>
            </Select>
          </Field>
          <Field label={t("images.filter.tag")} className={s.filter}>
            <TextInput
              value={tag}
              disabled={show === "needs"}
              onChange={(e) => setTag(e.target.value)}
            />
          </Field>
          <fieldset className={s.viewToggle}>
            <legend className="visually-hidden">{t("images.view")}</legend>
            <IconButton
              label={t("images.view.grid")}
              icon={<LayoutGrid aria-hidden="true" />}
              aria-pressed={view === "grid"}
              variant={view === "grid" ? "secondary" : "quiet"}
              onClick={() => chooseView("grid")}
            />
            <IconButton
              label={t("images.view.list")}
              icon={<Rows3 aria-hidden="true" />}
              aria-pressed={view === "list"}
              variant={view === "list" ? "secondary" : "quiet"}
              onClick={() => chooseView("list")}
            />
          </fieldset>
        </search>

        <div aria-live="polite" aria-busy={list.isFetching}>
          {list.isPending ? (
            <Skeleton lines={6} />
          ) : list.isError ? (
            <Banner
              tone="danger"
              title={t("images.loadFailed")}
              action={
                <Button size="sm" onClick={() => void list.refetch()}>
                  {t("common.retry")}
                </Button>
              }
            >
              {describeError(list.error)}
            </Banner>
          ) : list.data.items.length === 0 ? (
            filtered ? (
              <EmptyState title={t("images.empty.filtered.title")} as="h2">
                {t("images.empty.filtered.body")}
              </EmptyState>
            ) : (
              <EmptyState
                title={t("images.empty.title")}
                as="h2"
                action={
                  <Button variant="primary" onClick={() => setUploading(true)}>
                    {t("images.upload")}
                  </Button>
                }
              >
                {t("images.empty.body")}
              </EmptyState>
            )
          ) : (
            <div className={s.section}>
              <p className={s.rowSub}>{t("images.count", { count: list.data.total })}</p>
              {view === "grid" ? (
                <ul className={s.grid} aria-label={t("page.images.title")}>
                  {list.data.items.map((img) => (
                    <li key={img.id}>
                      <button type="button" className={s.card} onClick={() => setOpenId(img.id)}>
                        <img className={s.thumb} src={img.url} alt={img.alt_text} loading="lazy" />
                        <span className={s.cardBody}>
                          <span className={s.cardText}>{label(img)}</span>
                          <span className={s.meta}>
                            <span>{t(`images.origin.${img.origin}`)}</span>
                            <span>{usedLabel(img)}</span>
                            {img.needs_description && <Tag tone="warning">{t("images.needs")}</Tag>}
                          </span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <ul className={s.list} aria-label={t("page.images.title")}>
                  {list.data.items.map((img) => (
                    <li key={img.id} className={s.listItem}>
                      <button
                        type="button"
                        className={s.rowButton}
                        onClick={() => setOpenId(img.id)}
                      >
                        <img
                          className={s.rowThumb}
                          src={img.url}
                          alt={img.alt_text}
                          loading="lazy"
                        />
                        <span className={s.rowText}>
                          <span>{label(img)}</span>
                          <span className={s.rowSub}>
                            {[
                              img.alt_text
                                ? `${t("images.alt")}: ${img.alt_text}`
                                : t("images.alt.none"),
                              img.tags.filter((x) => x !== NEEDS_DESCRIPTION_TAG).join(", "),
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </span>
                        </span>
                        <span className={s.meta}>
                          <span>{t(`images.origin.${img.origin}`)}</span>
                          <span>{usedLabel(img)}</span>
                          <span>{formatBytes(img.bytes)}</span>
                          {img.needs_description && <Tag tone="warning">{t("images.needs")}</Tag>}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {pageCount > 1 && (
                <Pagination
                  page={page}
                  pageCount={pageCount}
                  onPageChange={setPage}
                  total={list.data.total}
                  pageSize={list.data.page_size}
                />
              )}
            </div>
          )}
        </div>
      </div>
      <ImageDetail
        id={openId}
        canDescribe={caps.data?.vision === true}
        onClose={() => setOpenId(null)}
      />
      <UploadDialog open={uploading} onClose={() => setUploading(false)} />
      <GenerateDialog
        open={generating}
        onClose={() => setGenerating(false)}
        model={caps.data?.generation.model ?? null}
      />
    </Page>
  );
}

function Proposals({ items, onOpen }: { items: Image[]; onOpen: (id: string) => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const { run } = useAction();
  const [busy, setBusy] = useState<string | null>(null);
  const refresh = () => void qc.invalidateQueries({ queryKey: qk.images.all() });

  async function decide(img: Image, accept: boolean) {
    setBusy(img.id);
    const res = await run(
      () =>
        accept
          ? api.post(`/api/images/${img.id}/accept`, {}, imageOneSchema).then(() => true)
          : api.post(`/api/images/${img.id}/reject`, {}, okSchema).then(() => true),
      { title: accept ? t("images.proposal.acceptFailed") : t("images.proposal.rejectFailed") },
    );
    setBusy(null);
    if (res.ok) {
      toast.show({
        tone: "success",
        title: accept ? t("images.proposal.accepted") : t("images.proposal.rejected"),
      });
      refresh();
    }
  }

  return (
    <section className={s.section} aria-labelledby="images-proposals">
      <h2 id="images-proposals" className={s.sectionTitle}>
        {t("images.proposals", { count: items.length })}
      </h2>
      <p className={s.rowSub}>{t("images.proposals.help")}</p>
      <ul className={s.list}>
        {items.map((img) => (
          <li key={img.id} className={s.proposal}>
            <img
              className={s.proposalImg}
              src={img.url}
              alt={img.alt_text || t("images.proposal.alt")}
            />
            <div className={s.proposalBody}>
              <p className={s.prompt}>{img.prompt ?? t("images.proposal.noPrompt")}</p>
              <p className={s.rowSub}>{img.model ?? t("images.origin.generated")}</p>
              <div className={s.actions}>
                <Button
                  variant="primary"
                  size="sm"
                  loading={busy === img.id}
                  onClick={() => void decide(img, true)}
                >
                  {t("images.proposal.accept")}
                </Button>
                <Button
                  size="sm"
                  disabled={busy === img.id}
                  onClick={() => void decide(img, false)}
                >
                  {t("images.proposal.reject")}
                </Button>
                <Button size="sm" variant="quiet" onClick={() => onOpen(img.id)}>
                  {t("images.proposal.details")}
                </Button>
              </div>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
