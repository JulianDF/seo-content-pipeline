import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { z } from "zod";
import { api } from "../../../api/client.js";
import { qk } from "../../../api/keys.js";
import { useUnsaved } from "../../../hooks/useUnsaved.js";
import { formatDateTime, formatNumber, formatRelative, t } from "../../../i18n/t.js";
import { Banner } from "../../../ui/Banner.js";
import { Button } from "../../../ui/Button.js";
import { ConfirmDialog } from "../../../ui/ConfirmDialog.js";
import { Field } from "../../../ui/Field.js";
import { KeyValue } from "../../../ui/KeyValue.js";
import { Link } from "../../../ui/Link.js";
import { Select } from "../../../ui/Select.js";
import { Skeleton } from "../../../ui/Skeleton.js";
import { StatusDot } from "../../../ui/StatusDot.js";
import { TextInput } from "../../../ui/TextInput.js";
import { useToast } from "../../../ui/Toast.js";
import {
  ConnectionStatusLine,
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
  jobStartedSchema,
  type WordPressConnection,
  wordpressConnectionSchema,
  wordpressPostsSchema,
  wordpressTestSchema,
} from "../schemas.js";

function origin(url: string): string | null {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

export default function WordPress() {
  const admin = useIsAdmin();
  const conn = useQuery({
    queryKey: qk.settings.item("wordpress"),
    queryFn: ({ signal }) =>
      api.get("/api/wordpress/connection", wordpressConnectionSchema, { signal }),
  });
  const connection = conn.data?.connection ?? null;
  return (
    <SectionPage title={t("settings.nav.wordpress")} lede={t("settings.wp.lede")}>
      {conn.isPending ? (
        <SectionLoading>
          <Skeleton lines={5} />
        </SectionLoading>
      ) : conn.isError && !conn.data ? (
        <Banner
          tone="danger"
          title={t("settings.wp.loadFailed")}
          action={
            <Button size="sm" onClick={() => void conn.refetch()}>
              {t("common.retry")}
            </Button>
          }
        >
          {describeError(conn.error)}
        </Banner>
      ) : (
        <>
          <ConnectionGroup connection={connection} admin={admin} />
          {connection && <SyncGroup connection={connection} admin={admin} />}
          {connection && admin && <SeoPluginGroup connection={connection} />}
        </>
      )}
    </SectionPage>
  );
}

function ConnectionGroup({
  connection,
  admin,
}: {
  connection: WordPressConnection | null;
  admin: boolean;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const { run, pending } = useAction();
  const { run: runTest, pending: testing } = useAction();
  const { run: runRemove } = useAction();
  const [baseUrl, setBaseUrl] = useState(connection?.base_url ?? "");
  const [username, setUsername] = useState(connection?.username ?? "");
  const [password, setPassword] = useState("");
  const [replacing, setReplacing] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<{ url?: string; password?: string }>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [testResult, setTestResult] = useState<z.infer<typeof wordpressTestSchema> | null>(null);

  const sameTarget =
    connection !== null &&
    origin(baseUrl.trim()) !== null &&
    origin(baseUrl.trim()) === origin(connection.base_url) &&
    username.trim() === connection.username;
  const needsPassword = !connection?.has_password || !sameTarget || replacing;
  const trimmedUrl = (v: string) => v.trim().replace(/\/+$/, "");
  useUnsaved(
    admin &&
      (trimmedUrl(baseUrl) !== trimmedUrl(connection?.base_url ?? "") ||
        username.trim() !== (connection?.username ?? "") ||
        password !== ""),
  );
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: qk.settings.all() });
    void qc.invalidateQueries({ queryKey: qk.images.all() });
  };

  async function connect(skipTest: boolean) {
    setFailure(null);
    setFieldErrors({});
    if (baseUrl.trim() === "" || username.trim() === "") {
      setFieldErrors({ url: baseUrl.trim() === "" ? t("settings.wp.error.address") : undefined });
      return;
    }
    if (needsPassword && password === "") {
      setFieldErrors({
        password:
          connection && !sameTarget
            ? t("settings.wp.error.passwordAgain")
            : t("settings.wp.error.password"),
      });
      return;
    }
    const res = await run(
      () =>
        api.put(
          "/api/wordpress/connection",
          {
            base_url: baseUrl.trim(),
            username: username.trim(),
            ...(password !== "" ? { application_password: password } : {}),
          },
          wordpressConnectionSchema,
          { query: { skip_test: skipTest ? "true" : undefined } },
        ),
      { toast: false },
    );
    if (res.ok) {
      // The server tidies the address: show what it stored.
      setBaseUrl(res.value.connection?.base_url ?? "");
      setUsername(res.value.connection?.username ?? "");
      setPassword("");
      setReplacing(false);
      setTestResult(null);
      toast.show({
        tone: "success",
        title: skipTest ? t("settings.wp.savedUntested") : t("settings.wp.connected"),
      });
      refresh();
      return;
    }
    const err = res.error as { code?: string; status?: number };
    if (err.code === "password_required") {
      setFieldErrors({ password: t("settings.wp.error.passwordAgain") });
    } else if (err.code === "invalid_base_url") {
      setFieldErrors({ url: describeError(res.error) });
    } else {
      setFailure(describeError(res.error));
    }
  }

  async function test() {
    setTestResult(null);
    const res = await runTest(
      () => api.post("/api/wordpress/connection/test", {}, wordpressTestSchema),
      {
        title: t("settings.wp.test.failed"),
      },
    );
    if (res.ok) setTestResult(res.value);
    refresh();
  }

  async function remove() {
    const res = await runRemove(() => api.send("DELETE", "/api/wordpress/connection"), {
      title: t("settings.wp.removeFailed"),
    });
    if (!res.ok) throw res.error;
    setBaseUrl("");
    setUsername("");
    setPassword("");
    refresh();
  }

  return (
    <Group
      id="connection"
      title={t("settings.wp.connection")}
      description={admin ? t("settings.wp.connection.description") : undefined}
    >
      {connection && (
        <div className={s.stack}>
          <ConnectionStatusLine
            status={connection.status}
            lastCheckedAt={connection.last_checked_at}
            lastError={connection.last_error}
          />
          <KeyValue
            items={[
              { label: t("settings.wp.address"), value: connection.base_url, mono: true },
              { label: t("settings.wp.user"), value: connection.username },
              ...(connection.site_name
                ? [{ label: t("settings.wp.siteName"), value: connection.site_name }]
                : []),
              ...(connection.wp_version
                ? [{ label: t("settings.wp.version"), value: connection.wp_version }]
                : []),
            ]}
          />
        </div>
      )}
      {!connection && !admin && <p className={s.muted}>{t("settings.wp.notConnected")}</p>}
      {admin && (
        <form
          className={s.form}
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void connect(false);
          }}
        >
          <Field
            label={t("settings.wp.address")}
            help={t("settings.wp.address.help")}
            error={fieldErrors.url}
          >
            <TextInput
              type="url"
              inputMode="url"
              value={baseUrl}
              placeholder="https://example.com"
              autoComplete="off"
              onChange={(e) => setBaseUrl(e.target.value)}
            />
          </Field>
          <Field label={t("settings.wp.user")} help={t("settings.wp.user.help")}>
            <TextInput
              value={username}
              autoComplete="off"
              onChange={(e) => setUsername(e.target.value)}
            />
          </Field>
          {needsPassword ? (
            <Field
              label={t("settings.wp.password")}
              help={t("settings.wp.password.help")}
              error={fieldErrors.password}
            >
              <TextInput
                type="password"
                value={password}
                autoComplete="off"
                spellCheck={false}
                data-1p-ignore
                data-lpignore="true"
                mono
                onChange={(e) => setPassword(e.target.value)}
              />
            </Field>
          ) : (
            <div className={s.secretRow}>
              <StatusDot tone="success">{t("settings.secret.saved")}</StatusDot>
              <span className={s.muted}>{t("settings.wp.password")}</span>
              <Button size="sm" onClick={() => setReplacing(true)}>
                {t("settings.secret.replace")}
              </Button>
            </div>
          )}
          <details className={s.disclosure}>
            <summary>{t("settings.wp.howto.title")}</summary>
            <div className={s.disclosureBody}>
              <ol className={s.steps}>
                <li>{t("settings.wp.howto.1")}</li>
                <li>{t("settings.wp.howto.2")}</li>
                <li>{t("settings.wp.howto.3")}</li>
                <li>{t("settings.wp.howto.4")}</li>
              </ol>
              <p>{t("settings.wp.howto.note")}</p>
            </div>
          </details>
          {failure && (
            <Banner tone="danger" title={t("settings.wp.failed")} urgent>
              {failure}
              <div className={s.actions}>
                <Button size="sm" onClick={() => void connect(true)} disabled={pending}>
                  {t("settings.wp.saveAnyway")}
                </Button>
              </div>
            </Banner>
          )}
          <div className={s.actions}>
            <Button type="submit" variant="primary" loading={pending}>
              {connection ? t("settings.wp.save") : t("settings.wp.connect")}
            </Button>
            {connection && (
              <>
                <Button loading={testing} onClick={() => void test()}>
                  {t("settings.wp.test")}
                </Button>
                <Button variant="quiet" onClick={() => setConfirmRemove(true)}>
                  {t("settings.wp.remove")}
                </Button>
              </>
            )}
          </div>
        </form>
      )}
      <div role="status" aria-live="polite">
        {testResult && <TestResult result={testResult} />}
      </div>
      <ConfirmDialog
        open={confirmRemove}
        onOpenChange={setConfirmRemove}
        title={t("settings.wp.remove.title")}
        description={t("settings.wp.remove.body")}
        confirmLabel={t("settings.wp.remove")}
        danger
        onConfirm={remove}
      />
    </Group>
  );
}

function TestResult({ result }: { result: z.infer<typeof wordpressTestSchema> }) {
  const caps = [
    ["settings.wp.cap.edit", result.capabilities.edit_posts],
    ["settings.wp.cap.upload", result.capabilities.upload_files],
    ["settings.wp.cap.editPublished", result.capabilities.edit_published_posts],
  ] as const;
  return (
    <div className={s.inlineResult}>
      <StatusDot tone={result.ok ? "success" : "danger"}>
        {result.ok ? t("settings.wp.test.ok") : (result.error ?? t("settings.wp.test.failed"))}
      </StatusDot>
      <ul className={s.checkList} aria-label={t("settings.wp.test.permissions")}>
        {caps.map(([key, ok]) => (
          <li key={key}>
            <StatusDot tone={ok ? "success" : "warning"} hollow={!ok}>
              {t(key)}: {ok ? t("settings.wp.yes") : t("settings.wp.no")}
            </StatusDot>
          </li>
        ))}
      </ul>
    </div>
  );
}

function SyncGroup({ connection, admin }: { connection: WordPressConnection; admin: boolean }) {
  const posts = useQuery({
    queryKey: qk.settings.item("wordpress-posts"),
    queryFn: ({ signal }) => api.get("/api/wordpress/posts", wordpressPostsSchema, { signal }),
  });
  const media = useQuery({
    queryKey: qk.settings.item("wordpress-media"),
    queryFn: ({ signal }) =>
      api.get("/api/images", z.object({ total: z.number() }), {
        query: { origin: "wordpress" },
        signal,
      }),
  });
  const connected = connection.status !== "error";
  return (
    <>
      <Group
        id="sync"
        title={t("settings.wp.sync")}
        description={t("settings.wp.sync.description")}
      >
        <p>
          {posts.data
            ? posts.data.last_synced_at
              ? t("settings.wp.sync.last", {
                  time: formatRelative(posts.data.last_synced_at),
                  count: posts.data.total,
                })
              : t("settings.wp.sync.never")
            : posts.isError
              ? describeError(posts.error)
              : t("common.loading")}
          {posts.data?.last_synced_at && (
            <span className={s.muted}> ({formatDateTime(posts.data.last_synced_at)})</span>
          )}
        </p>
        {admin && (
          <JobRunner
            trackKey="settings:wordpress:sync"
            title={t("settings.wp.sync.job")}
            disabled={!connected}
            disabledReason={t("settings.wp.sync.blocked")}
            actions={[
              {
                id: "sync",
                label: t("settings.wp.sync.now"),
                variant: "primary",
                start: async () =>
                  (await api.post("/api/wordpress/sync", {}, jobStartedSchema)).job_id,
              },
              {
                id: "full",
                label: t("settings.wp.sync.full"),
                variant: "quiet",
                start: async () =>
                  (await api.post("/api/wordpress/sync", { full: true }, jobStartedSchema)).job_id,
              },
            ]}
          />
        )}
      </Group>
      <Group
        id="media"
        title={t("settings.wp.media")}
        description={t("settings.wp.media.description")}
      >
        <p>
          {media.data
            ? t("settings.wp.media.count", { count: formatNumber(media.data.total) })
            : null}{" "}
          <Link to="/images">{t("settings.wp.media.open")}</Link>
        </p>
        {admin && (
          <JobRunner
            trackKey="settings:wordpress:media"
            title={t("settings.wp.media.job")}
            disabled={!connected}
            disabledReason={t("settings.wp.sync.blocked")}
            invalidate={[qk.settings.all(), qk.images.all()]}
            actions={[
              {
                id: "media",
                label: t("settings.wp.media.import"),
                start: async () =>
                  (await api.post("/api/wordpress/media/import", {}, jobStartedSchema)).job_id,
              },
            ]}
          />
        )}
      </Group>
    </>
  );
}

function SeoPluginGroup({ connection }: { connection: WordPressConnection }) {
  const profile = useSiteProfile();
  const { save, pending } = useSaveProfile();
  const toast = useToast();
  const plugins = connection.seo_plugins;
  const yoast = plugins?.yoast === true;
  const other = plugins
    ? plugins.rankMath === true || plugins.rank_math === true || plugins.aioseo === true
    : false;
  const current = profile.data?.profile.seo_plugin ?? "none";

  async function change(next: "none" | "yoast") {
    if (!profile.data) return;
    const ok = await save({ seo_plugin: next }, t("settings.wp.seo.saveFailed"));
    if (ok) toast.show({ tone: "success", title: t("settings.wp.seo.saved") });
  }

  return (
    <Group id="seo" title={t("settings.wp.seo")} description={t("settings.wp.seo.description")}>
      <p>
        {yoast
          ? t("settings.wp.seo.detected.yoast")
          : other
            ? t("settings.wp.seo.detected.other")
            : plugins
              ? t("settings.wp.seo.detected.none")
              : t("settings.wp.seo.detected.unknown")}
      </p>
      {profile.isSuccess && (
        <div className={s.form}>
          <Field label={t("settings.wp.seo.field")} help={t("settings.wp.seo.field.help")}>
            <Select
              value={current}
              disabled={pending}
              onChange={(e) => void change(e.target.value as "none" | "yoast")}
            >
              <option value="none">{t("settings.wp.seo.none")}</option>
              <option value="yoast">{t("settings.wp.seo.yoast")}</option>
            </Select>
          </Field>
          {yoast && current === "none" && (
            <Banner tone="info">{t("settings.wp.seo.suggest")}</Banner>
          )}
          {!yoast && current === "yoast" && plugins && (
            <Banner tone="warning">{t("settings.wp.seo.mismatch")}</Banner>
          )}
        </div>
      )}
    </Group>
  );
}
