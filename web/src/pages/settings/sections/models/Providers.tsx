import { PROVIDERS, type Provider } from "@scp/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../../../../api/client.js";
import { qk } from "../../../../api/keys.js";
import { type MessageKey, t } from "../../../../i18n/t.js";
import { Banner } from "../../../../ui/Banner.js";
import { Button } from "../../../../ui/Button.js";
import { Skeleton } from "../../../../ui/Skeleton.js";
import { StatusDot } from "../../../../ui/StatusDot.js";
import { Tag } from "../../../../ui/Tag.js";
import { describeError, Group, SectionLoading, useAction } from "../../common.js";
import s from "../../common.module.css";
import { SecretField } from "../../SecretField.js";
import {
  keySavedSchema,
  keyTestSchema,
  type ProviderView,
  providersSchema,
} from "../../schemas.js";
import m from "./models.module.css";

export const PROVIDER_LABEL: Record<
  Provider,
  "settings.provider.anthropic" | "settings.provider.openai" | "settings.provider.google"
> = {
  anthropic: "settings.provider.anthropic",
  openai: "settings.provider.openai",
  google: "settings.provider.google",
};

export function useProviders() {
  return useQuery({
    queryKey: qk.settings.item("providers"),
    queryFn: ({ signal }) => api.get("/api/settings/providers", providersSchema, { signal }),
  });
}

export function Providers() {
  const providers = useProviders();
  return (
    <Group
      id="keys"
      title={t("settings.models.keys")}
      description={t("settings.models.keys.description")}
    >
      {providers.isPending ? (
        <SectionLoading>
          <Skeleton lines={4} />
        </SectionLoading>
      ) : providers.isError && !providers.data ? (
        <Banner
          tone="danger"
          title={t("settings.models.loadFailed")}
          action={
            <Button size="sm" onClick={() => void providers.refetch()}>
              {t("common.retry")}
            </Button>
          }
        >
          {describeError(providers.error)}
        </Banner>
      ) : (
        <ul className={m.providers} aria-label={t("settings.models.keys")}>
          {PROVIDERS.map((p) => {
            const view = providers.data.providers.find((x) => x.provider === p);
            return view ? (
              <li key={p} className={m.provider}>
                <ProviderCard view={view} />
              </li>
            ) : null;
          })}
        </ul>
      )}
    </Group>
  );
}

const CAPS: Array<[keyof ProviderView["capabilities"], MessageKey]> = [
  ["text", "settings.cap.text"],
  ["webSearch", "settings.cap.webSearch"],
  ["vision", "settings.cap.vision"],
  ["embeddings", "settings.cap.embeddings"],
  ["image", "settings.cap.image"],
];

function ProviderCard({ view }: { view: ProviderView }) {
  const qc = useQueryClient();
  const { run } = useAction();
  const { run: runTest, pending: testing } = useAction();
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const name = t(PROVIDER_LABEL[view.provider]);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: qk.settings.all() });
    void qc.invalidateQueries({ queryKey: qk.images.capabilities() });
  };

  async function save(value: string, skipTest: boolean): Promise<boolean> {
    setError(null);
    const res = await run(
      () =>
        api.put(`/api/settings/providers/${view.provider}`, { key: value }, keySavedSchema, {
          query: { skip_test: skipTest ? "true" : undefined },
        }),
      { toast: false },
    );
    if (res.ok) {
      setResult(null);
      refresh();
      return true;
    }
    setError(describeError(res.error));
    return false;
  }

  async function remove(): Promise<boolean> {
    const res = await run(() => api.send("DELETE", `/api/settings/providers/${view.provider}`), {
      title: t("settings.models.removeFailed", { name }),
    });
    if (res.ok) {
      setResult(null);
      refresh();
    }
    return res.ok;
  }

  async function test() {
    setResult(null);
    const res = await runTest(
      () => api.post(`/api/settings/providers/${view.provider}/test`, {}, keyTestSchema),
      { toast: false },
    );
    if (res.ok) {
      setResult({
        ok: res.value.ok,
        text: res.value.ok
          ? t("settings.models.test.ok")
          : (res.value.reason ?? t("settings.models.test.failed")),
      });
      void qc.invalidateQueries({ queryKey: qk.settings.item("roles") });
    } else {
      setResult({ ok: false, text: describeError(res.error) });
    }
  }

  const k = view.key;
  return (
    <>
      <div className={m.providerHead}>
        <h4 className={m.providerName}>{name}</h4>
        <ul className={m.caps} aria-label={t("settings.models.capabilities", { name })}>
          {CAPS.filter(([c]) => view.capabilities[c]).map(([c, label]) => (
            <li key={c}>
              <Tag>{t(label)}</Tag>
            </li>
          ))}
        </ul>
      </div>
      {!view.implemented ? (
        <p className={s.muted}>{t("settings.models.notBuilt")}</p>
      ) : (
        <>
          <SecretField
            label={t("settings.models.keyLabel", { name })}
            help={t("settings.models.keyHelp")}
            present={k.present}
            source={k.source === "env" ? "env" : k.source === "settings" ? "saved" : null}
            detail={k.last4 ? t("settings.models.last4", { last4: k.last4 }) : null}
            problem={k.problem}
            error={error}
            onSave={(v) => save(v, false)}
            onSaveAnyway={(v) => save(v, true)}
            onRemove={remove}
            removeTitle={t("settings.models.removeTitle", { name })}
            removeDescription={t("settings.models.removeBody")}
            extra={
              <Button size="sm" variant="quiet" loading={testing} onClick={() => void test()}>
                {t("settings.models.test")}
              </Button>
            }
          />
          {!k.present && <p className={s.muted}>{t("settings.models.noKey")}</p>}
          <div role="status" aria-live="polite">
            {result && (
              <StatusDot tone={result.ok ? "success" : "danger"}>
                {result.ok ? t("settings.models.test.pass") : t("settings.models.test.fail")}
                {": "}
                {result.text}
              </StatusDot>
            )}
          </div>
        </>
      )}
    </>
  );
}
