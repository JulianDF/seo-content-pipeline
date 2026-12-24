import {
  NOTIFICATION_KINDS,
  type NotificationKind,
  type NotificationSettings,
  notificationSettingsSchema,
} from "@scp/shared/notifications";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { z } from "zod";
import { api } from "../../../../api/client.js";
import { qk } from "../../../../api/keys.js";
import { useUnsaved } from "../../../../hooks/useUnsaved.js";
import { type MessageKey, t } from "../../../../i18n/t.js";
import { Banner } from "../../../../ui/Banner.js";
import { Button } from "../../../../ui/Button.js";
import { Checkbox } from "../../../../ui/Checkbox.js";
import { RadioGroup } from "../../../../ui/RadioGroup.js";
import { Skeleton } from "../../../../ui/Skeleton.js";
import { Table } from "../../../../ui/Table.js";
import { useToast } from "../../../../ui/Toast.js";
import { describeError, Group, SectionLoading, useAction } from "../../common.js";
import s from "../../common.module.css";

const responseSchema = z.object({ settings: notificationSettingsSchema });

const KIND_TEXT: Record<NotificationKind, { name: MessageKey; what: MessageKey }> = {
  draft_ready: {
    name: "settings.notif.kind.draft_ready",
    what: "settings.notif.kind.draft_ready.what",
  },
  outline_ready: {
    name: "settings.notif.kind.outline_ready",
    what: "settings.notif.kind.outline_ready.what",
  },
  job_failed: {
    name: "settings.notif.kind.job_failed",
    what: "settings.notif.kind.job_failed.what",
  },
  playbook_proposal_pending: {
    name: "settings.notif.kind.playbook_proposal_pending",
    what: "settings.notif.kind.playbook_proposal_pending.what",
  },
  source_suggestions_pending: {
    name: "settings.notif.kind.source_suggestions_pending",
    what: "settings.notif.kind.source_suggestions_pending.what",
  },
  style_proposal_pending: {
    name: "settings.notif.kind.style_proposal_pending",
    what: "settings.notif.kind.style_proposal_pending.what",
  },
  refresh_proposed: {
    name: "settings.notif.kind.refresh_proposed",
    what: "settings.notif.kind.refresh_proposed.what",
  },
  usage_limit_reached: {
    name: "settings.notif.kind.usage_limit_reached",
    what: "settings.notif.kind.usage_limit_reached.what",
  },
  connection_error: {
    name: "settings.notif.kind.connection_error",
    what: "settings.notif.kind.connection_error.what",
  },
};

export function Events() {
  const q = useQuery({
    queryKey: qk.settings.item("notification-settings"),
    queryFn: ({ signal }) => api.get("/api/notifications/settings", responseSchema, { signal }),
  });
  return (
    <Group
      id="events"
      title={t("settings.notif.events")}
      description={t("settings.notif.events.description")}
    >
      {q.isPending ? (
        <SectionLoading>
          <Skeleton lines={5} />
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
        <EventsForm initial={q.data.settings} />
      )}
    </Group>
  );
}

function EventsForm({ initial }: { initial: NotificationSettings }) {
  const qc = useQueryClient();
  const toast = useToast();
  const { run, pending } = useAction();
  // Only what was changed here is held, so the rest follows what is stored.
  const [edits, setEdits] = useState<Partial<NotificationSettings>>({});
  const draft: NotificationSettings = { ...initial, ...edits };
  // Ticking a box off and on again reorders a list; the order means nothing.
  const comparable = (v: NotificationSettings) =>
    JSON.stringify({
      ...v,
      email_kinds: [...v.email_kinds].sort(),
      webhook_kinds: [...v.webhook_kinds].sort(),
    });
  const dirty = comparable(draft) !== comparable(initial);
  useUnsaved(dirty);

  function toggle(channel: "email_kinds" | "webhook_kinds", kind: NotificationKind, on: boolean) {
    setEdits((e) => {
      const list = e[channel] ?? initial[channel];
      return {
        ...e,
        [channel]: on ? [...new Set([...list, kind])] : list.filter((k) => k !== kind),
      };
    });
  }

  async function save() {
    const res = await run(() => api.put("/api/notifications/settings", draft, responseSchema), {
      title: t("settings.notif.saveFailed"),
    });
    if (res.ok) {
      qc.setQueryData(qk.settings.item("notification-settings"), res.value);
      setEdits({});
      toast.show({ tone: "success", title: t("settings.notif.saved") });
      void qc.invalidateQueries({ queryKey: qk.settings.item("notification-settings") });
    }
  }

  return (
    <form
      className={s.stack}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <Table
        caption={t("settings.notif.events")}
        hideCaption
        density="compact"
        rows={[...NOTIFICATION_KINDS]}
        getRowId={(k) => k}
        columns={[
          {
            key: "event",
            header: t("settings.notif.col.event"),
            width: "wide",
            cell: (k) => (
              <>
                <strong>{t(KIND_TEXT[k].name)}</strong>
                <br />
                <span className={s.muted}>{t(KIND_TEXT[k].what)}</span>
              </>
            ),
          },
          {
            key: "app",
            header: t("settings.notif.col.app"),
            cell: () => t("settings.notif.always"),
          },
          {
            key: "email",
            header: t("settings.notif.col.email"),
            cell: (k) => (
              <Checkbox
                checked={draft.email_kinds.includes(k)}
                onChange={(e) => toggle("email_kinds", k, e.target.checked)}
              >
                <span className="visually-hidden">
                  {t("settings.notif.col.email")}: {t(KIND_TEXT[k].name)}
                </span>
              </Checkbox>
            ),
          },
          {
            key: "webhook",
            header: t("settings.notif.col.webhook"),
            cell: (k) => (
              <Checkbox
                checked={draft.webhook_kinds.includes(k)}
                onChange={(e) => toggle("webhook_kinds", k, e.target.checked)}
              >
                <span className="visually-hidden">
                  {t("settings.notif.col.webhook")}: {t(KIND_TEXT[k].name)}
                </span>
              </Checkbox>
            ),
          },
        ]}
      />
      <RadioGroup
        name="digest"
        legend={t("settings.notif.digest")}
        help={t("settings.notif.digest.help")}
        value={draft.digest}
        onChange={(v) =>
          setEdits((e) => ({ ...e, digest: v === "hourly" ? "hourly" : "immediate" }))
        }
        options={[
          { value: "immediate", label: t("settings.notif.digest.immediate") },
          { value: "hourly", label: t("settings.notif.digest.hourly") },
        ]}
      />
      <p className={s.muted}>{t("settings.notif.channelNote")}</p>
      <div className={s.actions}>
        <Button type="submit" variant="primary" loading={pending} disabled={!dirty}>
          {t("settings.notif.save")}
        </Button>
      </div>
    </form>
  );
}
