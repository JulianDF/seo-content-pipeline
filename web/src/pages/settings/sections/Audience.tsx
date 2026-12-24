import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../../../api/client.js";
import { qk } from "../../../api/keys.js";
import { useUnsaved } from "../../../hooks/useUnsaved.js";
import { formatNumber, formatRelative, t } from "../../../i18n/t.js";
import { Banner } from "../../../ui/Banner.js";
import { Button } from "../../../ui/Button.js";
import { ConfirmDialog } from "../../../ui/ConfirmDialog.js";
import { ContentScope } from "../../../ui/ContentScope.js";
import { EmptyState } from "../../../ui/EmptyState.js";
import { Link } from "../../../ui/Link.js";
import { List, ListItem } from "../../../ui/List.js";
import { Skeleton } from "../../../ui/Skeleton.js";
import { StatusDot } from "../../../ui/StatusDot.js";
import { Table } from "../../../ui/Table.js";
import { Tag } from "../../../ui/Tag.js";
import { useToast } from "../../../ui/Toast.js";
import {
  describeError,
  Group,
  SectionLoading,
  SectionPage,
  useAction,
  useIsAdmin,
} from "../common.js";
import s from "../common.module.css";
import { JobRunner } from "../JobRunner.js";
import { useSaveProfile, useSiteProfile } from "../profile.js";
import {
  clustersSchema,
  jobStartedSchema,
  signalSourcesSchema,
  signalStatusSchema,
} from "../schemas.js";
import { TagListField } from "../TagListField.js";
import a from "./audience/audience.module.css";
import { ImportFlow } from "./audience/ImportFlow.js";

export default function Audience() {
  const admin = useIsAdmin();
  return (
    <SectionPage title={t("settings.nav.audience")} lede={t("settings.audience.lede")}>
      <Sources admin={admin} />
      {admin && (
        <Group
          id="add"
          title={t("settings.audience.add")}
          description={t("settings.audience.add.description")}
        >
          <ImportFlow />
        </Group>
      )}
      <SeedTopics admin={admin} />
      <TopicGroups admin={admin} />
    </SectionPage>
  );
}

function statusTone(status: string): {
  tone: "success" | "accent" | "danger" | "neutral";
  pulse: boolean;
} {
  if (status === "ready") return { tone: "success", pulse: false };
  if (status === "error" || status === "failed") return { tone: "danger", pulse: false };
  if (status === "processing" || status === "pending") return { tone: "accent", pulse: true };
  return { tone: "neutral", pulse: false };
}

function Sources({ admin }: { admin: boolean }) {
  const qc = useQueryClient();
  const sources = useQuery({
    queryKey: qk.settings.item("signal-sources"),
    queryFn: ({ signal }) => api.get("/api/signals/sources", signalSourcesSchema, { signal }),
  });
  const { run } = useAction();
  const [toDelete, setToDelete] = useState<{ id: string; name: string } | null>(null);
  const list = sources.data?.sources ?? [];
  return (
    <Group
      id="sources"
      title={t("settings.audience.sources")}
      description={t("settings.audience.sources.description")}
    >
      {sources.isError ? (
        <Banner
          tone="danger"
          title={t("settings.audience.loadFailed")}
          action={
            <Button size="sm" onClick={() => void sources.refetch()}>
              {t("common.retry")}
            </Button>
          }
        >
          {describeError(sources.error)}
        </Banner>
      ) : (
        <Table
          caption={t("settings.audience.sources")}
          hideCaption
          density="compact"
          loading={sources.isPending}
          rows={list}
          getRowId={(r) => r.id}
          getRowLabel={(r) => r.name}
          empty={
            <EmptyState title={t("settings.audience.empty.title")} as="h4">
              {t("settings.audience.empty.body")}
            </EmptyState>
          }
          columns={[
            {
              key: "name",
              header: t("settings.audience.col.name"),
              width: "wide",
              cell: (r) => r.name,
            },
            {
              key: "kind",
              priority: "low",
              header: t("settings.audience.col.kind"),
              cell: (r) => r.format.toUpperCase(),
            },
            {
              key: "rows",
              header: t("settings.audience.col.rows"),
              numeric: true,
              align: "end",
              cell: (r) => formatNumber(r.row_count),
            },
            {
              key: "last",
              priority: "low",
              header: t("settings.audience.col.last"),
              cell: (r) => formatRelative(r.updated_at),
            },
            {
              key: "status",
              header: t("settings.audience.col.status"),
              cell: (r) => {
                const st = statusTone(r.status);
                return (
                  <StatusDot tone={st.tone} pulse={st.pulse}>
                    {r.status === "ready" ? t("settings.audience.status.ready") : r.status}
                  </StatusDot>
                );
              },
            },
          ]}
          {...(admin
            ? {
                rowActions: (r: { id: string; name: string }, label: string) => (
                  <Button
                    size="sm"
                    variant="quiet"
                    aria-label={label}
                    onClick={() => setToDelete(r)}
                  >
                    {t("settings.audience.delete")}
                  </Button>
                ),
              }
            : {})}
        />
      )}
      <ConfirmDialog
        open={toDelete !== null}
        onOpenChange={(o) => {
          if (!o) setToDelete(null);
        }}
        title={t("settings.audience.delete.title", { name: toDelete?.name ?? "" })}
        description={t("settings.audience.delete.body")}
        confirmLabel={t("settings.audience.delete")}
        danger
        onConfirm={async () => {
          if (!toDelete) return;
          const res = await run(() => api.send("DELETE", `/api/signals/sources/${toDelete.id}`), {
            title: t("settings.audience.delete.failed"),
          });
          if (!res.ok) throw res.error;
          void qc.invalidateQueries({ queryKey: qk.settings.all() });
        }}
      />
    </Group>
  );
}

function SeedTopics({ admin }: { admin: boolean }) {
  const profile = useSiteProfile();
  const { save, pending } = useSaveProfile();
  const toast = useToast();
  const [draft, setDraft] = useState<string[] | null>(null);
  const saved = profile.data?.profile.seed_topics ?? [];
  const values = draft ?? saved;
  const dirty = draft !== null && JSON.stringify(draft) !== JSON.stringify(saved);
  useUnsaved(admin && dirty);

  return (
    <Group
      id="seed"
      title={t("settings.audience.seed")}
      description={t("settings.audience.seed.description")}
    >
      {profile.isPending ? (
        <SectionLoading>
          <Skeleton lines={2} />
        </SectionLoading>
      ) : profile.isError && !profile.data ? (
        <Banner tone="danger" title={t("settings.site.loadFailed")}>
          {describeError(profile.error)}
        </Banner>
      ) : (
        <div className={s.form}>
          <TagListField
            label={t("settings.site.seed")}
            values={values}
            onChange={setDraft}
            readOnly={!admin}
            emptyText={t("settings.site.none")}
          />
          {admin && (
            <div className={s.actions}>
              <Button
                variant="primary"
                loading={pending}
                disabled={!dirty}
                onClick={async () => {
                  if (!profile.data || !draft) return;
                  const ok = await save({ seed_topics: draft }, t("settings.site.saveFailed"));
                  if (ok) {
                    setDraft(null);
                    toast.show({ tone: "success", title: t("settings.site.saved") });
                  }
                }}
              >
                {t("settings.audience.seed.save")}
              </Button>
            </div>
          )}
        </div>
      )}
    </Group>
  );
}

function TopicGroups({ admin }: { admin: boolean }) {
  const status = useQuery({
    queryKey: qk.settings.item("signal-status"),
    queryFn: ({ signal }) => api.get("/api/signals/status", signalStatusSchema, { signal }),
  });
  const clusters = useQuery({
    queryKey: qk.settings.item("clusters"),
    queryFn: ({ signal }) => api.get("/api/signals/clusters", clustersSchema, { signal }),
  });
  const profile = useSiteProfile();
  const language = profile.data?.profile.language ?? "en";
  const canRebuild = status.data?.can_rebuild ?? false;

  return (
    <Group
      id="clusters"
      title={t("settings.audience.clusters")}
      description={t("settings.audience.clusters.description")}
    >
      {status.data && (
        <p className={s.muted}>
          {status.data.last_rebuild_at
            ? t("settings.audience.clusters.last", {
                time: formatRelative(status.data.last_rebuild_at),
                count: status.data.clusters,
                rows: formatNumber(status.data.rows),
              })
            : t("settings.audience.clusters.never")}
        </p>
      )}
      {admin && (
        <JobRunner
          trackKey="settings:signals:rebuild"
          title={t("settings.audience.rebuild.job")}
          disabled={status.isSuccess && !canRebuild}
          disabledReason={
            <>
              {t("settings.audience.rebuild.needsModel")}{" "}
              <Link to="/settings/models">{t("settings.goto.models")}</Link>
            </>
          }
          actions={[
            {
              id: "rebuild",
              label: t("settings.audience.rebuild"),
              start: async () =>
                (await api.post("/api/signals/rebuild", {}, jobStartedSchema)).job_id,
            },
          ]}
        />
      )}
      {clusters.data?.mode && clusters.data.clusters.length > 0 && (
        <p className={s.muted}>{t(`settings.audience.clusters.mode.${clusters.data.mode}`)}</p>
      )}
      {clusters.isPending ? (
        <SectionLoading>
          <Skeleton lines={4} />
        </SectionLoading>
      ) : clusters.isError ? (
        <Banner
          tone="danger"
          title={t("settings.audience.clusters.failed")}
          action={
            <Button size="sm" onClick={() => void clusters.refetch()}>
              {t("common.retry")}
            </Button>
          }
        >
          {describeError(clusters.error)}
        </Banner>
      ) : clusters.data.clusters.length === 0 ? (
        <EmptyState title={t("settings.audience.clusters.empty.title")} as="h4">
          {t("settings.audience.clusters.empty.body")}
        </EmptyState>
      ) : (
        <List aria-label={t("settings.audience.clusters")}>
          {clusters.data.clusters.map((c) => (
            <ListItem
              key={c.id}
              title={
                <ContentScope lang={language} as="span">
                  {c.name}
                </ContentScope>
              }
              meta={t("settings.audience.clusters.size", { count: c.terms.length })}
              description={
                <ContentScope lang={language}>
                  {c.summary && <span>{c.summary}</span>}
                  <ul
                    className={a.clusterTerms}
                    aria-label={t("settings.audience.clusters.terms", { name: c.name })}
                  >
                    {c.terms.slice(0, 6).map((term) => (
                      <li key={term.term}>
                        <Tag>{term.term}</Tag>
                      </li>
                    ))}
                    {c.evidence?.estimated && (
                      <li>
                        <Tag tone="warning">{t("settings.audience.clusters.estimated")}</Tag>
                      </li>
                    )}
                  </ul>
                </ContentScope>
              }
            />
          ))}
        </List>
      )}
    </Group>
  );
}
