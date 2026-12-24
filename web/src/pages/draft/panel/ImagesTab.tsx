import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ImagePlus, Replace, Search, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError, api } from "../../../api/client.js";
import { useApiErrorToast } from "../../../api/errors.js";
import { useTrackedJob } from "../../../api/jobs.js";
import { qk } from "../../../api/keys.js";
import { useCurrentUser } from "../../../auth/auth.js";
import { t } from "../../../i18n/t.js";
import { Banner } from "../../../ui/Banner.js";
import { Button } from "../../../ui/Button.js";
import { ContentScope } from "../../../ui/ContentScope.js";
import { Dialog } from "../../../ui/Dialog.js";
import { EmptyState } from "../../../ui/EmptyState.js";
import { Field } from "../../../ui/Field.js";
import { Link } from "../../../ui/Link.js";
import { Robot } from "../../../ui/Robot.js";
import { Select } from "../../../ui/Select.js";
import { Spinner } from "../../../ui/Spinner.js";
import { StatusDot } from "../../../ui/StatusDot.js";
import { CharCount, Textarea } from "../../../ui/Textarea.js";
import { TextInput } from "../../../ui/TextInput.js";
import {
  type ArticleDetail,
  type ImageViewT,
  imageGenerateSchema,
  imageListSchema,
  imagePatchResponseSchema,
  suggestListSchema,
  useImageCapabilities,
} from "../api.js";
import { useDraft } from "../context.js";
import { INTRO_KEY } from "../editor/html.js";
import { NotConfiguredBanner, useNotConfigured } from "../notConfigured.js";
import { bodyImages } from "../readiness.js";
import { ProposalCard } from "./ProposalCard.js";
import s from "./panel.module.css";

type Slot = { kind: "featured" } | { kind: "inline"; sectionKey: string; position: number };

function slotsBody(
  detail: ArticleDetail,
  change: { slot: Slot; imageId: string | null },
): {
  featured: string | null;
  inline: { image_id: string; section_key: string; position: number }[];
} {
  let featured = detail.images.featured?.id ?? null;
  let inline = detail.images.inline
    .filter((i) => i.section_key)
    .map((i) => ({ image_id: i.image.id, section_key: i.section_key ?? "", position: i.position }));
  const { slot, imageId } = change;
  if (slot.kind === "featured") featured = imageId;
  else {
    inline = inline.filter(
      (i) => !(i.section_key === slot.sectionKey && i.position === slot.position),
    );
    if (imageId)
      inline.push({ image_id: imageId, section_key: slot.sectionKey, position: slot.position });
  }
  return { featured, inline };
}

/** A slot written as a string, so a generation started here can find its slot after a reload. */
function slotToKey(slot: Slot): string {
  return JSON.stringify(slot);
}
function slotFromKey(key: string | null): Slot | null {
  if (!key) return null;
  try {
    const v = JSON.parse(key) as Partial<Slot> & { kind?: string };
    if (v.kind === "featured") return { kind: "featured" };
    if (v.kind === "inline" && "sectionKey" in v && "position" in v)
      return { kind: "inline", sectionKey: String(v.sectionKey), position: Number(v.position) };
  } catch {
    // Not a slot.
  }
  return null;
}

export function ImagesTab() {
  const draft = useDraft();
  const { detail, articleId } = draft;
  const qc = useQueryClient();
  const showError = useApiErrorToast();
  const caps = useImageCapabilities();
  const isAdmin = useCurrentUser().role === "admin";
  const [picker, setPicker] = useState<Slot | null>(null);
  const [generateFor, setGenerateFor] = useState<Slot | null>(null);
  const [newSection, setNewSection] = useState<string>("");
  const root = useRef<HTMLDivElement>(null);
  const bodyMissingRef = useRef<HTMLDivElement>(null);
  const [genJobId, setGenJobId] = useTrackedJob(`draft:${articleId}:generate`);
  const [genSlotKey, setGenSlotKey] = useTrackedJob(`draft:${articleId}:generate-slot`);
  const genSlot = slotFromKey(genSlotKey);

  // Another part of the page asked for a particular image (the push found no alt text on it).
  const focus = draft.imageFocus;
  // biome-ignore lint/correctness/useExhaustiveDependencies: run once per request
  useEffect(() => {
    if (!focus) return;
    const el =
      (focus.imageId
        ? root.current?.querySelector<HTMLElement>(`[data-image-id="${CSS.escape(focus.imageId)}"]`)
        : null) ??
      root.current?.querySelector<HTMLElement>("[data-missing-alt]") ??
      bodyMissingRef.current;
    if (!el) return;
    el.scrollIntoView({ block: "center" });
    const control = el.querySelector<HTMLElement>("input, textarea, button");
    (control ?? el).focus({ preventScroll: true });
  }, [focus?.nonce]);

  const setSlot = useMutation({
    mutationFn: (change: { slot: Slot; imageId: string | null }) =>
      api.send("PUT", `/api/articles/${articleId}/images`, slotsBody(detail, change)),
    onSuccess: () => {
      setPicker(null);
      void qc.invalidateQueries({ queryKey: qk.articles.detail(articleId) });
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === "push_running") draft.push.noticed();
      if (err instanceof ApiError && err.code === "image_not_ready") {
        showError(err, { title: t("draft.images.notReady") });
        return;
      }
      showError(err, { title: t("draft.images.slotFailed") });
    },
  });

  const lang = detail.article.language;
  const sections = detail.sections;
  const headingOf = (key: string | null) =>
    key === INTRO_KEY
      ? t("draft.rewrite.intro")
      : (sections.find((x) => x.key === key)?.heading ?? key ?? "");
  const briefFor = (slot: Slot) => {
    const plan = detail.plan;
    if (!plan) return detail.article.title;
    if (slot.kind === "featured")
      return (
        plan.image_briefs.find((b) => b.slot === "featured")?.description ??
        `${detail.article.title}. ${plan.angle}`
      );
    const heading = headingOf(slot.sectionKey);
    return (
      plan.image_briefs.find((b) => b.slot === "section" && b.section_heading === heading)
        ?.description ?? heading
    );
  };

  const body = useMemo(() => bodyImages(draft.fields.html), [draft.fields.html]);
  const bodyMissing = body.filter((b) => b.alt === "").length;
  const usedSections = new Set(detail.images.inline.map((i) => i.section_key));
  const freeSections = sections.filter((x) => !usedSections.has(x.key));
  const generation = caps.data?.generation;

  const placeGenerated = useCallback(
    async (imageId: string) => {
      if (!genSlot) return;
      await setSlot.mutateAsync({ slot: genSlot, imageId });
    },
    [genSlot, setSlot],
  );
  const clearGenerated = useCallback(() => {
    setGenJobId(null);
    setGenSlotKey(null);
  }, [setGenJobId, setGenSlotKey]);
  const genLabel = genSlot
    ? genSlot.kind === "featured"
      ? t("draft.images.featured")
      : headingOf(genSlot.sectionKey)
    : null;

  return (
    <div className={s.stack} ref={root}>
      <p className={s.muted}>
        {t(draft.push.locked ? "draft.push.lockedNote" : "draft.images.help")}
      </p>
      {bodyMissing > 0 && (
        <div ref={bodyMissingRef} tabIndex={-1} data-body-missing>
          <Banner
            tone="warning"
            title={
              bodyMissing === 1
                ? t("draft.images.bodyMissingOne")
                : t("draft.images.bodyMissing", { count: bodyMissing })
            }
          >
            {t("draft.images.bodyMissingHelp")}
          </Banner>
        </div>
      )}
      {genJobId && (
        <ProposalCard
          jobId={genJobId}
          slotLabel={genLabel}
          onPlace={genSlot ? placeGenerated : null}
          onClear={clearGenerated}
        />
      )}

      <section className={s.stack} aria-labelledby="img-featured">
        <h3 id="img-featured" className={s.groupTitle}>
          {t("draft.images.featured")}
        </h3>
        <SlotCard
          image={detail.images.featured}
          lang={lang}
          busy={setSlot.isPending}
          onReplace={() => setPicker({ kind: "featured" })}
          onGenerate={() => setGenerateFor({ kind: "featured" })}
          onRemove={() => setSlot.mutate({ slot: { kind: "featured" }, imageId: null })}
          canGenerate={generation?.usable ?? false}
        />
      </section>

      <section className={s.stack} aria-labelledby="img-inline">
        <h3 id="img-inline" className={s.groupTitle}>
          {t("draft.images.inline", { count: detail.images.inline.length })}
        </h3>
        {detail.images.inline.length === 0 && (
          <p className={s.muted}>{t("draft.images.inlineNone")}</p>
        )}
        {detail.images.inline.map((i) => {
          const slot: Slot = {
            kind: "inline",
            sectionKey: i.section_key ?? INTRO_KEY,
            position: i.position,
          };
          return (
            <div key={`${i.section_key}-${i.position}`} className={s.stack}>
              <p className={s.label}>{headingOf(i.section_key)}</p>
              <SlotCard
                image={i.image}
                lang={lang}
                busy={setSlot.isPending}
                onReplace={() => setPicker(slot)}
                onGenerate={() => setGenerateFor(slot)}
                onRemove={() => setSlot.mutate({ slot, imageId: null })}
                canGenerate={generation?.usable ?? false}
              />
            </div>
          );
        })}
        {draft.editable && freeSections.length > 0 && (
          <div className={s.addRow}>
            <Field label={t("draft.images.addTo")}>
              <Select value={newSection} onChange={(e) => setNewSection(e.target.value)}>
                <option value="">{t("draft.images.chooseSection")}</option>
                {freeSections.map((x) => (
                  <option key={x.key} value={x.key}>
                    {headingOf(x.key)}
                  </option>
                ))}
              </Select>
            </Field>
            <Button
              size="sm"
              icon={<ImagePlus />}
              disabled={newSection === ""}
              onClick={() =>
                setPicker({
                  kind: "inline",
                  sectionKey: newSection,
                  position: detail.images.inline.length,
                })
              }
            >
              {t("draft.images.pick")}
            </Button>
          </div>
        )}
      </section>

      {generation && !generation.usable && (
        <p className={s.muted}>
          {t("draft.images.generateUnavailable")}{" "}
          {isAdmin ? (
            <Link to="/settings/models">{t("draft.models.open")}</Link>
          ) : (
            t("draft.images.askAdmin")
          )}
        </p>
      )}

      <PickerDialog
        slot={picker}
        text={picker ? briefFor(picker) : ""}
        exclude={[
          ...(detail.images.featured ? [detail.images.featured.id] : []),
          ...detail.images.inline.map((i) => i.image.id),
        ]}
        lang={lang}
        busy={setSlot.isPending}
        onClose={() => setPicker(null)}
        onPick={(img) => picker && setSlot.mutate({ slot: picker, imageId: img.id })}
      />
      <GenerateDialog
        slot={generateFor}
        prompt={generateFor ? briefFor(generateFor) : ""}
        busy={genJobId !== null}
        onClose={() => setGenerateFor(null)}
        onStarted={(jobId) => {
          if (generateFor) setGenSlotKey(slotToKey(generateFor));
          setGenJobId(jobId);
          setGenerateFor(null);
        }}
      />
    </div>
  );
}

function SlotCard({
  image,
  lang,
  busy,
  onReplace,
  onGenerate,
  onRemove,
  canGenerate,
}: {
  image: ImageViewT | null;
  lang: string;
  busy: boolean;
  onReplace: () => void;
  onGenerate: () => void;
  onRemove: () => void;
  canGenerate: boolean;
}) {
  const draft = useDraft();
  const qc = useQueryClient();
  const showError = useApiErrorToast();
  const [alt, setAlt] = useState(image?.alt_text ?? "");
  const [editing, setEditing] = useState(false);
  const saveAlt = useMutation({
    mutationFn: (value: string) =>
      api.patch(`/api/images/${image?.id}`, { alt_text: value }, imagePatchResponseSchema),
    onSuccess: () => {
      setEditing(false);
      void qc.invalidateQueries({ queryKey: qk.articles.detail(draft.articleId) });
      void qc.invalidateQueries({ queryKey: qk.images.all() });
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === "push_running") draft.push.noticed();
      showError(err, { title: t("draft.images.altFailed") });
    },
  });

  if (!image) {
    return (
      <EmptyState
        title={t("draft.images.empty")}
        action={
          draft.editable ? (
            <div className={s.actions}>
              <Button size="sm" icon={<ImagePlus />} onClick={onReplace}>
                {t("draft.images.pick")}
              </Button>
              <Button
                size="sm"
                variant="quiet"
                icon={<Robot as="images" size="text" />}
                onClick={onGenerate}
              >
                {t("draft.images.generate")}
              </Button>
            </div>
          ) : undefined
        }
      />
    );
  }
  const missing = image.alt_text.trim() === "";
  return (
    <div className={s.imageCard} data-image-id={image.id} data-missing-alt={missing || undefined}>
      <img src={image.url} alt={image.alt_text} className={s.thumb} loading="lazy" />
      {missing ? (
        <StatusDot tone="danger">{t("draft.images.altMissing")}</StatusDot>
      ) : (
        !editing && (
          <ContentScope as="p" lang={lang} className={s.found}>
            {image.alt_text}
          </ContentScope>
        )
      )}
      {(editing || missing) && !draft.push.locked && (
        <form
          className={s.stack}
          onSubmit={(e) => {
            e.preventDefault();
            if (alt.trim() !== "") saveAlt.mutate(alt.trim());
          }}
        >
          <Field
            label={t("draft.images.altLabel")}
            help={t("draft.images.altHelp")}
            aside={<CharCount count={alt.length} max={300} />}
          >
            <ContentScope lang={lang}>
              <TextInput
                size="sm"
                value={alt}
                maxLength={300}
                onChange={(e) => setAlt(e.target.value)}
              />
            </ContentScope>
          </Field>
          <div className={s.actions}>
            <Button
              size="sm"
              type="submit"
              variant="secondary"
              loading={saveAlt.isPending}
              disabled={alt.trim() === ""}
            >
              {t("draft.images.altSave")}
            </Button>
            {editing && (
              <Button size="sm" variant="quiet" onClick={() => setEditing(false)}>
                {t("common.cancel")}
              </Button>
            )}
          </div>
          <p className={s.muted}>{t("draft.images.altShared")}</p>
        </form>
      )}
      {draft.editable && (
        <div className={s.actions}>
          {!editing && !missing && (
            <Button
              size="sm"
              variant="quiet"
              onClick={() => {
                setAlt(image.alt_text);
                setEditing(true);
              }}
            >
              {t("draft.images.altEdit")}
            </Button>
          )}
          <Button size="sm" variant="quiet" icon={<Replace />} onClick={onReplace} disabled={busy}>
            {t("draft.images.replace")}
          </Button>
          <Button
            size="sm"
            variant="quiet"
            icon={<Robot as="images" size="text" />}
            onClick={onGenerate}
            disabled={!canGenerate}
            title={canGenerate ? undefined : t("draft.images.generateUnavailable")}
          >
            {t("draft.images.generate")}
          </Button>
          <Button size="sm" variant="quiet" icon={<Trash2 />} onClick={onRemove} disabled={busy}>
            {t("draft.images.remove")}
          </Button>
        </div>
      )}
    </div>
  );
}

function PickerDialog({
  slot,
  text,
  exclude,
  lang,
  busy,
  onClose,
  onPick,
}: {
  slot: Slot | null;
  text: string;
  exclude: string[];
  lang: string;
  busy: boolean;
  onClose: () => void;
  onPick: (img: ImageViewT) => void;
}) {
  const [q, setQ] = useState("");
  const [submitted, setSubmitted] = useState("");
  const open = slot !== null;
  const suggest = useQuery({
    queryKey: qk.draft.imageSuggest(text, ""),
    enabled: open && submitted === "" && text.trim() !== "",
    queryFn: ({ signal }) =>
      api.get("/api/images/suggest", suggestListSchema, {
        query: { text: text.slice(0, 4000), k: 12, exclude: exclude.join(",") },
        signal,
      }),
  });
  const search = useQuery({
    queryKey: qk.images.list({ q: submitted, status: "ready", draftPicker: true }),
    enabled: open && submitted !== "",
    queryFn: ({ signal }) =>
      api.get("/api/images", imageListSchema, { query: { q: submitted, status: "ready" }, signal }),
  });
  const items =
    submitted !== ""
      ? (search.data?.items ?? []).map((image) => ({
          image,
          reason: undefined as string | undefined,
        }))
      : (suggest.data?.items ?? []).map((i) => ({ image: i.image, reason: i.reason }));
  const loading = submitted !== "" ? search.isPending : suggest.isPending && text.trim() !== "";
  const error = submitted !== "" ? search.error : suggest.error;

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) {
          onClose();
          setQ("");
          setSubmitted("");
        }
      }}
      size="lg"
      title={
        slot?.kind === "featured" ? t("draft.images.pickFeatured") : t("draft.images.pickInline")
      }
      description={submitted ? t("draft.images.searchResults") : t("draft.images.suggestions")}
    >
      <form
        className={s.searchRow}
        onSubmit={(e) => {
          e.preventDefault();
          setSubmitted(q.trim());
        }}
      >
        <TextInput
          size="sm"
          aria-label={t("draft.images.search")}
          placeholder={t("draft.images.search")}
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <Button size="sm" type="submit" icon={<Search />}>
          {t("draft.images.searchAction")}
        </Button>
        {submitted && (
          <Button
            size="sm"
            variant="quiet"
            onClick={() => {
              setQ("");
              setSubmitted("");
            }}
          >
            {t("draft.images.backToSuggestions")}
          </Button>
        )}
      </form>
      {loading && <Spinner label={t("draft.images.loading")} />}
      {error && <Banner tone="danger" title={t("draft.images.loadFailed")} />}
      {!loading && !error && items.length === 0 && (
        <EmptyState title={t("draft.images.noResults")}>
          <Link to="/images">{t("draft.images.openLibrary")}</Link>
        </EmptyState>
      )}
      <ul className={s.grid}>
        {items.map(({ image, reason }) => (
          <li key={image.id} className={s.gridItem}>
            <button
              type="button"
              className={s.pick}
              disabled={busy}
              onClick={() => onPick(image)}
              aria-label={t("draft.images.useThis", {
                name: image.alt_text || image.description || image.id,
              })}
            >
              <img src={image.url} alt="" className={s.gridThumb} loading="lazy" />
            </button>
            <ContentScope as="p" lang={lang} className={s.gridCaption}>
              {image.alt_text || image.description || t("draft.images.noAlt")}
            </ContentScope>
            {image.alt_text === "" && (
              <StatusDot tone="warning">{t("draft.images.altMissing")}</StatusDot>
            )}
            {reason && <p className={s.muted}>{reason}</p>}
          </li>
        ))}
      </ul>
    </Dialog>
  );
}

function GenerateDialog({
  slot,
  prompt: initialPrompt,
  busy,
  onClose,
  onStarted,
}: {
  slot: Slot | null;
  prompt: string;
  /** A generation of this article is already running or waiting for a decision. */
  busy: boolean;
  onClose: () => void;
  onStarted: (jobId: string) => void;
}) {
  const { articleId } = useDraft();
  const caps = useImageCapabilities();
  const models = useNotConfigured();
  const [prompt, setPrompt] = useState(initialPrompt);
  const [problem, setProblem] = useState<string | null>(null);
  const open = slot !== null;
  const usable = caps.data?.generation.usable ?? false;
  useEffect(() => {
    if (slot) {
      setPrompt(initialPrompt);
      setProblem(null);
      models.clear();
    }
  }, [slot, initialPrompt, models.clear]);

  const generate = useMutation({
    mutationFn: () =>
      api.post(
        "/api/images/generate",
        {
          prompt: prompt.trim(),
          article_id: articleId,
          ...(slot?.kind === "inline" ? { section_key: slot.sectionKey } : {}),
        },
        imageGenerateSchema,
      ),
    onSuccess: (res) => {
      setProblem(null);
      onStarted(res.job.id);
    },
    onError: (err) => {
      if (models.capture(err)) return;
      if (err instanceof ApiError && err.code === "too_many_generations")
        setProblem(t("draft.images.tooMany"));
      else setProblem(err instanceof ApiError ? (err.serverMessage ?? err.code) : String(err));
    },
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={t("draft.images.generateTitle")}
      description={t("draft.images.generateBody")}
      dismissOnBackdrop={false}
      footer={
        <>
          <Button onClick={onClose}>{t("common.close")}</Button>
          <Button
            variant="primary"
            icon={<Robot as="images" size="text" />}
            loading={generate.isPending}
            disabled={!usable || prompt.trim().length < 3 || busy}
            onClick={() => generate.mutate()}
          >
            {t("draft.images.generate")}
          </Button>
        </>
      }
    >
      {open && (
        <div className={s.stack}>
          <NotConfiguredBanner problem={models.problem} onDismiss={models.clear} />
          {!usable && caps.data && !models.problem && (
            <Banner tone="warning" title={t("draft.images.generateUnavailable")}>
              {caps.data.generation.problem}{" "}
              <Link to="/settings/models">{t("draft.models.open")}</Link>
            </Banner>
          )}
          {busy && <p className={s.muted}>{t("draft.images.oneAtATime")}</p>}
          {problem && <Banner tone="danger" title={problem} />}
          <Field
            label={t("draft.images.prompt")}
            aside={<CharCount count={prompt.length} max={2000} />}
          >
            <Textarea
              minRows={4}
              maxLength={2000}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
            />
          </Field>
        </div>
      )}
    </Dialog>
  );
}
