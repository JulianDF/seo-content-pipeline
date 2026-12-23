import { TITLE_MAX, TITLE_MIN } from "@scp/shared/articles";
import type { IdeaView } from "@scp/shared/ideas";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { z } from "zod";
import { ApiError, api } from "../../api/client.js";
import { errorField } from "../../api/errors.js";
import { qk } from "../../api/keys.js";
import { useCurrentUser } from "../../auth/auth.js";
import { useSiteLanguage } from "../../hooks/useSiteLanguage.js";
import { t } from "../../i18n/t.js";
import { Banner } from "../../ui/Banner.js";
import { Button } from "../../ui/Button.js";
import { ContentScope } from "../../ui/ContentScope.js";
import { Dialog, DialogCancel } from "../../ui/Dialog.js";
import { Field } from "../../ui/Field.js";
import { LanguageSelect } from "../../ui/LanguageSelect.js";
import { Link } from "../../ui/Link.js";
import { TextInput } from "../../ui/TextInput.js";
import { RefreshDialog } from "../published/RefreshDialog.js";
import s from "./Dialogs.module.css";
import { useIdeaMutations } from "./data.js";
import { LengthField, parseLength } from "./LengthField.js";
import { NotesField } from "./NotesField.js";
import { refreshPost } from "./why.js";

const createdSchema = z.object({ id: z.string(), job_id: z.string() });
const writerSchema = z.object({ text_model_usable: z.boolean() });
const overlapSchema = z.object({ wp_post_id: z.string(), post_title: z.string() });

type Values = {
  title: string;
  keyword: string;
  length: string;
  language: string;
  notes: string;
};
const EMPTY: Values = { title: "", keyword: "", length: "", language: "", notes: "" };

/**
 * An article of your own, saved as an idea or written now. `from` is the page it was opened on:
 * it decides which of the two is the primary action.
 */
export function NewArticleDialog({
  open,
  from,
  onClose,
}: {
  open: boolean;
  from: "ideas" | "drafts";
  onClose: () => void;
}) {
  const formId = useId();
  const titleRef = useRef<HTMLInputElement>(null);
  const sending = useRef(false);
  const lang = useSiteLanguage();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const isAdmin = useCurrentUser().role === "admin";
  const ideaMutations = useIdeaMutations();
  const [values, setValues] = useState<Values>(EMPTY);
  const [titleBad, setTitleBad] = useState(false);
  const [lengthBad, setLengthBad] = useState(false);
  /** What the server did with a saved idea. */
  const [saved, setSaved] = useState<IdeaView | null>(null);
  /** Set when writing would duplicate a post that already ranks for the keyword. */
  const [overlap, setOverlap] = useState<z.infer<typeof overlapSchema> | null>(null);
  const [refreshing, setRefreshing] = useState<string | null>(null);

  const writer = useQuery({
    queryKey: qk.articles.writerReady(),
    enabled: open,
    staleTime: 0,
    queryFn: ({ signal }) => api.get("/api/site/setup-status", writerSchema, { signal }),
  });
  const noModel = writer.data?.text_model_usable === false;
  const writeIsPrimary = from === "drafts" && !noModel;

  const write = useMutation({
    mutationFn: (body: Record<string, unknown>) => api.post("/api/articles", body, createdSchema),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: qk.articles.all() });
      void qc.invalidateQueries({ queryKey: qk.nav.counts() });
      onClose();
      navigate(`/drafts/${r.id}`);
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === "keyword_ranks") {
        const found = errorField(err, "overlap", overlapSchema);
        if (found) return setOverlap(found);
      }
      if (err instanceof ApiError && err.code === "writing_not_configured") {
        void writer.refetch();
      }
      ideaMutations.showError(err, { title: t("ideas.new.writeFailed") });
    },
    onSettled: () => {
      sending.current = false;
    },
  });
  const busy = write.isPending || ideaMutations.create.isPending;

  function reset() {
    setValues(EMPTY);
    setTitleBad(false);
    setLengthBad(false);
    setSaved(null);
    setOverlap(null);
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: a fresh form each time it opens
  useEffect(() => {
    if (open) reset();
  }, [open]);

  function set(changes: Partial<Values>) {
    setValues((v) => ({ ...v, ...changes }));
  }

  /** The fields both actions share, or null when one of them is not valid. */
  function body(): Record<string, unknown> | null {
    const title = values.title.trim();
    if (title.length < TITLE_MIN) {
      setTitleBad(true);
      titleRef.current?.focus();
      return null;
    }
    const words = parseLength(values.length);
    if (words === undefined) {
      setLengthBad(true);
      return null;
    }
    const keyword = values.keyword.trim();
    const notes = values.notes.trim();
    return {
      title,
      ...(keyword ? { target_keyword: keyword } : {}),
      ...(notes ? { writer_notes: notes } : {}),
      ...(words !== null ? { target_words: words } : {}),
      ...(values.language ? { language: values.language } : {}),
    };
  }

  function save() {
    const fields = body();
    if (!fields || sending.current) return;
    sending.current = true;
    ideaMutations.create.mutate(fields, {
      onSuccess: ({ idea }) => {
        setOverlap(null);
        setSaved(idea);
      },
      onError: (err) => ideaMutations.showError(err, { title: t("ideas.create.failed") }),
      onSettled: () => {
        sending.current = false;
      },
    });
  }

  function writeNow(allowOverlap = false) {
    const fields = body();
    if (!fields || sending.current || noModel) return;
    sending.current = true;
    write.mutate(allowOverlap ? { ...fields, allow_overlap: true } : fields);
  }

  const onOpenChange = (o: boolean) => {
    if (!o) onClose();
  };

  if (refreshing) {
    return (
      <RefreshDialog
        path={`/api/posts/${refreshing}/refresh`}
        typed={{ length: values.length, notes: values.notes }}
        onClose={() => {
          setRefreshing(null);
          onClose();
        }}
      />
    );
  }

  if (saved) {
    const post = refreshPost(saved)?.title;
    const overlaps = saved.evidence.ranking_overlap !== undefined;
    const toIdeas = from === "drafts" && <Link to="/ideas">{t("ideas.new.openIdeas")}</Link>;
    return (
      <Dialog
        open={open}
        onOpenChange={onOpenChange}
        size="sm"
        title={t("ideas.new.title")}
        footer={
          <>
            <Button onClick={reset}>{t("ideas.create.another")}</Button>
            <Button variant="primary" onClick={onClose}>
              {t("ideas.create.done")}
            </Button>
          </>
        }
      >
        {saved.kind === "refresh" ? (
          <Banner tone="info" title={t("ideas.create.refreshTitle")} action={toIdeas}>
            <p>{t("ideas.create.refreshBody")}</p>
            {post && (
              <ContentScope lang={lang}>
                <strong>{post}</strong>
              </ContentScope>
            )}
          </Banner>
        ) : (
          <Banner
            tone={overlaps ? "warning" : "success"}
            title={t("ideas.create.addedTitle")}
            action={toIdeas}
          >
            {overlaps ? t("ideas.create.overlapNote") : t("ideas.create.addedBody")}
          </Banner>
        )}
      </Dialog>
    );
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      busy={busy}
      dirty={Object.values(values).some((v) => v.trim() !== "")}
      initialFocus={titleRef}
      dismissOnBackdrop={false}
      title={t("ideas.new.title")}
      description={t("ideas.new.description")}
      footer={
        overlap ? (
          <>
            <Button disabled={busy} onClick={() => setOverlap(null)}>
              {t("ideas.new.back")}
            </Button>
            <Button loading={write.isPending} onClick={() => writeNow(true)}>
              {t("ideas.new.writeAnyway")}
            </Button>
            <Button
              variant="primary"
              disabled={busy}
              onClick={() => setRefreshing(overlap.wp_post_id)}
            >
              {t("refresh.action")}
            </Button>
          </>
        ) : (
          <>
            <DialogCancel>{t("common.cancel")}</DialogCancel>
            <Button
              variant={writeIsPrimary ? "secondary" : "primary"}
              type={writeIsPrimary ? "button" : "submit"}
              form={formId}
              loading={ideaMutations.create.isPending}
              disabled={write.isPending}
              onClick={writeIsPrimary ? save : undefined}
            >
              {t("ideas.new.save")}
            </Button>
            <Button
              variant={writeIsPrimary ? "primary" : "secondary"}
              type={writeIsPrimary ? "submit" : "button"}
              form={formId}
              loading={write.isPending}
              disabled={noModel || ideaMutations.create.isPending}
              onClick={writeIsPrimary ? undefined : () => writeNow()}
            >
              {t("ideas.new.write")}
            </Button>
          </>
        )
      }
    >
      {overlap && (
        <Banner tone="warning" title={t("ideas.new.overlapTitle")}>
          <p>{t("ideas.new.overlapBody")}</p>
          <ContentScope lang={lang}>
            <strong>{overlap.post_title}</strong>
          </ContentScope>
        </Banner>
      )}
      {/* Hidden, not removed, while the overlap is shown: what was typed stays. */}
      <form
        id={formId}
        className={s.form}
        hidden={overlap !== null}
        onSubmit={(e) => {
          e.preventDefault();
          if (writeIsPrimary) writeNow();
          else save();
        }}
      >
        <Field
          label={t("ideas.create.titleField")}
          required
          error={titleBad ? t("ideas.edit.titleShort") : undefined}
        >
          <ContentScope lang={lang}>
            <TextInput
              ref={titleRef}
              value={values.title}
              maxLength={TITLE_MAX}
              onChange={(e) => {
                setTitleBad(false);
                set({ title: e.target.value });
              }}
            />
          </ContentScope>
        </Field>
        <Field label={t("ideas.create.keyword")} optional>
          <ContentScope lang={lang}>
            <TextInput
              value={values.keyword}
              maxLength={200}
              onChange={(e) => set({ keyword: e.target.value })}
            />
          </ContentScope>
        </Field>
        <LengthField
          value={values.length}
          invalid={lengthBad}
          onChange={(length) => {
            setLengthBad(false);
            set({ length });
          }}
        />
        <Field label={t("common.language")} help={t("common.language.help")} optional>
          <LanguageSelect value={values.language} onChange={(language) => set({ language })} />
        </Field>
        <NotesField value={values.notes} lang={lang} onChange={(notes) => set({ notes })} />
      </form>
      {noModel && !overlap && (
        <p>
          {t(isAdmin ? "refresh.noModel" : "refresh.noModel.editor")}{" "}
          {isAdmin && <Link to="/settings/models">{t("refresh.openModels")}</Link>}
        </p>
      )}
    </Dialog>
  );
}
