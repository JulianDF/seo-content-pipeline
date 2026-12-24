import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../../../../api/client.js";
import { qk } from "../../../../api/keys.js";
import { useUnsaved } from "../../../../hooks/useUnsaved.js";
import { t } from "../../../../i18n/t.js";
import { Banner } from "../../../../ui/Banner.js";
import { Button } from "../../../../ui/Button.js";
import { Field } from "../../../../ui/Field.js";
import { Skeleton } from "../../../../ui/Skeleton.js";
import { TextInput } from "../../../../ui/TextInput.js";
import { useToast } from "../../../../ui/Toast.js";
import { describeError, formatUsd, Group, SectionLoading, useAction } from "../../common.js";
import s from "../../common.module.css";
import {
  limitStatusSchema,
  type Pricing,
  pricingSettingSchema,
  rolesSchema,
  usageLimitSettingSchema,
} from "../../schemas.js";
import m from "./models.module.css";

type Row = {
  id: number;
  model: string;
  input: string;
  output: string;
  cached: string;
  search: string;
};

function toRows(p: Pricing): Row[] {
  return Object.entries(p).map(([model, v], i) => ({
    id: i,
    model,
    input: String(v.input_per_mtok),
    output: String(v.output_per_mtok),
    cached: v.cached_input_per_mtok === undefined ? "" : String(v.cached_input_per_mtok),
    search: v.search_per_1k === undefined ? "" : String(v.search_per_1k),
  }));
}

function num(v: string): number | null {
  if (v.trim() === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : Number.NaN;
}

export function Prices() {
  const pricing = useQuery({
    queryKey: qk.settings.item("pricing"),
    queryFn: ({ signal }) => api.get("/api/settings/pricing", pricingSettingSchema, { signal }),
  });
  const roles = useQuery({
    queryKey: qk.settings.item("roles"),
    queryFn: ({ signal }) => api.get("/api/settings/models", rolesSchema, { signal }),
  });
  const status = useQuery({
    queryKey: qk.settings.item("limit-status"),
    queryFn: ({ signal }) => api.get("/api/usage/limit-status", limitStatusSchema, { signal }),
  });
  const unpriced = status.data?.unpriced_models ?? [];
  const modelIds = [
    ...new Set((roles.data?.roles ?? []).map((r) => r.model).filter((x): x is string => !!x)),
  ];
  return (
    <Group
      id="prices"
      title={t("settings.prices.title")}
      description={t("settings.prices.description")}
    >
      {pricing.isPending ? (
        <SectionLoading>
          <Skeleton lines={3} />
        </SectionLoading>
      ) : pricing.isError && !pricing.data ? (
        <Banner
          tone="danger"
          title={t("settings.prices.loadFailed")}
          action={
            <Button size="sm" onClick={() => void pricing.refetch()}>
              {t("common.retry")}
            </Button>
          }
        >
          {describeError(pricing.error)}
        </Banner>
      ) : (
        <PriceForm initial={pricing.data.value} modelIds={modelIds} unpriced={unpriced} />
      )}
    </Group>
  );
}

function PriceForm({
  initial,
  modelIds,
  unpriced,
}: {
  initial: Pricing;
  modelIds: string[];
  unpriced: string[];
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const { run, pending } = useAction();
  // A row for every model that was called this month and has no price yet, ready to fill in.
  const stored = (): Row[] => {
    const base = toRows(initial);
    const extra = unpriced
      .filter((m) => !(m in initial))
      .map((model, i) => ({
        id: base.length + i,
        model,
        input: "",
        output: "",
        cached: "",
        search: "",
      }));
    return [...base, ...extra];
  };
  // Null until something is changed, so the rows follow what is stored.
  const [edited, setEdited] = useState<Row[] | null>(null);
  const rows = edited ?? stored();
  const setRows = (change: (rows: Row[]) => Row[]) => setEdited((cur) => change(cur ?? stored()));
  const [showErrors, setShowErrors] = useState(false);

  const awaiting = (r: Row) =>
    unpriced.includes(r.model.trim()) &&
    r.input === "" &&
    r.output === "" &&
    r.cached === "" &&
    r.search === "";
  const problems = rows.map((r, i) => {
    if (awaiting(r)) return null;
    if (r.model.trim() === "") return t("settings.prices.error.model");
    if (rows.findIndex((x) => x.model.trim() === r.model.trim()) !== i)
      return t("settings.prices.error.duplicate");
    if (
      Number.isNaN(num(r.input)) ||
      num(r.input) === null ||
      Number.isNaN(num(r.output)) ||
      num(r.output) === null
    )
      return t("settings.prices.error.number");
    if (Number.isNaN(num(r.cached)) || Number.isNaN(num(r.search)))
      return t("settings.prices.error.number");
    return null;
  });
  const value = rowsToValue(rows);
  const dirty = JSON.stringify(value) !== JSON.stringify(rowsToValue(toRows(initial)));
  // A row that is only partly filled in is not in `value` yet, but closing would lose it.
  const partial = rows.some(
    (r) =>
      !(r.model.trim() in value) &&
      ([r.input, r.output, r.cached, r.search].some((x) => x !== "") ||
        (r.model.trim() !== "" && !unpriced.includes(r.model.trim()))),
  );
  useUnsaved(dirty || partial);

  function patch(id: number, p: Partial<Row>) {
    setRows((rs) => rs.map((r) => (r.id === id ? { ...r, ...p } : r)));
  }

  async function save() {
    if (problems.some(Boolean)) {
      setShowErrors(true);
      return;
    }
    const res = await run(
      () => api.put("/api/settings/pricing", { value: rowsToValue(rows) }, pricingSettingSchema),
      { title: t("settings.prices.saveFailed") },
    );
    if (res.ok) {
      qc.setQueryData(qk.settings.item("pricing"), res.value);
      setEdited(null);
      toast.show({ tone: "success", title: t("settings.prices.saved") });
      void qc.invalidateQueries({ queryKey: qk.settings.all() });
    }
  }

  return (
    <form
      className={s.stack}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      {rows.length === 0 && <p className={s.muted}>{t("settings.prices.empty")}</p>}
      <ul className={m.priceRows} aria-label={t("settings.prices.title")}>
        {rows.map((r, i) => (
          <li key={r.id} className={m.priceRow}>
            <Field
              label={t("settings.prices.model")}
              help={awaiting(r) ? t("settings.prices.awaiting") : undefined}
              error={showErrors ? problems[i] : undefined}
            >
              <TextInput
                list="settings-price-models"
                value={r.model}
                mono
                autoComplete="off"
                onChange={(e) => patch(r.id, { model: e.target.value })}
              />
            </Field>
            <Field label={t("settings.prices.input")}>
              <TextInput
                type="number"
                inputMode="decimal"
                min={0}
                step="any"
                value={r.input}
                onChange={(e) => patch(r.id, { input: e.target.value })}
              />
            </Field>
            <Field label={t("settings.prices.output")}>
              <TextInput
                type="number"
                inputMode="decimal"
                min={0}
                step="any"
                value={r.output}
                onChange={(e) => patch(r.id, { output: e.target.value })}
              />
            </Field>
            <Field label={t("settings.prices.cached")} optional>
              <TextInput
                type="number"
                inputMode="decimal"
                min={0}
                step="any"
                value={r.cached}
                onChange={(e) => patch(r.id, { cached: e.target.value })}
              />
            </Field>
            <Field label={t("settings.prices.search")} optional>
              <TextInput
                type="number"
                inputMode="decimal"
                min={0}
                step="any"
                value={r.search}
                onChange={(e) => patch(r.id, { search: e.target.value })}
              />
            </Field>
            <Button
              variant="quiet"
              onClick={() => setRows((rs) => rs.filter((x) => x.id !== r.id))}
            >
              {t("settings.prices.remove")}
            </Button>
          </li>
        ))}
      </ul>
      <datalist id="settings-price-models">
        {modelIds.map((id) => (
          <option key={id} value={id} />
        ))}
      </datalist>
      <div className={s.actions}>
        <Button
          onClick={() => {
            setRows((rs) => [
              ...rs,
              {
                id: Math.max(-1, ...rs.map((r) => r.id)) + 1,
                model: "",
                input: "",
                output: "",
                cached: "",
                search: "",
              },
            ]);
          }}
        >
          {t("settings.prices.add")}
        </Button>
        <Button type="submit" variant="primary" loading={pending} disabled={!dirty}>
          {t("settings.prices.save")}
        </Button>
      </div>
    </form>
  );
}

function rowsToValue(rows: Row[]): Pricing {
  const out: Pricing = {};
  for (const r of rows) {
    const input = num(r.input);
    const output = num(r.output);
    if (r.model.trim() === "" || input === null || output === null) continue;
    const cached = num(r.cached);
    const search = num(r.search);
    out[r.model.trim()] = {
      input_per_mtok: input,
      output_per_mtok: output,
      ...(cached !== null && !Number.isNaN(cached) ? { cached_input_per_mtok: cached } : {}),
      ...(search !== null && !Number.isNaN(search) ? { search_per_1k: search } : {}),
    };
  }
  return out;
}

export function SpendingLimit() {
  const qc = useQueryClient();
  const toast = useToast();
  const { run, pending } = useAction();
  const status = useQuery({
    queryKey: qk.settings.item("limit-status"),
    queryFn: ({ signal }) => api.get("/api/usage/limit-status", limitStatusSchema, { signal }),
  });
  const limit = useQuery({
    queryKey: qk.settings.item("usage-limit"),
    queryFn: ({ signal }) =>
      api.get("/api/settings/usage_limit", usageLimitSettingSchema, { signal }),
  });
  const saved = limit.data?.value.monthly_usd ?? null;
  const savedTokens = limit.data?.value.monthly_tokens ?? null;
  const [draft, setDraft] = useState<string | null>(null);
  const [tokenDraft, setTokenDraft] = useState<string | null>(null);
  const value = draft ?? (saved === null ? "" : String(saved));
  const tokenValue = tokenDraft ?? (savedTokens === null ? "" : String(savedTokens));
  const parsed = value.trim() === "" ? null : Number(value);
  const parsedTokens = tokenValue.trim() === "" ? null : Number(tokenValue);
  const invalid = parsed !== null && (!Number.isFinite(parsed) || parsed < 0);
  const invalidTokens =
    parsedTokens !== null && (!Number.isInteger(parsedTokens) || parsedTokens < 0);
  useUnsaved(
    limit.isSuccess &&
      (invalid || invalidTokens || parsed !== saved || parsedTokens !== savedTokens),
  );
  const dirty =
    !invalid &&
    !invalidTokens &&
    (parsed !== saved || parsedTokens !== savedTokens) &&
    limit.isSuccess;

  async function save() {
    if (invalid || invalidTokens) return;
    const res = await run(
      () =>
        api.put(
          "/api/settings/usage_limit",
          { value: { monthly_usd: parsed, monthly_tokens: parsedTokens } },
          usageLimitSettingSchema,
        ),
      { title: t("settings.limit.saveFailed") },
    );
    if (res.ok) {
      setDraft(null);
      setTokenDraft(null);
      toast.show({ tone: "success", title: t("settings.limit.saved") });
      void qc.invalidateQueries({ queryKey: qk.settings.all() });
    }
  }

  const st = status.data;
  const number = new Intl.NumberFormat("en");
  return (
    <Group
      id="limit"
      title={t("settings.limit.title")}
      description={t("settings.limit.description")}
    >
      {st && (
        <div className={s.stack}>
          <p>
            {st.monthly_usd === null
              ? t("settings.limit.spentNoLimit", { spent: formatUsd(st.spent_usd) })
              : t("settings.limit.spent", {
                  spent: formatUsd(st.spent_usd),
                  limit: formatUsd(st.monthly_usd),
                })}
          </p>
          {st.monthly_usd !== null && st.monthly_usd > 0 && (
            <progress
              className={m.meter}
              value={Math.min(st.spent_usd, st.monthly_usd)}
              max={st.monthly_usd}
              aria-label={t("settings.limit.meter")}
            />
          )}
          <p>
            {st.monthly_tokens === null
              ? t("settings.limit.tokensNoLimit", { used: number.format(st.tokens_used) })
              : t("settings.limit.tokens", {
                  used: number.format(st.tokens_used),
                  limit: number.format(st.monthly_tokens),
                })}
          </p>
          {st.monthly_tokens !== null && st.monthly_tokens > 0 && (
            <progress
              className={m.meter}
              value={Math.min(st.tokens_used, st.monthly_tokens)}
              max={st.monthly_tokens}
              aria-label={t("settings.limit.tokensMeter")}
            />
          )}
          {st.unknown_cost_calls > 0 && (
            <p className={s.muted}>
              {t("settings.limit.unknown", { count: st.unknown_cost_calls })}
            </p>
          )}
          {st.cost_note && !st.warning && (
            <Banner tone="info" title={t("settings.usage.costNote")}>
              {st.cost_note}
            </Banner>
          )}
          {st.warning && (
            <Banner tone="warning" title={t("settings.limit.unpriced.title")}>
              {st.warning} {t("settings.limit.unpriced.goto")}
            </Banner>
          )}
          {st.reached && (
            <Banner tone="danger" title={t("settings.limit.reached.title")}>
              {t("settings.limit.reached.body")}
            </Banner>
          )}
        </div>
      )}
      {(status.isError || limit.isError) && (
        <Banner tone="danger" title={t("settings.limit.loadFailed")}>
          {describeError(status.error ?? limit.error)}
        </Banner>
      )}
      <form
        className={s.form}
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Field
          label={t("settings.limit.field")}
          help={t("settings.limit.field.help")}
          error={invalid ? t("settings.limit.invalid") : undefined}
        >
          <TextInput
            type="number"
            inputMode="decimal"
            min={0}
            step="any"
            prefix="$"
            value={value}
            disabled={!limit.isSuccess}
            onChange={(e) => setDraft(e.target.value)}
          />
        </Field>
        <Field
          label={t("settings.limit.tokenField")}
          help={t("settings.limit.tokenField.help")}
          error={invalidTokens ? t("settings.limit.tokenInvalid") : undefined}
        >
          <TextInput
            type="number"
            inputMode="numeric"
            min={0}
            step={1}
            value={tokenValue}
            disabled={!limit.isSuccess}
            onChange={(e) => setTokenDraft(e.target.value)}
          />
        </Field>
        <div className={s.actions}>
          <Button type="submit" variant="primary" loading={pending} disabled={!dirty}>
            {t("settings.limit.save")}
          </Button>
        </div>
      </form>
    </Group>
  );
}
