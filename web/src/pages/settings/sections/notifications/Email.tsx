import type { SmtpInput } from "@scp/shared/notifications";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ApiError, api } from "../../../../api/client.js";
import { qk } from "../../../../api/keys.js";
import { useUnsaved } from "../../../../hooks/useUnsaved.js";
import { t } from "../../../../i18n/t.js";
import { Banner } from "../../../../ui/Banner.js";
import { Button } from "../../../../ui/Button.js";
import { Checkbox } from "../../../../ui/Checkbox.js";
import { ConfirmDialog } from "../../../../ui/ConfirmDialog.js";
import { Field } from "../../../../ui/Field.js";
import { Select } from "../../../../ui/Select.js";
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
import { okSchema, type SmtpConnection, smtpViewSchema } from "../../schemas.js";
import { TagListField } from "../../TagListField.js";

function isLocal(host: string): boolean {
  const h = host.trim().toLowerCase();
  return h === "localhost" || h.endsWith(".localhost") || h === "127.0.0.1" || h === "::1";
}

export function Email() {
  const q = useQuery({
    queryKey: qk.settings.item("notification-email"),
    queryFn: ({ signal }) => api.get("/api/notifications/email", smtpViewSchema, { signal }),
  });
  return (
    <Group
      id="email"
      title={t("settings.notif.email")}
      description={t("settings.notif.email.description")}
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
        <EmailForm connection={q.data.connection} />
      )}
    </Group>
  );
}

type LoginAction = "keep" | "set" | "remove";

function EmailForm({ connection }: { connection: SmtpConnection | null }) {
  const qc = useQueryClient();
  const toast = useToast();
  const { run, pending } = useAction();
  const { run: runTest, pending: testing } = useAction();
  const { run: runRemove } = useAction();
  const stored = {
    host: connection?.host ?? "",
    port: String(connection?.port ?? 587),
    secure: (connection?.secure ?? "starttls") as SmtpInput["secure"],
    from: connection?.from ?? "",
    to: connection?.to ?? [],
    allowPrivate: connection?.allow_private ?? false,
  };
  // Only what was changed here is held, so the rest follows what is stored.
  const [edits, setEdits] = useState<Partial<typeof stored>>({});
  const { host, port, secure, from, to, allowPrivate } = { ...stored, ...edits };
  const edit = (patch: Partial<typeof stored>) => setEdits((cur) => ({ ...cur, ...patch }));
  const [chosenLogin, setLoginAction] = useState<LoginAction | null>(null);
  const loginAction: LoginAction = chosenLogin ?? (connection?.has_login ? "keep" : "set");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [loginRefused, setLoginRefused] = useState(false);

  const portNum = Number(port);
  // The server only reuses a saved login for the same target.
  const mustReenter =
    connection?.has_login === true &&
    (host.trim().toLowerCase() !== connection.host.toLowerCase() ||
      portNum !== connection.port ||
      secure !== connection.secure);
  const enteringLogin = loginAction === "set" || (loginAction === "keep" && mustReenter);
  const loginEmpty = username === "" || password === "";
  const problems = {
    host: host.trim() === "" ? t("settings.notif.email.error.host") : undefined,
    port:
      !Number.isInteger(portNum) || portNum < 1 || portNum > 65535
        ? t("settings.notif.email.error.port")
        : undefined,
    from: !/.+@.+/.test(from.trim()) ? t("settings.notif.email.error.from") : undefined,
    to:
      to.length === 0 || to.some((x) => !/.+@.+/.test(x))
        ? t("settings.notif.email.error.to")
        : undefined,
    login:
      enteringLogin && loginEmpty && (mustReenter || loginRefused)
        ? t("settings.notif.email.error.loginAgain")
        : enteringLogin && (username !== "") !== (password !== "")
          ? t("settings.notif.email.error.login")
          : undefined,
  };
  const hasProblem = Object.values(problems).some(Boolean);
  const needsPrivate = secure === "none" && !isLocal(host);
  useUnsaved(
    host.trim() !== (connection?.host ?? "") ||
      port !== String(connection?.port ?? 587) ||
      secure !== (connection?.secure ?? "starttls") ||
      from.trim() !== (connection?.from ?? "") ||
      to.join("\n") !== (connection?.to ?? []).join("\n") ||
      allowPrivate !== (connection?.allow_private ?? false) ||
      loginAction === "remove" ||
      username !== "" ||
      password !== "",
  );

  async function save() {
    if (hasProblem) {
      setShowErrors(true);
      return;
    }
    setError(null);
    const body: SmtpInput = {
      host: host.trim(),
      port: portNum,
      secure,
      from: from.trim(),
      to,
      allow_private: needsPrivate ? allowPrivate : false,
      ...(enteringLogin && username !== "" ? { username, password } : {}),
      ...(loginAction === "remove" ? { username: "", password: "" } : {}),
    };
    const res = await run(() => api.put("/api/notifications/email", body, smtpViewSchema), {
      toast: false,
    });
    if (res.ok) {
      qc.setQueryData(qk.settings.item("notification-email"), res.value);
      setEdits({});
      setLoginAction(null);
      setLoginRefused(false);
      setShowErrors(false);
      setPassword("");
      setUsername("");
      toast.show({ tone: "success", title: t("settings.notif.email.saved") });
      void qc.invalidateQueries({ queryKey: qk.settings.item("notification-email") });
    } else if (res.error instanceof ApiError && res.error.code === "password_required") {
      // Another tab or person changed the saved server, so this form did not know.
      setLoginAction("set");
      setLoginRefused(true);
      setShowErrors(true);
    } else {
      setError(describeError(res.error));
    }
  }

  async function test() {
    setTestResult(null);
    const res = await runTest(() => api.post("/api/notifications/email/test", {}, okSchema), {
      toast: false,
    });
    setTestResult(
      res.ok
        ? { ok: true, text: t("settings.notif.test.sent") }
        : { ok: false, text: describeError(res.error) },
    );
    void qc.invalidateQueries({ queryKey: qk.settings.item("notification-email") });
  }

  async function remove() {
    const res = await runRemove(() => api.send("DELETE", "/api/notifications/email"), {
      title: t("settings.notif.removeFailed"),
    });
    if (!res.ok) throw res.error;
    setEdits({});
    setLoginAction(null);
    setLoginRefused(false);
    setUsername("");
    setPassword("");
    setTestResult(null);
    setError(null);
    void qc.invalidateQueries({ queryKey: qk.settings.item("notification-email") });
  }

  const sh = showErrors ? problems : ({} as Partial<typeof problems>);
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
        <ConnectionStatusLine
          status={connection.status}
          lastCheckedAt={connection.last_checked_at}
          lastError={connection.last_error}
        />
      )}
      <div className={s.twoCol}>
        <Field label={t("settings.notif.email.host")} error={sh.host}>
          <TextInput
            value={host}
            autoComplete="off"
            onChange={(e) => edit({ host: e.target.value })}
          />
        </Field>
        <Field label={t("settings.notif.email.port")} error={sh.port}>
          <TextInput
            type="number"
            inputMode="numeric"
            min={1}
            max={65535}
            value={port}
            onChange={(e) => edit({ port: e.target.value })}
          />
        </Field>
      </div>
      <Field label={t("settings.notif.email.secure")} help={t("settings.notif.email.secure.help")}>
        <Select
          value={secure}
          onChange={(e) => edit({ secure: e.target.value as SmtpInput["secure"] })}
        >
          <option value="starttls">{t("settings.notif.email.secure.starttls")}</option>
          <option value="tls">{t("settings.notif.email.secure.tls")}</option>
          <option value="none">{t("settings.notif.email.secure.none")}</option>
        </Select>
      </Field>
      {needsPrivate && (
        <Checkbox
          checked={allowPrivate}
          onChange={(e) => edit({ allowPrivate: e.target.checked })}
          description={t("settings.notif.email.allowPrivate.help")}
        >
          {t("settings.notif.email.allowPrivate")}
        </Checkbox>
      )}
      <Field
        label={t("settings.notif.email.from")}
        help={t("settings.notif.email.from.help")}
        error={sh.from}
      >
        <TextInput
          type="email"
          value={from}
          autoComplete="off"
          onChange={(e) => edit({ from: e.target.value })}
        />
      </Field>
      <TagListField
        label={t("settings.notif.email.to")}
        help={sh.to ?? t("settings.notif.email.to.help")}
        values={to}
        max={20}
        onChange={(next) => edit({ to: next })}
        placeholder="editor@example.com"
      />
      <div className={`${s.stack} ${s.subgroup}`}>
        <h4 className={s.groupTitle}>{t("settings.notif.email.login")}</h4>
        {connection?.has_login && loginAction === "keep" && !mustReenter ? (
          <div className={s.secretRow}>
            <StatusDot tone="success">{t("settings.secret.saved")}</StatusDot>
            <Button size="sm" onClick={() => setLoginAction("set")}>
              {t("settings.secret.replace")}
            </Button>
            <Button size="sm" variant="quiet" onClick={() => setLoginAction("remove")}>
              {t("settings.secret.remove")}
            </Button>
          </div>
        ) : loginAction === "remove" ? (
          <div className={s.secretRow}>
            <StatusDot tone="warning" hollow>
              {t("settings.notif.email.login.willRemove")}
            </StatusDot>
            <Button size="sm" onClick={() => setLoginAction("keep")}>
              {t("common.undo")}
            </Button>
          </div>
        ) : (
          <>
            <Field label={t("settings.notif.email.username")} optional={!mustReenter}>
              <TextInput
                value={username}
                autoComplete="off"
                onChange={(e) => setUsername(e.target.value)}
              />
            </Field>
            <Field
              label={t("settings.notif.email.password")}
              optional={!mustReenter}
              error={sh.login}
            >
              <TextInput
                type="password"
                value={password}
                autoComplete="off"
                data-1p-ignore
                data-lpignore="true"
                mono
                onChange={(e) => setPassword(e.target.value)}
              />
            </Field>
            {(connection?.has_login || loginRefused) && (
              <div className={s.actions}>
                {mustReenter || loginRefused ? (
                  <Button size="sm" variant="quiet" onClick={() => setLoginAction("remove")}>
                    {t("settings.secret.remove")}
                  </Button>
                ) : (
                  <Button size="sm" onClick={() => setLoginAction("keep")}>
                    {t("settings.notif.email.login.keep")}
                  </Button>
                )}
              </div>
            )}
          </>
        )}
      </div>
      {error && (
        <Banner tone="danger" title={t("settings.notif.saveFailed")} urgent>
          {error}
        </Banner>
      )}
      <div className={s.actions}>
        <Button type="submit" variant="primary" loading={pending}>
          {t("settings.notif.email.save")}
        </Button>
        {connection && (
          <>
            <Button loading={testing} onClick={() => void test()}>
              {t("settings.notif.email.test")}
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
        open={confirmRemove}
        onOpenChange={setConfirmRemove}
        title={t("settings.notif.email.remove.title")}
        description={t("settings.notif.email.remove.body")}
        confirmLabel={t("settings.notif.remove")}
        danger
        onConfirm={remove}
      />
    </form>
  );
}
