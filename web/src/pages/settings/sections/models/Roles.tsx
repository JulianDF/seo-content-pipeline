import {
  EFFORT_LEVELS,
  type Effort,
  MODEL_ROLES,
  type ModelRole,
  type Provider,
} from "@scp/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../../../../api/client.js";
import { qk } from "../../../../api/keys.js";
import { type MessageKey, t } from "../../../../i18n/t.js";
import { Banner } from "../../../../ui/Banner.js";
import { Button } from "../../../../ui/Button.js";
import { Field } from "../../../../ui/Field.js";
import { RadioGroup } from "../../../../ui/RadioGroup.js";
import { Select } from "../../../../ui/Select.js";
import { Skeleton } from "../../../../ui/Skeleton.js";
import { StatusDot } from "../../../../ui/StatusDot.js";
import { Switch } from "../../../../ui/Switch.js";
import { Tag } from "../../../../ui/Tag.js";
import { TextInput } from "../../../../ui/TextInput.js";
import { useToast } from "../../../../ui/Toast.js";
import { describeError, Group, SectionLoading, useAction } from "../../common.js";
import s from "../../common.module.css";
import {
  modelListSchema,
  type ProviderView,
  type RoleView,
  roleResponseSchema,
  rolesSchema,
} from "../../schemas.js";
import m from "./models.module.css";
import { PROVIDER_LABEL, useProviders } from "./Providers.js";

const OPTIONAL: ReadonlySet<ModelRole> = new Set(["embeddings", "image", "vision"]);

const ROLE_TEXT: Record<
  ModelRole,
  { name: MessageKey; purpose: MessageKey; without?: MessageKey }
> = {
  writing: { name: "settings.role.writing", purpose: "settings.role.writing.purpose" },
  review: { name: "settings.role.review", purpose: "settings.role.review.purpose" },
  editor: { name: "settings.role.editor", purpose: "settings.role.editor.purpose" },
  fast: { name: "settings.role.fast", purpose: "settings.role.fast.purpose" },
  research: { name: "settings.role.research", purpose: "settings.role.research.purpose" },
  vision: {
    name: "settings.role.vision",
    purpose: "settings.role.vision.purpose",
    without: "settings.role.vision.without",
  },
  embeddings: {
    name: "settings.role.embeddings",
    purpose: "settings.role.embeddings.purpose",
    without: "settings.role.embeddings.without",
  },
  image: {
    name: "settings.role.image",
    purpose: "settings.role.image.purpose",
    without: "settings.role.image.without",
  },
};

export function Roles() {
  const roles = useQuery({
    queryKey: qk.settings.item("roles"),
    queryFn: ({ signal }) => api.get("/api/settings/models", rolesSchema, { signal }),
  });
  const providers = useProviders();
  return (
    <Group
      id="roles"
      title={t("settings.models.roles")}
      description={t("settings.models.roles.description")}
    >
      {roles.isPending || providers.isPending ? (
        <SectionLoading>
          <Skeleton lines={5} />
        </SectionLoading>
      ) : roles.isError || providers.isError ? (
        <Banner
          tone="danger"
          title={t("settings.models.loadFailed")}
          action={
            <Button
              size="sm"
              onClick={() => {
                void roles.refetch();
                void providers.refetch();
              }}
            >
              {t("common.retry")}
            </Button>
          }
        >
          {describeError(roles.error ?? providers.error)}
        </Banner>
      ) : (
        <ul className={m.roles} aria-label={t("settings.models.roles")}>
          {MODEL_ROLES.map((r) => {
            const view = roles.data.roles.find((x) => x.role === r);
            return view ? (
              <li key={r} className={m.role}>
                <RoleRow view={view} providers={providers.data.providers} />
              </li>
            ) : null;
          })}
        </ul>
      )}
    </Group>
  );
}

function RoleRow({ view, providers }: { view: RoleView; providers: ProviderView[] }) {
  const qc = useQueryClient();
  const toast = useToast();
  const { run, pending } = useAction();
  const text = ROLE_TEXT[view.role];
  const optional = OPTIONAL.has(view.role);
  const [provider, setProvider] = useState<Provider | "">(view.provider ?? "");
  const [model, setModel] = useState(view.model ?? "");
  const [enabled, setEnabled] = useState(view.enabled);
  const [effort, setEffort] = useState<Effort | null>(view.effort);
  const [error, setError] = useState<string | null>(null);
  const dirty =
    provider !== (view.provider ?? "") ||
    model !== (view.model ?? "") ||
    enabled !== view.enabled ||
    (effort ?? view.effort) !== view.effort;
  const listId = `models-${view.role}`;

  const providerView = providers.find((p) => p.provider === provider);
  const hasKey = providerView?.key.present === true && !providerView.key.problem;
  const models = useQuery({
    queryKey: qk.settings.item("provider-models", provider),
    enabled: provider !== "" && hasKey,
    retry: false,
    staleTime: 5 * 60_000,
    queryFn: ({ signal }) =>
      api.get(`/api/settings/providers/${provider}/models`, modelListSchema, { signal }),
  });
  const known = models.data?.models ?? [];
  const notListed =
    model.trim() !== "" &&
    models.isSuccess &&
    known.length > 0 &&
    !known.some((x) => x.id === model.trim());

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: qk.settings.all() });
    void qc.invalidateQueries({ queryKey: qk.images.capabilities() });
  };

  async function save() {
    if (provider === "" || model.trim() === "") return;
    setError(null);
    const res = await run(
      () =>
        api.put(
          `/api/settings/models/${view.role}`,
          {
            provider,
            model: model.trim(),
            enabled: optional ? enabled : true,
            ...(effort ? { effort } : {}),
          },
          roleResponseSchema,
        ),
      { toast: false },
    );
    if (res.ok) {
      toast.show({ tone: "success", title: t("settings.models.role.saved") });
      refresh();
    } else {
      setError(describeError(res.error));
    }
  }

  async function reset() {
    const res = await run(() => api.send("DELETE", `/api/settings/models/${view.role}`), {
      title: t("settings.models.role.resetFailed"),
    });
    if (res.ok) {
      setProvider("");
      setModel("");
      setEnabled(true);
      setEffort(null);
      refresh();
    }
  }

  const providerOptions = view.available_providers;
  const label = (p: Provider) =>
    providers.find((x) => x.provider === p)?.key.present
      ? t(PROVIDER_LABEL[p])
      : t("settings.models.noKeyOption", { name: t(PROVIDER_LABEL[p]) });

  const state = !view.enabled
    ? { tone: "neutral" as const, word: t("settings.models.role.off") }
    : view.problem
      ? { tone: "danger" as const, word: t("settings.models.role.blocked") }
      : { tone: "success" as const, word: t("settings.models.role.ready") };

  return (
    <>
      <div>
        <h4 className={m.roleName}>{t(text.name)}</h4>
        <p className={m.rolePurpose}>{t(text.purpose)}</p>
        {optional && <Tag>{t("settings.models.optional")}</Tag>}
      </div>
      <form
        className={m.roleBody}
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div className={s.statusLine}>
          <StatusDot tone={state.tone} hollow={!view.enabled}>
            {state.word}
          </StatusDot>
          {view.model && view.provider && !view.problem && (
            <span className={s.muted}>
              {t(PROVIDER_LABEL[view.provider])} · <span className={s.mono}>{view.model}</span>
              {view.source === "default" ? ` · ${t("settings.models.role.default")}` : ""}
            </span>
          )}
        </div>
        {view.enabled && view.problem && (
          <Banner tone="warning" title={t("settings.models.role.cannotRun")}>
            {view.problem}{" "}
            <Button
              size="sm"
              variant="quiet"
              onClick={() => document.getElementById("keys")?.scrollIntoView({ block: "start" })}
            >
              {t("settings.models.role.addKey")}
            </Button>
          </Banner>
        )}
        {!view.enabled && text.without && <p className={s.muted}>{t(text.without)}</p>}
        {optional && text.without && view.enabled && <p className={s.muted}>{t(text.without)}</p>}
        {view.role === "image" ? (
          <RadioGroup
            name="image-provider"
            legend={t("settings.models.provider")}
            orientation="horizontal"
            value={provider}
            onChange={(v) => setProvider(v as Provider)}
            options={providerOptions.map((p) => ({ value: p, label: label(p) }))}
          />
        ) : (
          <Field label={t("settings.models.provider")}>
            <Select value={provider} onChange={(e) => setProvider(e.target.value as Provider | "")}>
              <option value="">{t("settings.models.chooseProvider")}</option>
              {providerOptions.map((p) => (
                <option key={p} value={p}>
                  {label(p)}
                </option>
              ))}
            </Select>
          </Field>
        )}
        <Field
          label={t("settings.models.model")}
          help={
            provider === ""
              ? t("settings.models.model.pickProvider")
              : !hasKey
                ? t("settings.models.model.noKey")
                : models.isPending
                  ? t("settings.models.model.loading")
                  : models.isError
                    ? t("settings.models.model.fallback", { reason: describeError(models.error) })
                    : t("settings.models.model.list", { count: known.length })
          }
          error={notListed ? t("settings.models.model.notListed") : undefined}
        >
          <TextInput
            list={listId}
            value={model}
            mono
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => setModel(e.target.value)}
          />
        </Field>
        <datalist id={listId}>
          {known.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
            </option>
          ))}
        </datalist>
        {view.effort !== null && (
          <Field label={t("settings.models.effort")} help={t("settings.models.effort.help")}>
            <Select
              value={effort ?? view.effort}
              onChange={(e) => setEffort(e.target.value as Effort)}
            >
              {EFFORT_LEVELS.map((level) => (
                <option key={level} value={level}>
                  {t(`settings.models.effort.${level}`)}
                </option>
              ))}
            </Select>
          </Field>
        )}
        {optional && (
          <Switch checked={enabled} onChange={(e) => setEnabled(e.target.checked)}>
            {t("settings.models.role.enabled", { name: t(text.name).toLowerCase() })}
          </Switch>
        )}
        {error && (
          <Banner tone="danger" urgent>
            {error}
          </Banner>
        )}
        <div className={s.actions}>
          <Button
            type="submit"
            variant="primary"
            loading={pending}
            disabled={!dirty || provider === "" || model.trim() === ""}
          >
            {t("settings.models.role.save")}
          </Button>
          {view.source === "settings" && (
            <Button variant="quiet" onClick={() => void reset()} disabled={pending}>
              {t("settings.models.role.reset")}
            </Button>
          )}
        </div>
      </form>
    </>
  );
}
