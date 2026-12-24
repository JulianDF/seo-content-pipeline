import { NOTIFICATION_KINDS, type NotificationKind } from "@scp/shared/notifications";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../../../../api/client.js";
import { qk } from "../../../../api/keys.js";
import { useUnsaved } from "../../../../hooks/useUnsaved.js";
import { type MessageKey, t } from "../../../../i18n/t.js";
import { Banner } from "../../../../ui/Banner.js";
import { Button } from "../../../../ui/Button.js";
import { Checkbox } from "../../../../ui/Checkbox.js";
import { ConfirmDialog } from "../../../../ui/ConfirmDialog.js";
import { CopyField } from "../../../../ui/CopyField.js";
import { Field, Fieldset } from "../../../../ui/Field.js";
import { Skeleton } from "../../../../ui/Skeleton.js";
import { StatusDot } from "../../../../ui/StatusDot.js";
import { TextInput } from "../../../../ui/TextInput.js";
import { useToast } from "../../../../ui/Toast.js";
import {
  ConnectionStatusLine,
  describeError,
  Group,
  SectionLoading,
  useAction,
} from "../../common.js";
import s from "../../common.module.css";
import { okSchema, type WebhookConnection, webhookViewSchema } from "../../schemas.js";

const KIND_NAME: Record<NotificationKind, MessageKey> = {
  draft_ready: "settings.notif.kind.draft_ready",
  outline_ready: "settings.notif.kind.outline_ready",
  job_failed: "settings.notif.kind.job_failed",
  playbook_proposal_pending: "settings.notif.kind.playbook_proposal_pending",
  source_suggestions_pending: "settings.notif.kind.source_suggestions_pending",
  style_proposal_pending: "settings.notif.kind.style_proposal_pending",
  refresh_proposed: "settings.notif.kind.refresh_proposed",
  usage_limit_reached: "settings.notif.kind.usage_limit_reached",
  connection_error: "settings.notif.kind.connection_error",
};

export function Webhook() {
  const q = useQuery({
    queryKey: qk.settings.item("notification-webhook"),
    queryFn: ({ signal }) => api.get("/api/notifications/webhook", webhookViewSchema, { signal }),
  });
  // The signing secret is shown once. It lives only here, until the person says they copied it.
  const [secretOnce, setSecretOnce] = useState<string | null>(null);
  return (
    <Group
      id="webhook"
      title={t("settings.notif.webhook")}
      description={t("settings.notif.webhook.description")}
    >
      {secretOnce && (
        <Banner tone="warning" title={t("settings.notif.secret.title")}>
          <p>{t("settings.notif.secret.once")}</p>
          <CopyField label={t("settings.notif.secret.label")} value={secretOnce} />
          <div className={s.actions}>
            <Button size="sm" onClick={() => setSecretOnce(null)}>
              {t("settings.notif.secret.done")}
            </Button>
          </div>
        </Banner>
      )}
      {q.isPending ? (
        <SectionLoading>
          <Skeleton lines={4} />
        </SectionLoading>
      ) : q.isError && !q.data ? (
        <Banner
          tone="danger"
          title={t("settings.notif.loadFailed")}
          action={
            <Button size="sm" onClick={() => void q.refetch()}>
              {t("common.retry")}
            </Button>
          }
        >
          {describeError(q.error)}
        </Banner>
      ) : (
        <WebhookForm connection={q.data.connection} onSecret={setSecretOnce} />
      )}
    </Group>
  );
}

function WebhookForm({
  connection,
  onSecret,
}: {
  connection: WebhookConnection | null;
  onSecret: (secret: string | null) => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const { run, pending } = useAction();
  const { run: runTest, pending: testing } = useAction();
  const { run: runRotate } = useAction();
  const { run: runRemove } = useAction();
  const stored = {
    url: connection?.url ?? "",
    events: (connection?.events ?? []).filter((e): e is NotificationKind =>
      (NOTIFICATION_KINDS as readonly string[]).includes(e),
    ),
    allowPrivate: connection?.allow_private ?? false,
  };
  // Only what was changed here is held, so the rest follows what is stored.
  const [edits, setEdits] = useState<Partial<typeof stored>>({});
  const { url, events, allowPrivate } = { ...stored, ...edits };
  const [error, setError] = useState<string | null>(null);
  const [urlError, setUrlError] = useState<string | undefined>();
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [confirmRotate, setConfirmRotate] = useState(false);
  const refresh = () =>
    void qc.invalidateQueries({ queryKey: qk.settings.item("notification-webhook") });
  const savedEvents = NOTIFICATION_KINDS.filter((k) => connection?.events.includes(k));
  useUnsaved(
    url.trim() !== (connection?.url ?? "") ||
      NOTIFICATION_KINDS.filter((k) => events.includes(k)).join() !== savedEvents.join() ||
      allowPrivate !== (connection?.allow_private ?? false),
  );

  async function save() {
    setError(null);
    setUrlError(undefined);
    if (!/^https?:\/\/.+/i.test(url.trim())) {
      setUrlError(t("settings.notif.webhook.error.url"));
      return;
    }
    const res = await run(
      () =>
        api.put(
          "/api/notifications/webhook",
          { url: url.trim(), events, allow_private: allowPrivate },
          webhookViewSchema,
        ),
      { toast: false },
    );
    if (res.ok) {
      if (res.value.signing_secret) onSecret(res.value.signing_secret);
      // The secret stays out of the cache.
      qc.setQueryData(qk.settings.item("notification-webhook"), {
        connection: res.value.connection,
      });
      setEdits({});
      toast.show({ tone: "success", title: t("settings.notif.webhook.saved") });
      refresh();
    } else {
      setError(describeError(res.error));
    }
  }

  async function test() {
    setTestResult(null);
    const res = await runTest(() => api.post("/api/notifications/webhook/test", {}, okSchema), {
      toast: false,
    });
    setTestResult(
      res.ok
        ? { ok: true, text: t("settings.notif.test.sent") }
        : { ok: false, text: describeError(res.error) },
    );
    refresh();
  }

  async function rotate() {
    const res = await runRotate(
      () => api.post("/api/notifications/webhook/rotate-secret", {}, webhookViewSchema),
      { title: t("settings.notif.webhook.rotateFailed") },
    );
    if (!res.ok) throw res.error;
    if (res.value.signing_secret) onSecret(res.value.signing_secret);
    refresh();
  }

  async function remove() {
    const res = await runRemove(() => api.send("DELETE", "/api/notifications/webhook"), {
      title: t("settings.notif.removeFailed"),
    });
    if (!res.ok) throw res.error;
    onSecret(null);
    setEdits({});
    setTestResult(null);
    setError(null);
    refresh();
  }

  return (
    <form
      className={s.form}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      {connection && (
        <div className={s.stack}>
          <ConnectionStatusLine
            status={connection.status}
            lastCheckedAt={connection.last_checked_at}
            lastError={connection.last_error}
          />
          <p className={s.statusLine}>
            <StatusDot tone={connection.has_secret ? "success" : "warning"}>
              {connection.has_secret
                ? t("settings.notif.webhook.secretSet")
                : t("settings.notif.webhook.secretMissing")}
            </StatusDot>
            <Button size="sm" onClick={() => setConfirmRotate(true)}>
              {t("settings.notif.webhook.rotate")}
            </Button>
          </p>
        </div>
      )}
      <Field
        label={t("settings.notif.webhook.url")}
        help={t("settings.notif.webhook.url.help")}
        error={urlError}
      >
        <TextInput
          type="url"
          inputMode="url"
          value={url}
          placeholder="https://hooks.example.com/scp"
          autoComplete="off"
          onChange={(e) => setEdits((cur) => ({ ...cur, url: e.target.value }))}
        />
      </Field>
      <Fieldset
        legend={t("settings.notif.webhook.events")}
        help={t("settings.notif.webhook.events.help")}
      >
        <div className={s.checkList}>
          {NOTIFICATION_KINDS.map((k) => (
            <Checkbox
              key={k}
              checked={events.includes(k)}
              onChange={(e) =>
                setEdits((cur) => {
                  const list = cur.events ?? stored.events;
                  return {
                    ...cur,
                    events: e.target.checked ? [...list, k] : list.filter((x) => x !== k),
                  };
                })
              }
            >
              {t(KIND_NAME[k])}
            </Checkbox>
          ))}
        </div>
      </Fieldset>
      <Checkbox
        checked={allowPrivate}
        onChange={(e) => setEdits((cur) => ({ ...cur, allowPrivate: e.target.checked }))}
        description={t("settings.notif.webhook.allowPrivate.help")}
      >
        {t("settings.notif.webhook.allowPrivate")}
      </Checkbox>
      {error && (
        <Banner tone="danger" title={t("settings.notif.saveFailed")} urgent>
          {error}
        </Banner>
      )}
      <div className={s.actions}>
        <Button type="submit" variant="primary" loading={pending}>
          {t("settings.notif.webhook.save")}
        </Button>
        {connection && (
          <>
            <Button loading={testing} onClick={() => void test()}>
              {t("settings.notif.webhook.test")}
            </Button>
            <Button variant="quiet" onClick={() => setConfirmRemove(true)}>
              {t("settings.notif.remove")}
            </Button>
          </>
        )}
      </div>
      <div role="status" aria-live="polite">
        {testResult && (
          <StatusDot tone={testResult.ok ? "success" : "danger"}>{testResult.text}</StatusDot>
        )}
      </div>
      <ConfirmDialog
        open={confirmRotate}
        onOpenChange={setConfirmRotate}
        title={t("settings.notif.webhook.rotate.title")}
        description={t("settings.notif.webhook.rotate.body")}
        confirmLabel={t("settings.notif.webhook.rotate")}
        onConfirm={rotate}
      />
      <ConfirmDialog
        open={confirmRemove}
        onOpenChange={setConfirmRemove}
        title={t("settings.notif.webhook.remove.title")}
        description={t("settings.notif.webhook.remove.body")}
        confirmLabel={t("settings.notif.remove")}
        danger
        onConfirm={remove}
      />
    </form>
  );
}
