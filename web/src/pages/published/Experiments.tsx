import { EXPERIMENT_DIMENSIONS, type ExperimentDimension } from "@scp/shared/performance";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowLeft, ArrowUp, Plus } from "lucide-react";
import { useId, useRef, useState } from "react";
import { api } from "../../api/client.js";
import { useApiErrorToast } from "../../api/errors.js";
import { qk } from "../../api/keys.js";
import { useCurrentUser } from "../../auth/auth.js";
import { useSiteLanguage } from "../../hooks/useSiteLanguage.js";
import { formatDate, formatNumber, t } from "../../i18n/t.js";
import { Banner } from "../../ui/Banner.js";
import { Button } from "../../ui/Button.js";
import { ContentScope } from "../../ui/ContentScope.js";
import { Dialog } from "../../ui/Dialog.js";
import { EmptyState } from "../../ui/EmptyState.js";
import { Field } from "../../ui/Field.js";
import { List, ListItem } from "../../ui/List.js";
import { Select } from "../../ui/Select.js";
import { Skeleton } from "../../ui/Skeleton.js";
import { Table, type TableColumn } from "../../ui/Table.js";
import { Textarea } from "../../ui/Textarea.js";
import { TextInput } from "../../ui/TextInput.js";
import {
  type ExperimentResults,
  experimentSchema,
  useExperimentResults,
  useExperiments,
} from "./api.js";
import s from "./Experiments.module.css";
import { EXPERIMENT_MIN_GROUP_SIZE } from "./format.js";
import type { ListState } from "./state.js";

const OFFERED: readonly ExperimentDimension[] = EXPERIMENT_DIMENSIONS;

function dimensionLabel(d: string): string {
  const key = `published.exp.dim.${d}` as const;
  return key in publishedDimKeys ? t(key as keyof typeof publishedDimKeys) : d;
}
const publishedDimKeys = {
  "published.exp.dim.length_band": 1,
  "published.exp.dim.intent": 1,
  "published.exp.dim.cluster": 1,
  "published.exp.dim.playbook_version": 1,
  "published.exp.dim.revised": 1,
  "published.exp.dim.custom": 1,
} as const;

function NewExperiment({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (id: string) => void;
}) {
  const [name, setName] = useState("");
  const [dimension, setDimension] = useState<ExperimentDimension>("length_band");
  const [notes, setNotes] = useState("");
  const [touched, setTouched] = useState(false);
  const qc = useQueryClient();
  const showError = useApiErrorToast();
  const formId = useId();
  const nameRef = useRef<HTMLInputElement>(null);
  const create = useMutation({
    mutationFn: (body: { name: string; dimension: string; notes?: string }) =>
      api.post("/api/experiments", body, experimentWrap),
    onSuccess: ({ experiment }) => {
      void qc.invalidateQueries({ queryKey: qk.experiments.all() });
      setName("");
      setNotes("");
      setTouched(false);
      onOpenChange(false);
      onCreated(experiment.id);
    },
    onError: (err) => showError(err, { title: t("published.exp.createFailed") }),
  });
  const nameError = touched && name.trim() === "" ? t("published.exp.nameRequired") : undefined;

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t("published.exp.dialogTitle")}
      description={t("published.exp.dialogBody")}
      busy={create.isPending}
      initialFocus={nameRef}
      dismissOnBackdrop={false}
      footer={
        <>
          <Button variant="quiet" onClick={() => onOpenChange(false)} disabled={create.isPending}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" form={formId} loading={create.isPending}>
            {t("published.exp.create")}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className={s.form}
        onSubmit={(e) => {
          e.preventDefault();
          setTouched(true);
          if (name.trim() === "") return;
          create.mutate({
            name: name.trim(),
            dimension,
            ...(notes.trim() ? { notes: notes.trim() } : {}),
          });
        }}
      >
        <Field
          label={t("published.exp.name")}
          help={t("published.exp.nameHelp")}
          error={nameError}
          required
        >
          <TextInput
            ref={nameRef}
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={200}
          />
        </Field>
        <Field
          label={t("published.exp.dimension")}
          help={dimension === "custom" ? t("published.exp.customHelp") : undefined}
        >
          <Select
            value={dimension}
            onChange={(e) => setDimension(e.target.value as ExperimentDimension)}
          >
            {OFFERED.map((d) => (
              <option key={d} value={d}>
                {dimensionLabel(d)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t("published.exp.notes")} optional>
          <Textarea
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            minRows={3}
            maxLength={2000}
          />
        </Field>
      </form>
    </Dialog>
  );
}

import { z } from "zod";

const experimentWrap = z.object({ experiment: experimentSchema });

type Group = ExperimentResults["groups"][number];

function Verdict({ r }: { r: ExperimentResults }) {
  const none = r.verdict === "not_enough_data";
  const Icon =
    r.verdict === "likely_higher" ? ArrowUp : r.verdict === "likely_lower" ? ArrowDown : null;
  return (
    <section className={s.verdict} data-verdict={r.verdict} aria-labelledby="exp-verdict">
      <p className={s.verdictLabel}>{t("published.exp.verdict")}</p>
      <h3 id="exp-verdict" className={s.verdictWord}>
        {Icon && <Icon className={s.verdictIcon} aria-hidden="true" />}
        {t(`published.exp.verdict.${r.verdict}`)}
      </h3>
      <p className={s.reading}>{r.reading}</p>
      {!none && <p className={s.caveat}>{t("published.exp.verdict.note")}</p>}
      {none && (
        <p className={s.caveat}>
          {t("published.exp.minGroup", { count: EXPERIMENT_MIN_GROUP_SIZE })}
        </p>
      )}
    </section>
  );
}

function Results({ id, state }: { id: string; state: ListState }) {
  const q = useExperimentResults(id);
  const lang = useSiteLanguage();
  const back = (
    <Button
      variant="quiet"
      size="sm"
      icon={<ArrowLeft aria-hidden="true" />}
      onClick={() => state.set({ exp: null })}
    >
      {t("published.exp.back")}
    </Button>
  );
  if (q.isPending) {
    return (
      <div className={s.root}>
        {back}
        <Skeleton lines={5} />
      </div>
    );
  }
  if (q.isError) {
    return (
      <div className={s.root}>
        {back}
        <Banner tone="danger" title={t("published.exp.resultsFailed")}>
          <Button size="sm" variant="secondary" onClick={() => void q.refetch()}>
            {t("common.retry")}
          </Button>
        </Banner>
      </div>
    );
  }
  const r = q.data;
  const columns: TableColumn<Group>[] = [
    {
      key: "group",
      header: t("published.exp.group"),
      width: "wide",
      cell: (g) => (
        <span className={s.groupName}>
          <ContentScope lang={lang} as="span">
            {g.value}
          </ContentScope>
          {g.is_reference && <span className={s.small}>{t("published.exp.base")}</span>}
        </span>
      ),
    },
    {
      key: "articles",
      header: t("published.exp.articles"),
      numeric: true,
      cell: (g) => {
        const need = Math.max(0, EXPERIMENT_MIN_GROUP_SIZE - g.articles);
        return (
          <span className={s.cellStack}>
            <span className="num">{formatNumber(g.articles)}</span>
            <span className={s.small}>
              {need > 0 ? t("published.exp.needs", { count: need }) : t("published.exp.enough")}
              {g.never_appeared > 0 &&
                ` \u00b7 ${t("published.exp.neverAppeared", { count: g.never_appeared })}`}
              {g.low_confidence_articles > 0 &&
                ` \u00b7 ${t("published.exp.lowConf", { count: g.low_confidence_articles })}`}
            </span>
          </span>
        );
      },
    },
    {
      key: "median",
      header: t("published.exp.medianClicks"),
      numeric: true,
      cell: (g) => (
        <span className={s.cellStack}>
          <span className="num">{formatNumber(round1(g.clicks.median))}</span>
          <span className={s.small}>
            {t("published.exp.spread")}: {formatNumber(round1(g.clicks.q1))} to{" "}
            {formatNumber(round1(g.clicks.q3))}
          </span>
        </span>
      ),
    },
    {
      key: "diff",
      header: t("published.exp.vsBase"),
      numeric: true,
      cell: (g) =>
        g.vs_reference ? (
          <span className={s.cellStack}>
            <span className="num">{signed(g.vs_reference.clicks.diff)}</span>
            <span className={s.small}>
              {t("published.exp.interval", {
                level: formatNumber(r.level),
                low: signed(g.vs_reference.clicks.low),
                high: signed(g.vs_reference.clicks.high),
              })}
            </span>
          </span>
        ) : (
          <span className={s.small}>{"\u2013"}</span>
        ),
    },
  ];
  const ex = r.excluded;
  return (
    <div className={s.root}>
      {back}
      <header>
        <h2 className={s.name}>{r.experiment.name}</h2>
        <p className={s.small}>
          {t("published.exp.compares", { what: dimensionLabel(r.experiment.dimension) })}
          {" \u00b7 "}
          {t("published.exp.created", { date: formatDate(r.experiment.created_at) })}
        </p>
        {r.experiment.notes && <p className={s.notes}>{r.experiment.notes}</p>}
      </header>
      <Verdict r={r} />
      <section aria-labelledby="exp-groups">
        <h3 id="exp-groups" className={s.sectionTitle}>
          {t("published.exp.groups")}
        </h3>
        <Table
          caption={t("published.exp.groupsCaption", { name: r.experiment.name })}
          hideCaption
          columns={columns}
          rows={r.groups}
          getRowId={(g) => g.value}
          density="compact"
          empty={<p className={s.emptyCell}>{t("published.exp.noGroups")}</p>}
        />
        <div className={s.foot}>
          <p className={s.small}>{t("published.exp.measure", { measure: r.measure })}</p>
          {(ex.refresh_articles > 0 || ex.waiting_for_data > 0 || ex.not_tagged > 0) && (
            <p className={s.small}>
              {t("published.exp.excluded")}:{" "}
              {[
                ex.refresh_articles > 0 &&
                  t("published.exp.excludedRefresh", { count: ex.refresh_articles }),
                ex.waiting_for_data > 0 &&
                  t("published.exp.excludedWaiting", { count: ex.waiting_for_data }),
                ex.not_tagged > 0 && t("published.exp.excludedUntagged", { count: ex.not_tagged }),
              ]
                .filter(Boolean)
                .join("; ")}
              .
            </p>
          )}
        </div>
      </section>
    </div>
  );
}

const round1 = (n: number) => Math.round(n * 10) / 10;
function signed(n: number): string {
  const v = round1(n);
  return `${v > 0 ? "+" : v < 0 ? "\u2212" : ""}${formatNumber(Math.abs(v))}`;
}

export function ExperimentsTab({ state }: { state: ListState }) {
  const user = useCurrentUser();
  const q = useExperiments();
  const lang = useSiteLanguage();
  const [creating, setCreating] = useState(false);
  const isAdmin = user.role === "admin";

  if (state.exp) return <Results id={state.exp} state={state} />;

  return (
    <div className={s.root}>
      <div className={s.intro}>
        <p className={s.lead}>{t("published.exp.description")}</p>
        {isAdmin ? (
          <Button icon={<Plus aria-hidden="true" />} onClick={() => setCreating(true)}>
            {t("published.exp.new")}
          </Button>
        ) : (
          <p className={s.small}>{t("published.exp.adminOnly")}</p>
        )}
      </div>
      {q.isPending ? (
        <Skeleton lines={3} />
      ) : q.isError ? (
        <Banner tone="danger" title={t("published.exp.loadFailed")}>
          <Button size="sm" variant="secondary" onClick={() => void q.refetch()}>
            {t("common.retry")}
          </Button>
        </Banner>
      ) : q.data.experiments.length === 0 ? (
        <EmptyState title={t("published.exp.empty")}>{t("published.exp.emptyBody")}</EmptyState>
      ) : (
        <List aria-label={t("published.exp.list")}>
          {q.data.experiments.map((e) => (
            <ListItem
              key={e.id}
              onClick={() => state.set({ exp: e.id })}
              title={
                <ContentScope lang={lang} as="span">
                  {e.name}
                </ContentScope>
              }
              description={t("published.exp.compares", { what: dimensionLabel(e.dimension) })}
              meta={t("published.exp.created", { date: formatDate(e.created_at) })}
            />
          ))}
        </List>
      )}
      <NewExperiment
        open={creating}
        onOpenChange={setCreating}
        onCreated={(id) => state.set({ exp: id })}
      />
    </div>
  );
}
