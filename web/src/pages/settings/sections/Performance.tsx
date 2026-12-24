import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { z } from "zod";
import { api } from "../../../api/client.js";
import { errorField } from "../../../api/errors.js";
import { qk } from "../../../api/keys.js";
import { useUnsaved } from "../../../hooks/useUnsaved.js";
import { formatDate, formatRelative, t } from "../../../i18n/t.js";
import { Banner } from "../../../ui/Banner.js";
import { Button } from "../../../ui/Button.js";
import { ConfirmDialog } from "../../../ui/ConfirmDialog.js";
import { CopyField } from "../../../ui/CopyField.js";
import { Field, Fieldset } from "../../../ui/Field.js";
import { FileDrop } from "../../../ui/FileDrop.js";
import { Skeleton } from "../../../ui/Skeleton.js";
import { StatusDot } from "../../../ui/StatusDot.js";
import { Textarea } from "../../../ui/Textarea.js";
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
import {
  jobStartedSchema,
  type PerformanceConnection,
  performanceConnectionSchema,
  performanceSummarySchema,
  performanceTestSchema,
} from "../schemas.js";

function emailOf(json: string): string | null {
  try {
    const v: unknown = JSON.parse(json);
    if (v && typeof v === "object" && "client_email" in v && typeof v.client_email === "string") {
      return v.client_email;
    }
  } catch {
    // Not JSON yet: no email to show.
  }
  return null;
}

export default function Performance() {
  const admin = useIsAdmin();
  const conn = useQuery({
    queryKey: qk.settings.item("performance-connection"),
    queryFn: ({ signal }) =>
      api.get("/api/performance/connection", performanceConnectionSchema, { signal }),
  });
  return (
    <SectionPage title={t("settings.nav.performance")} lede={t("settings.perf.lede")}>
      <Banner tone="info" title={t("settings.perf.scope.title")}>
        {t("settings.perf.scope.body")}
      </Banner>
      {conn.isPending ? (
        <SectionLoading>
          <Skeleton lines={5} />
        </SectionLoading>
      ) : conn.isError && !conn.data ? (
        <Banner
          tone="danger"
          title={t("settings.perf.loadFailed")}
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
          <ConnectionGroup
            connection={conn.data.connection}
            dataProperty={conn.data.data_property}
            admin={admin}
          />
          {conn.data.connection && <SyncGroup admin={admin} />}
        </>
      )}
    </SectionPage>
  );
}

function ConnectionGroup({
  connection,
  dataProperty,
  admin,
}: {
  connection: PerformanceConnection | null;
  dataProperty: string | null;
  admin: boolean;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const { run, pending } = useAction();
  const { run: runTest, pending: testing } = useAction();
  const { run: runRemove } = useAction();
  const [property, setProperty] = useState(connection?.property ?? "");
  const [json, setJson] = useState("");
  const [replacing, setReplacing] = useState(false);
  const [fileNote, setFileNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [errorProperties, setErrorProperties] = useState<string[]>([]);
  const [propertyError, setPropertyError] = useState<string | undefined>();
  const [test, setTest] = useState<z.infer<typeof performanceTestSchema> | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);

  // Two properties report different numbers, so saving another one replaces the stored data.
  const replacesData =
    dataProperty !== null && property.trim() !== "" && property.trim() !== dataProperty;
  const needsKey = !connection?.has_key || replacing;
  const email = connection?.client_email || emailOf(json);
  useUnsaved(admin && (property.trim() !== (connection?.property ?? "") || json.trim() !== ""));
  const refresh = () => void qc.invalidateQueries({ queryKey: qk.settings.all() });

  async function save(skipTest: boolean) {
    setError(null);
    setErrorProperties([]);
    setPropertyError(undefined);
    if (property.trim() === "") {
      setPropertyError(t("settings.perf.error.property"));
      return;
    }
    if (needsKey && json.trim() === "") {
      setError(t("settings.perf.error.key"));
      return;
    }
    const res = await run(
      () =>
        api.put(
          "/api/performance/connection",
          {
            property: property.trim(),
            ...(json.trim() !== "" ? { service_account_json: json } : {}),
          },
          performanceConnectionSchema,
          { query: { skip_test: skipTest ? "true" : undefined } },
        ),
      { toast: false },
    );
    if (res.ok) {
      setProperty(res.value.connection?.property ?? "");
      setJson("");
      setFileNote(null);
      setReplacing(false);
      setTest(null);
      toast.show({
        tone: "success",
        title: skipTest ? t("settings.perf.savedUntested") : t("settings.perf.connected"),
      });
      refresh();
    } else {
      setError(describeError(res.error));
      // A failed test (422 connection_failed) lists the properties this account can open.
      setErrorProperties(errorField(res.error, "available_properties", z.array(z.string())) ?? []);
    }
  }

  async function runTestNow() {
    setTest(null);
    const res = await runTest(
      () => api.post("/api/performance/connection/test", {}, performanceTestSchema),
      { title: t("settings.perf.test.failed") },
    );
    if (res.ok) setTest(res.value);
    refresh();
  }

  async function readFile(file: File) {
    const text = await file.text();
    setJson(text);
    setFileNote(t("settings.perf.file.read", { name: file.name }));
  }

  async function remove() {
    const res = await runRemove(() => api.send("DELETE", "/api/performance/connection"), {
      title: t("settings.perf.removeFailed"),
    });
    if (!res.ok) throw res.error;
    setProperty("");
    refresh();
  }

  return (
    <Group
      id="connection"
      title={t("settings.perf.connection")}
      description={admin ? t("settings.perf.connection.description") : undefined}
    >
      {connection && (
        <div className={s.stack}>
          <ConnectionStatusLine
            status={connection.status}
            lastCheckedAt={connection.last_checked_at}
            lastError={connection.last_error}
          />
        </div>
      )}
      {!connection && !admin && <p className={s.muted}>{t("settings.perf.notConnected")}</p>}
      {email && (
        <div className={s.form}>
          <CopyField
            label={t("settings.perf.email")}
            help={t("settings.perf.email.help")}
            value={email}
          />
        </div>
      )}
      {admin && (
        <form
          className={s.form}
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            void save(false);
          }}
        >
          <Field
            label={t("settings.perf.property")}
            help={t("settings.perf.property.help")}
            error={propertyError}
          >
            <TextInput
              value={property}
              placeholder="sc-domain:example.com"
              autoComplete="off"
              spellCheck={false}
              mono
              onChange={(e) => setProperty(e.target.value)}
            />
          </Field>
          {replacesData && (
            <Banner tone="warning" title={t("settings.perf.replacesData.title")}>
              {t("settings.perf.replacesData.body")}
            </Banner>
          )}
          {needsKey ? (
            <>
              <Fieldset legend={t("settings.perf.key")} help={t("settings.perf.key.help")}>
                <div className={s.stack}>
                  <FileDrop
                    accept={{ mime: ["application/json", ".json", ""], label: ".json" }}
                    maxBytes={64 * 1024}
                    onFiles={(f) => f[0] && void readFile(f[0])}
                  />
                  {fileNote && <p className={s.muted}>{fileNote}</p>}
                </div>
              </Fieldset>
              <Field label={t("settings.perf.key.paste")}>
                <div className={s.masked}>
                  <Textarea
                    mono
                    minRows={3}
                    maxRows={6}
                    value={json}
                    autoComplete="off"
                    spellCheck={false}
                    data-1p-ignore
                    onChange={(e) => {
                      setJson(e.target.value);
                      setFileNote(null);
                    }}
                  />
                </div>
              </Field>
            </>
          ) : (
            <div className={s.secretRow}>
              <StatusDot tone="success">{t("settings.secret.saved")}</StatusDot>
              <span className={s.muted}>{t("settings.perf.key")}</span>
              <Button size="sm" onClick={() => setReplacing(true)}>
                {t("settings.secret.replace")}
              </Button>
            </div>
          )}
          <details className={s.disclosure}>
            <summary>{t("settings.perf.howto.title")}</summary>
            <div className={s.disclosureBody}>
              <ol className={s.steps}>
                <li>{t("settings.perf.howto.1")}</li>
                <li>{t("settings.perf.howto.2")}</li>
                <li>{t("settings.perf.howto.3")}</li>
                <li>{t("settings.perf.howto.4")}</li>
              </ol>
            </div>
          </details>
          {error && (
            <Banner tone="danger" title={t("settings.perf.failed")} urgent>
              {error}
              {errorProperties.length > 0 && (
                <div className={s.stack}>
                  <p>{t("settings.perf.test.useOne")}</p>
                  <PropertyChoices
                    properties={errorProperties}
                    current={property}
                    onUse={setProperty}
                  />
                </div>
              )}
              {json.trim() !== "" || !needsKey ? (
                <div className={s.actions}>
                  <Button size="sm" onClick={() => void save(true)} disabled={pending}>
                    {t("settings.perf.saveAnyway")}
                  </Button>
                </div>
              ) : null}
            </Banner>
          )}
          <div className={s.actions}>
            <Button type="submit" variant="primary" loading={pending}>
              {connection ? t("settings.perf.save") : t("settings.perf.connect")}
            </Button>
            {connection && (
              <>
                <Button loading={testing} onClick={() => void runTestNow()}>
                  {t("settings.perf.test")}
                </Button>
                <Button variant="quiet" onClick={() => setConfirmRemove(true)}>
                  {t("settings.perf.remove")}
                </Button>
              </>
            )}
          </div>
        </form>
      )}
      <div role="status" aria-live="polite" className={s.inlineResult}>
        {test && (
          <>
            <StatusDot tone={test.ok ? "success" : "danger"}>
              {test.ok
                ? t("settings.perf.test.ok", { level: test.permission_level ?? "" })
                : (test.error ?? t("settings.perf.test.failed"))}
            </StatusDot>
            {(test.available_properties?.length ?? 0) > 0 && (
              <div className={s.stack}>
                <p className={s.muted}>
                  {test.ok ? t("settings.perf.test.properties") : t("settings.perf.test.useOne")}
                </p>
                {admin ? (
                  <PropertyChoices
                    properties={test.available_properties ?? []}
                    current={property}
                    onUse={setProperty}
                  />
                ) : (
                  <PropertyChoices properties={test.available_properties ?? []} current={null} />
                )}
              </div>
            )}
          </>
        )}
      </div>
      <ConfirmDialog
        open={confirmRemove}
        onOpenChange={setConfirmRemove}
        title={t("settings.perf.remove.title")}
        description={t("settings.perf.remove.body")}
        confirmLabel={t("settings.perf.remove")}
        danger
        onConfirm={remove}
      />
    </Group>
  );
}

function SyncGroup({ admin }: { admin: boolean }) {
  const summary = useQuery({
    queryKey: qk.settings.item("performance-summary"),
    queryFn: ({ signal }) =>
      api.get("/api/performance/summary", performanceSummarySchema, { signal }),
  });
  const d = summary.data;
  return (
    <Group
      id="sync"
      title={t("settings.perf.sync")}
      description={t("settings.perf.sync.description")}
    >
      <p>
        {d
          ? d.last_synced_at
            ? t("settings.perf.sync.last", {
                time: formatRelative(d.last_synced_at),
                count: d.posts,
                end: d.data_end ? formatDate(d.data_end) : "",
              })
            : t("settings.perf.sync.never")
          : summary.isError
            ? describeError(summary.error)
            : t("common.loading")}
      </p>
      {admin && (
        <JobRunner
          trackKey="settings:performance:sync"
          title={t("settings.perf.sync.job")}
          actions={[
            {
              id: "sync",
              label: t("settings.perf.sync.now"),
              variant: "primary",
              start: async () =>
                (await api.post("/api/performance/sync", {}, jobStartedSchema)).job_id,
            },
          ]}
        />
      )}
    </Group>
  );
}

function PropertyChoices({
  properties,
  current,
  onUse,
}: {
  properties: string[];
  current: string | null;
  onUse?: (property: string) => void;
}) {
  return (
    <ul className={s.checkList}>
      {properties.map((p) => (
        <li key={p} className={s.statusLine}>
          <span className={s.mono}>{p}</span>
          {onUse && p !== current && (
            <Button size="sm" variant="quiet" onClick={() => onUse(p)}>
              {t("settings.perf.test.use")}
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}
