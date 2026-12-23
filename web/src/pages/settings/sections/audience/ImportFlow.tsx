import { SIGNAL_KINDS, type SignalKind } from "@scp/shared";
import {
  ignoredColumns,
  type SignalMapping,
  type SignalPreview,
  signalPreviewSchema,
  type WeightScale,
} from "@scp/shared/signals";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { z } from "zod";
import { api } from "../../../../api/client.js";
import { qk } from "../../../../api/keys.js";
import { useUnsaved } from "../../../../hooks/useUnsaved.js";
import { type MessageKey, t } from "../../../../i18n/t.js";
import { Banner } from "../../../../ui/Banner.js";
import { Button } from "../../../../ui/Button.js";
import { Field } from "../../../../ui/Field.js";
import { FileDrop } from "../../../../ui/FileDrop.js";
import { JobProgress } from "../../../../ui/JobProgress.js";
import { Link } from "../../../../ui/Link.js";
import { RadioGroup } from "../../../../ui/RadioGroup.js";
import { Select } from "../../../../ui/Select.js";
import { Spinner } from "../../../../ui/Spinner.js";
import { StatusDot } from "../../../../ui/StatusDot.js";
import { Table } from "../../../../ui/Table.js";
import { TextInput } from "../../../../ui/TextInput.js";
import { describeError } from "../../common.js";
import s from "../../common.module.css";
import { importResultSchema } from "../../schemas.js";
import a from "./audience.module.css";

const ACCEPT = {
  mime: [
    "text/csv",
    "text/tab-separated-values",
    "text/plain",
    "application/vnd.ms-excel",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    ".csv",
    ".tsv",
    ".txt",
    ".xlsx",
    "",
  ],
  label: ".csv, .tsv or .xlsx",
};
const MAX_BYTES = 10 * 1024 * 1024;
const RANK = "__rank";

const KIND_LABEL: Record<SignalKind, MessageKey> = {
  keyword: "settings.audience.kind.keyword",
  question: "settings.audience.kind.question",
  topic: "settings.audience.kind.topic",
  website: "settings.audience.kind.website",
  account: "settings.audience.kind.account",
  page: "settings.audience.kind.page",
  other: "settings.audience.kind.other",
};

type Draft = {
  term: string;
  kindMode: "column" | "fixed";
  kindColumn: string;
  kindFixed: SignalKind;
  fallback: SignalKind | "";
  weight: string; // "" none, RANK, or a column name
  scale: Exclude<WeightScale, "rank">;
  volume: string;
  url: string;
};

function initialDraft(preview: SignalPreview): Draft {
  const m = preview.proposed_mapping;
  const cols = preview.columns;
  const w = m?.weight;
  return {
    term: m?.term ?? cols[0] ?? "",
    kindMode: m?.kind.column ? "column" : "fixed",
    kindColumn: m?.kind.column ?? cols[0] ?? "",
    kindFixed: m?.kind.fixed ?? "keyword",
    fallback: m?.kind.column ? (m.kind.fixed ?? "") : "",
    weight: !w ? "" : w.scale === "rank" ? RANK : (w.column ?? ""),
    scale: w && w.scale !== "rank" ? w.scale : "auto",
    volume: m?.volume ?? "",
    url: m?.url ?? "",
  };
}

function buildMapping(d: Draft, preview: SignalPreview): SignalMapping {
  const proposed = preview.proposed_mapping;
  const kind: SignalMapping["kind"] =
    d.kindMode === "column"
      ? {
          column: d.kindColumn,
          ...(proposed?.kind.column === d.kindColumn && proposed.kind.value_map
            ? { value_map: proposed.kind.value_map }
            : {}),
          ...(d.fallback ? { fixed: d.fallback } : {}),
        }
      : { fixed: d.kindFixed };
  return {
    term: d.term,
    kind,
    ...(d.weight === RANK
      ? { weight: { scale: "rank" as const } }
      : d.weight
        ? { weight: { column: d.weight, scale: d.scale } }
        : {}),
    ...(d.volume ? { volume: d.volume } : {}),
    ...(d.url ? { url: d.url } : {}),
  };
}

type Stage =
  | { name: "choose" }
  | { name: "reading"; file: File }
  | { name: "map"; file: File; preview: SignalPreview }
  | { name: "importing"; file: File; preview: SignalPreview }
  | { name: "done"; result: z.infer<typeof importResultSchema> };

const CONFIDENCE: Record<
  SignalPreview["mapping_source"],
  { tone: "success" | "info" | "warning" | "neutral"; label: MessageKey }
> = {
  saved: { tone: "success", label: "settings.audience.confidence.saved" },
  preset: { tone: "success", label: "settings.audience.confidence.preset" },
  heuristic: { tone: "info", label: "settings.audience.confidence.heuristic" },
  model: { tone: "warning", label: "settings.audience.confidence.model" },
  none: { tone: "neutral", label: "settings.audience.confidence.none" },
};

export function ImportFlow() {
  const qc = useQueryClient();
  const [stage, setStage] = useState<Stage>({ name: "choose" });
  const [error, setError] = useState<string | null>(null);

  async function read(file: File) {
    setError(null);
    setStage({ name: "reading", file });
    try {
      const preview = await api.upload("/api/signals/preview", file, signalPreviewSchema);
      setStage({ name: "map", file, preview });
    } catch (err) {
      setError(describeError(err));
      setStage({ name: "choose" });
    }
  }

  async function doImport(file: File, preview: SignalPreview, name: string, draft: Draft) {
    setError(null);
    setStage({ name: "importing", file, preview });
    try {
      const result = await api.upload("/api/signals/sources", file, importResultSchema, {
        fields: { name, mapping: JSON.stringify(buildMapping(draft, preview)) },
      });
      void qc.invalidateQueries({ queryKey: qk.settings.all() });
      setStage({ name: "done", result });
    } catch (err) {
      setError(describeError(err));
      setStage({ name: "map", file, preview });
    }
  }

  return (
    <div className={a.panel}>
      {error && (
        <Banner tone="danger" title={t("settings.audience.import.failed")} urgent>
          {error}
        </Banner>
      )}
      {stage.name === "choose" && (
        <>
          <p className={s.muted}>{t("settings.audience.import.intro")}</p>
          <FileDrop accept={ACCEPT} maxBytes={MAX_BYTES} onFiles={(f) => f[0] && void read(f[0])} />
        </>
      )}
      {stage.name === "reading" && (
        <p className={s.statusLine}>
          <Spinner size="sm" label={null} />
          {t("settings.audience.import.reading", { name: stage.file.name })}
        </p>
      )}
      {(stage.name === "map" || stage.name === "importing") && (
        <MappingStep
          file={stage.file}
          preview={stage.preview}
          busy={stage.name === "importing"}
          onCancel={() => {
            setError(null);
            setStage({ name: "choose" });
          }}
          onImport={(name, draft) => void doImport(stage.file, stage.preview, name, draft)}
        />
      )}
      {stage.name === "done" && (
        <Summary
          result={stage.result}
          onAgain={() => setStage({ name: "choose" })}
          onRebuilt={() => void qc.invalidateQueries({ queryKey: qk.settings.all() })}
        />
      )}
    </div>
  );
}

function MappingStep({
  file,
  preview,
  busy,
  onCancel,
  onImport,
}: {
  file: File;
  preview: SignalPreview;
  busy: boolean;
  onCancel: () => void;
  onImport: (name: string, draft: Draft) => void;
}) {
  const [draft, setDraft] = useState<Draft>(() => initialDraft(preview));
  const [name, setName] = useState(file.name.replace(/\.[^.]+$/, ""));
  const cols = preview.columns;
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const conf = CONFIDENCE[preview.mapping_source];
  // Only choices the person changed: the proposed mapping is not typed input.
  useUnsaved(
    name !== file.name.replace(/\.[^.]+$/, "") ||
      JSON.stringify(draft) !== JSON.stringify(initialDraft(preview)),
  );
  const colOptions = cols.map((c, i) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: column names can repeat
    <option key={`${i}-${c}`} value={c}>
      {c}
    </option>
  ));
  const sample = preview.sample_rows.slice(0, 5);
  const valid =
    name.trim() !== "" &&
    draft.term !== "" &&
    (draft.kindMode === "fixed" || draft.kindColumn !== "");
  // Follows the choices on this form, so the list is what the import will really skip.
  const ignored = valid ? ignoredColumns(cols, buildMapping(draft, preview)) : [];

  return (
    <form
      className={s.stack}
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) onImport(name.trim(), draft);
      }}
    >
      <p>
        {t("settings.audience.map.found", {
          name: file.name,
          rows: preview.row_count,
          columns: cols.length,
        })}
      </p>
      <div className={s.statusLine}>
        <StatusDot tone={conf.tone}>{t(conf.label, { preset: preview.preset ?? "" })}</StatusDot>
      </div>
      {preview.model_error && <Banner tone="warning">{preview.model_error}</Banner>}
      {!preview.has_header && <p className={s.muted}>{t("settings.audience.map.noHeader")}</p>}
      <Table
        className={a.sample}
        caption={t("settings.audience.map.sample")}
        density="compact"
        columns={cols.map((c, i) => ({
          key: `c${i}`,
          header: c,
          cell: (row: string[]) => row[i] ?? "",
        }))}
        rows={sample}
        getRowId={(row) => row.join("\u0001")}
        empty={t("settings.audience.map.noSample")}
      />
      <Field label={t("settings.audience.map.name")} help={t("settings.audience.map.name.help")}>
        <TextInput value={name} maxLength={200} onChange={(e) => setName(e.target.value)} />
      </Field>
      <div className={a.mapGrid}>
        <Field label={t("settings.audience.map.term")} help={t("settings.audience.map.term.help")}>
          <Select value={draft.term} onChange={(e) => set("term", e.target.value)}>
            {colOptions}
          </Select>
        </Field>
        <Field
          label={t("settings.audience.map.volume")}
          help={t("settings.audience.map.volume.help")}
          optional
        >
          <Select value={draft.volume} onChange={(e) => set("volume", e.target.value)}>
            <option value="">{t("settings.audience.map.none")}</option>
            {colOptions}
          </Select>
        </Field>
        <Field
          label={t("settings.audience.map.url")}
          help={t("settings.audience.map.url.help")}
          optional
        >
          <Select value={draft.url} onChange={(e) => set("url", e.target.value)}>
            <option value="">{t("settings.audience.map.none")}</option>
            {colOptions}
          </Select>
        </Field>
        <Field
          label={t("settings.audience.map.weight")}
          help={t("settings.audience.map.weight.help")}
          optional
        >
          <Select value={draft.weight} onChange={(e) => set("weight", e.target.value)}>
            <option value="">{t("settings.audience.map.none")}</option>
            <option value={RANK}>{t("settings.audience.map.rank")}</option>
            {colOptions}
          </Select>
        </Field>
        {draft.weight !== "" && draft.weight !== RANK && (
          <Field
            label={t("settings.audience.map.scale")}
            help={t("settings.audience.map.scale.help")}
          >
            <Select
              value={draft.scale}
              onChange={(e) => set("scale", e.target.value as Draft["scale"])}
            >
              <option value="auto">{t("settings.audience.scale.auto")}</option>
              <option value="percent">{t("settings.audience.scale.percent")}</option>
              <option value="fraction">{t("settings.audience.scale.fraction")}</option>
            </Select>
          </Field>
        )}
      </div>
      <RadioGroup
        name="kind-mode"
        legend={t("settings.audience.map.kind")}
        help={t("settings.audience.map.kind.help")}
        value={draft.kindMode}
        onChange={(v) => set("kindMode", v as Draft["kindMode"])}
        options={[
          { value: "column", label: t("settings.audience.map.kind.column") },
          { value: "fixed", label: t("settings.audience.map.kind.fixed") },
        ]}
      />
      <div className={a.mapGrid}>
        {draft.kindMode === "column" ? (
          <>
            <Field label={t("settings.audience.map.kindColumn")}>
              <Select value={draft.kindColumn} onChange={(e) => set("kindColumn", e.target.value)}>
                {colOptions}
              </Select>
            </Field>
            <Field
              label={t("settings.audience.map.fallback")}
              help={t("settings.audience.map.fallback.help")}
            >
              <Select
                value={draft.fallback}
                onChange={(e) => set("fallback", e.target.value as SignalKind | "")}
              >
                <option value="">{t("settings.audience.kind.other")}</option>
                {SIGNAL_KINDS.filter((k) => k !== "other").map((k) => (
                  <option key={k} value={k}>
                    {t(KIND_LABEL[k])}
                  </option>
                ))}
              </Select>
            </Field>
          </>
        ) : (
          <Field label={t("settings.audience.map.kindFixed")}>
            <Select
              value={draft.kindFixed}
              onChange={(e) => set("kindFixed", e.target.value as SignalKind)}
            >
              {SIGNAL_KINDS.map((k) => (
                <option key={k} value={k}>
                  {t(KIND_LABEL[k])}
                </option>
              ))}
            </Select>
          </Field>
        )}
      </div>
      <IgnoredColumns items={ignored} />
      <div className={s.actions}>
        <Button type="submit" variant="primary" loading={busy} disabled={!valid}>
          {t("settings.audience.map.import", { rows: preview.row_count })}
        </Button>
        <Button onClick={onCancel} disabled={busy}>
          {t("common.cancel")}
        </Button>
      </div>
    </form>
  );
}

function IgnoredColumns({ items }: { items: { column: string; reason: string }[] }) {
  if (items.length === 0) return null;
  return (
    <div>
      <p>{t("settings.audience.ignored.title", { count: items.length })}</p>
      <ul className={a.skipped}>
        {items.map((i) => (
          <li key={i.column}>
            <strong>{i.column}</strong>: {i.reason}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Summary({
  result,
  onAgain,
  onRebuilt,
}: {
  result: z.infer<typeof importResultSchema>;
  onAgain: () => void;
  onRebuilt: () => void;
}) {
  const sk = result.skipped;
  const skipped = sk.empty + sk.duplicates + sk.weight_missing;
  return (
    <div className={s.stack}>
      <Banner
        tone="success"
        title={t("settings.audience.result.title", { name: result.source.name })}
      >
        {t("settings.audience.result.imported", { count: result.imported })}
      </Banner>
      {skipped > 0 && (
        <div>
          <p>{t("settings.audience.result.skipped", { count: skipped })}</p>
          <ul className={a.skipped}>
            {sk.empty > 0 && <li>{t("settings.audience.result.empty", { count: sk.empty })}</li>}
            {sk.duplicates > 0 && (
              <li>{t("settings.audience.result.duplicates", { count: sk.duplicates })}</li>
            )}
            {sk.weight_missing > 0 && (
              <li>{t("settings.audience.result.weight", { count: sk.weight_missing })}</li>
            )}
          </ul>
        </div>
      )}
      <IgnoredColumns items={result.ignored_columns} />
      {result.rebuild === "queued" && result.rebuild_job_id ? (
        <JobProgress
          jobId={result.rebuild_job_id}
          title={t("settings.audience.rebuild.job")}
          onSettled={onRebuilt}
        />
      ) : result.rebuild === "queued" ? (
        <p className={s.muted}>{t("settings.audience.result.rebuild")}</p>
      ) : (
        <p className={s.muted}>
          {t("settings.audience.result.noRebuild")}{" "}
          <Link to="/settings/models">{t("settings.goto.models")}</Link>
        </p>
      )}
      <div className={s.actions}>
        <Button onClick={onAgain}>{t("settings.audience.result.again")}</Button>
      </div>
    </div>
  );
}
