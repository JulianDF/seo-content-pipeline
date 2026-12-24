import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "../../../api/client.js";
import { useApiErrorToast } from "../../../api/errors.js";
import { jobErrorMessage } from "../../../api/jobs.js";
import { qk } from "../../../api/keys.js";
import { t } from "../../../i18n/t.js";
import { Banner } from "../../../ui/Banner.js";
import { Button } from "../../../ui/Button.js";
import { ContentScope } from "../../../ui/ContentScope.js";
import { JobProgress } from "../../../ui/JobProgress.js";
import { acceptProposalSchema, useImageGeneration } from "../api.js";
import { useDraft } from "../context.js";
import s from "./panel.module.css";

export type ProposalCardProps = {
  jobId: string;
  /** Where the image was asked for, in words ("Featured image", a heading). Null when unknown. */
  slotLabel: string | null;
  /** Puts a ready image in the slot it was asked for. Resolves when the slot is saved. */
  onPlace: ((imageId: string) => Promise<void>) | null;
  /** Forget the job: the proposal was used, discarded or dismissed. */
  onClear: () => void;
};

/**
 * What an image generation job made. While it runs: its progress. When it is done: the
 * proposed image, to use or discard. Using it accepts the proposal, waits until the library
 * has described it, and then puts it in the slot it was asked for.
 */
export function ProposalCard({ jobId, slotLabel, onPlace, onClear }: ProposalCardProps) {
  const { articleId, detail, push } = useDraft();
  const qc = useQueryClient();
  const showError = useApiErrorToast();
  const gen = useImageGeneration(jobId);
  const [acceptedId, setAcceptedId] = useState<string | null>(null);
  const placed = useRef(false);

  const accept = useMutation({
    mutationFn: (id: string) => api.post(`/api/images/${id}/accept`, {}, acceptProposalSchema),
    onSuccess: (res) => {
      setAcceptedId(res.image.id);
      void qc.invalidateQueries({ queryKey: qk.images.all() });
    },
    onError: (err) => showError(err, { title: t("draft.images.proposalAcceptFailed") }),
  });
  const reject = useMutation({
    mutationFn: (id: string) => api.send("POST", `/api/images/${id}/reject`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.images.all() });
      onClear();
    },
    onError: (err) => showError(err, { title: t("draft.images.proposalRejectFailed") }),
  });

  // After the proposal is accepted the library describes the image; it can go in a slot once ready.
  const accepted = useQuery({
    queryKey: qk.images.detail(acceptedId ?? "none"),
    enabled: acceptedId !== null,
    queryFn: ({ signal }) => api.get(`/api/images/${acceptedId}`, acceptProposalSchema, { signal }),
    refetchInterval: (q) => (q.state.data?.image.status === "ready" ? false : 2000),
  });
  const readyId = accepted.data?.image.status === "ready" ? accepted.data.image.id : null;
  useEffect(() => {
    // Nothing may change during a push: the image is placed when it has ended.
    if (!readyId || placed.current || push.locked) return;
    placed.current = true;
    if (!onPlace) {
      void qc.invalidateQueries({ queryKey: qk.articles.detail(articleId) });
      onClear();
      return;
    }
    onPlace(readyId)
      .then(() => {
        void qc.invalidateQueries({ queryKey: qk.articles.detail(articleId) });
        onClear();
      })
      .catch(() => {
        // The slot save shows its own error; keep the card so the image can be placed by hand.
        placed.current = false;
      });
  }, [readyId, push.locked, onPlace, onClear, qc, articleId]);

  const status = gen.data?.job.status;
  if (gen.isError) {
    return (
      <Banner tone="danger" title={t("draft.images.generateLost")} onDismiss={onClear}>
        {gen.error.message}
      </Banner>
    );
  }
  if (status === undefined || status === "queued" || status === "running") {
    return (
      <JobProgress
        jobId={jobId}
        title={t("draft.images.generating")}
        steps={[{ name: "generate", label: t("draft.images.stepGenerate") }]}
      />
    );
  }
  if (status !== "succeeded") {
    return (
      <Banner
        tone="danger"
        title={t("draft.images.generateFailed")}
        onDismiss={onClear}
        action={
          <Button
            size="sm"
            variant="quiet"
            onClick={() => void qc.invalidateQueries({ queryKey: qk.draft.imageJob(jobId) })}
          >
            {t("common.retry")}
          </Button>
        }
      >
        {jobErrorMessage(gen.data?.job.error) ?? t("draft.images.generateFailedBody")}
      </Banner>
    );
  }

  const image = gen.data?.image ?? null;
  if (!image) {
    return (
      <Banner tone="info" title={t("draft.images.proposalGone")} onDismiss={onClear}>
        {t("draft.images.proposalGoneBody")}
      </Banner>
    );
  }
  const waiting = acceptedId !== null;
  return (
    <section className={s.proposal} aria-labelledby="img-proposal">
      <h3 id="img-proposal" className={s.groupTitle}>
        {t("draft.images.proposalTitle")}
      </h3>
      {slotLabel && <p className={s.muted}>{t("draft.images.proposalFor", { slot: slotLabel })}</p>}
      <img
        src={image.url}
        alt={t("draft.images.proposalAlt")}
        className={s.thumb}
        width={image.width ?? undefined}
        height={image.height ?? undefined}
      />
      {image.prompt && (
        <ContentScope as="p" lang={detail.article.language} className={s.quote}>
          {image.prompt}
        </ContentScope>
      )}
      {waiting ? (
        <p className={s.muted} role="status">
          {t(onPlace ? "draft.images.proposalPlacing" : "draft.images.proposalDescribing")}
        </p>
      ) : (
        <div className={s.actions}>
          <Button
            size="sm"
            variant="primary"
            icon={<Check aria-hidden="true" />}
            disabled={push.locked}
            loading={accept.isPending}
            onClick={() => accept.mutate(image.id)}
          >
            {t("draft.images.proposalUse")}
          </Button>
          <Button
            size="sm"
            icon={<X aria-hidden="true" />}
            loading={reject.isPending}
            onClick={() => reject.mutate(image.id)}
          >
            {t("draft.images.proposalDiscard")}
          </Button>
        </div>
      )}
      {!waiting && <p className={s.muted}>{t("draft.images.proposalNote")}</p>}
    </section>
  );
}
