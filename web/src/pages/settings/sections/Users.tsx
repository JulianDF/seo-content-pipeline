import { PASSWORD_MIN_LENGTH, type UserListItem, userListResponseSchema } from "@scp/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound, MoreHorizontal, Trash2, UserCheck, UserX } from "lucide-react";
import { useState } from "react";
import { z } from "zod";
import { api } from "../../../api/client.js";
import { qk } from "../../../api/keys.js";
import { useCurrentUser } from "../../../auth/auth.js";
import { useUnsaved } from "../../../hooks/useUnsaved.js";
import { formatDate, t } from "../../../i18n/t.js";
import { Banner } from "../../../ui/Banner.js";
import { Button } from "../../../ui/Button.js";
import { Checkbox } from "../../../ui/Checkbox.js";
import { ConfirmDialog } from "../../../ui/ConfirmDialog.js";
import { Dialog, DialogCancel } from "../../../ui/Dialog.js";
import { Field } from "../../../ui/Field.js";
import { IconButton } from "../../../ui/IconButton.js";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "../../../ui/Menu.js";
import { RadioGroup } from "../../../ui/RadioGroup.js";
import { StatusDot } from "../../../ui/StatusDot.js";
import { Table } from "../../../ui/Table.js";
import { Tag } from "../../../ui/Tag.js";
import { TextInput } from "../../../ui/TextInput.js";
import { useToast } from "../../../ui/Toast.js";
import { describeError, Group, SectionPage, useAction } from "../common.js";
import s from "../common.module.css";

const created = z.object({ user: z.object({ id: z.string() }).passthrough() });

function randomPassword(): string {
  const alphabet = "abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
}

export default function Users() {
  const me = useCurrentUser();
  const qc = useQueryClient();
  const toast = useToast();
  const { run } = useAction();
  const users = useQuery({
    queryKey: qk.settings.item("users"),
    queryFn: ({ signal }) => api.get("/api/users", userListResponseSchema, { signal }),
  });
  const [adding, setAdding] = useState(false);
  const [passwordFor, setPasswordFor] = useState<UserListItem | null>(null);
  const [toDelete, setToDelete] = useState<UserListItem | null>(null);
  const [toDisable, setToDisable] = useState<UserListItem | null>(null);
  const refresh = () => void qc.invalidateQueries({ queryKey: qk.settings.item("users") });

  async function enable(u: UserListItem) {
    const res = await run(() => api.send("POST", `/api/users/${u.id}/enable`), {
      title: t("settings.users.enable.failed"),
    });
    if (res.ok) {
      toast.show({ tone: "success", title: t("settings.users.enabled", { name: u.username }) });
      refresh();
    }
  }

  return (
    <SectionPage title={t("settings.nav.users")} lede={t("settings.users.lede")}>
      <Group
        id="list"
        title={t("settings.users.list")}
        actions={
          <Button variant="primary" onClick={() => setAdding(true)}>
            {t("settings.users.add")}
          </Button>
        }
      >
        {users.isError ? (
          <Banner
            tone="danger"
            title={t("settings.users.loadFailed")}
            action={
              <Button size="sm" onClick={() => void users.refetch()}>
                {t("common.retry")}
              </Button>
            }
          >
            {describeError(users.error)}
          </Banner>
        ) : (
          <Table
            caption={t("settings.users.list")}
            hideCaption
            density="compact"
            loading={users.isPending}
            rows={users.data?.users ?? []}
            getRowId={(u) => u.id}
            getRowLabel={(u) => u.username}
            empty={t("settings.users.empty")}
            columns={[
              {
                key: "name",
                header: t("settings.users.col.name"),
                width: "wide",
                cell: (u) => (
                  <>
                    {u.username}
                    {u.id === me.id && (
                      <span className={s.muted}> ({t("settings.users.you")})</span>
                    )}
                  </>
                ),
              },
              {
                key: "status",
                header: t("settings.users.col.status"),
                cell: (u) =>
                  u.disabled ? (
                    <StatusDot tone="neutral" hollow>
                      {t("settings.users.status.disabled")}
                    </StatusDot>
                  ) : (
                    <StatusDot tone="success">{t("settings.users.status.active")}</StatusDot>
                  ),
              },
              {
                key: "role",
                header: t("settings.users.col.role"),
                cell: (u) => (
                  <Tag tone={u.role === "admin" ? "accent" : "neutral"}>
                    {u.role === "admin" ? t("user.role.admin") : t("user.role.editor")}
                  </Tag>
                ),
              },
              {
                key: "created",
                header: t("settings.users.col.created"),
                cell: (u) => formatDate(u.createdAt),
              },
            ]}
            rowActions={(u, label) => (
              <Menu>
                <MenuTrigger>
                  <IconButton
                    label={label}
                    icon={<MoreHorizontal aria-hidden="true" />}
                    size="sm"
                  />
                </MenuTrigger>
                <MenuContent align="end">
                  <MenuItem
                    icon={<KeyRound aria-hidden="true" />}
                    onSelect={() => setPasswordFor(u)}
                  >
                    {u.id === me.id ? t("settings.users.changeOwn") : t("settings.users.reset")}
                  </MenuItem>
                  {u.id !== me.id &&
                    (u.disabled ? (
                      <MenuItem
                        icon={<UserCheck aria-hidden="true" />}
                        onSelect={() => void enable(u)}
                      >
                        {t("settings.users.enable")}
                      </MenuItem>
                    ) : (
                      <MenuItem
                        icon={<UserX aria-hidden="true" />}
                        onSelect={() => setToDisable(u)}
                      >
                        {t("settings.users.disable")}
                      </MenuItem>
                    ))}
                  {u.id !== me.id && (
                    <MenuItem
                      danger
                      icon={<Trash2 aria-hidden="true" />}
                      onSelect={() => setToDelete(u)}
                    >
                      {t("settings.users.delete")}
                    </MenuItem>
                  )}
                </MenuContent>
              </Menu>
            )}
          />
        )}
        <p className={s.muted}>{t("settings.users.disableNote")}</p>
      </Group>
      <Group id="roles" title={t("settings.users.roles")}>
        <ul className={s.steps}>
          <li>
            <strong>{t("user.role.admin")}</strong>: {t("settings.users.role.admin")}
          </li>
          <li>
            <strong>{t("user.role.editor")}</strong>: {t("settings.users.role.editor")}
          </li>
        </ul>
      </Group>
      <AddUserDialog
        open={adding}
        onClose={() => setAdding(false)}
        onCreated={(name) => {
          toast.show({ tone: "success", title: t("settings.users.added", { name }) });
          refresh();
        }}
      />
      <PasswordDialog
        user={passwordFor}
        self={passwordFor?.id === me.id}
        onClose={() => setPasswordFor(null)}
      />
      <ConfirmDialog
        open={toDisable !== null}
        onOpenChange={(o) => {
          if (!o) setToDisable(null);
        }}
        title={t("settings.users.disable.title", { name: toDisable?.username ?? "" })}
        description={t("settings.users.disable.body")}
        confirmLabel={t("settings.users.disable")}
        onConfirm={async () => {
          if (!toDisable) return;
          const res = await run(() => api.send("POST", `/api/users/${toDisable.id}/disable`), {
            title: t("settings.users.disable.failed"),
          });
          if (!res.ok) throw res.error;
          refresh();
        }}
      />
      <ConfirmDialog
        open={toDelete !== null}
        onOpenChange={(o) => {
          if (!o) setToDelete(null);
        }}
        title={t("settings.users.delete.title", { name: toDelete?.username ?? "" })}
        description={t("settings.users.delete.body")}
        confirmLabel={t("settings.users.delete")}
        danger
        onConfirm={async () => {
          if (!toDelete) return;
          const res = await run(() => api.send("DELETE", `/api/users/${toDelete.id}`), {
            title: t("settings.users.delete.failed"),
          });
          if (!res.ok) throw res.error;
          refresh();
        }}
      />
    </SectionPage>
  );
}

function AddUserDialog({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (name: string) => void;
}) {
  const { run, pending } = useAction();
  const [username, setUsername] = useState("");
  const [role, setRole] = useState<"admin" | "editor">("editor");
  const [password, setPassword] = useState("");
  const [reveal, setReveal] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);

  const nameError =
    username.trim() === "" || !/^[A-Za-z0-9._@-]+$/.test(username.trim()) || username.length > 100
      ? t("settings.users.error.name")
      : undefined;
  const passError =
    password.length < PASSWORD_MIN_LENGTH
      ? t("settings.users.error.password", { min: PASSWORD_MIN_LENGTH })
      : undefined;

  const dirty = username !== "" || password !== "" || role !== "editor";
  useUnsaved(dirty);

  function reset() {
    setUsername("");
    setPassword("");
    setRole("editor");
    setReveal(false);
    setError(null);
    setTouched(false);
  }
  function close() {
    reset();
    onClose();
  }

  async function submit() {
    setTouched(true);
    if (nameError || passError) return;
    setError(null);
    const res = await run(
      () => api.post("/api/users", { username: username.trim(), password, role }, created),
      { toast: false },
    );
    if (res.ok) {
      onCreated(username.trim());
      close();
    } else {
      setError(describeError(res.error));
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) close();
      }}
      title={t("settings.users.add")}
      description={t("settings.users.add.description")}
      dismissOnBackdrop={false}
      busy={pending}
      dirty={dirty}
      footer={
        <>
          <DialogCancel>{t("common.cancel")}</DialogCancel>
          <Button variant="primary" loading={pending} onClick={() => void submit()}>
            {t("settings.users.add.submit")}
          </Button>
        </>
      }
    >
      <form
        className={s.stack}
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Field label={t("settings.users.field.username")} error={touched ? nameError : undefined}>
          <TextInput
            value={username}
            autoComplete="off"
            onChange={(e) => setUsername(e.target.value)}
          />
        </Field>
        <RadioGroup
          name="new-user-role"
          legend={t("settings.users.field.role")}
          value={role}
          onChange={(v) => setRole(v === "admin" ? "admin" : "editor")}
          options={[
            {
              value: "editor",
              label: t("user.role.editor"),
              description: t("settings.users.role.editor"),
            },
            {
              value: "admin",
              label: t("user.role.admin"),
              description: t("settings.users.role.admin"),
            },
          ]}
        />
        <Field
          label={t("settings.users.field.password")}
          help={t("settings.users.field.password.help", { min: PASSWORD_MIN_LENGTH })}
          error={touched ? passError : undefined}
        >
          <TextInput
            type={reveal ? "text" : "password"}
            value={password}
            autoComplete="new-password"
            data-1p-ignore
            mono
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>
        <div className={s.actions}>
          <Button
            onClick={() => {
              setPassword(randomPassword());
              setReveal(true);
            }}
          >
            {t("settings.users.generate")}
          </Button>
          <Checkbox checked={reveal} onChange={(e) => setReveal(e.target.checked)}>
            {t("settings.users.show")}
          </Checkbox>
        </div>
        {error && (
          <Banner tone="danger" urgent>
            {error}
          </Banner>
        )}
      </form>
    </Dialog>
  );
}

function PasswordDialog({
  user,
  self,
  onClose,
}: {
  user: UserListItem | null;
  self: boolean;
  onClose: () => void;
}) {
  const toast = useToast();
  const { run, pending } = useAction();
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);
  const passError =
    password.length < PASSWORD_MIN_LENGTH
      ? t("settings.users.error.password", { min: PASSWORD_MIN_LENGTH })
      : undefined;

  const dirty = current !== "" || password !== "";
  useUnsaved(dirty);

  function close() {
    setCurrent("");
    setPassword("");
    setError(null);
    setTouched(false);
    onClose();
  }

  async function submit() {
    if (!user) return;
    setTouched(true);
    if (passError || (self && current === "")) return;
    setError(null);
    const res = await run(
      () =>
        api.send("POST", `/api/users/${user.id}/password`, {
          password,
          ...(self ? { currentPassword: current } : {}),
        }),
      { toast: false },
    );
    if (res.ok) {
      toast.show({
        tone: "success",
        title: t("settings.users.password.saved", { name: user.username }),
      });
      close();
    } else {
      setError(describeError(res.error));
    }
  }

  return (
    <Dialog
      open={user !== null}
      onOpenChange={(o) => {
        if (!o) close();
      }}
      title={
        self
          ? t("settings.users.changeOwn")
          : t("settings.users.reset.title", { name: user?.username ?? "" })
      }
      description={self ? undefined : t("settings.users.reset.body")}
      dismissOnBackdrop={false}
      busy={pending}
      dirty={dirty}
      footer={
        <>
          <DialogCancel>{t("common.cancel")}</DialogCancel>
          <Button variant="primary" loading={pending} onClick={() => void submit()}>
            {t("settings.users.password.save")}
          </Button>
        </>
      }
    >
      <form
        className={s.stack}
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {self && (
          <Field
            label={t("settings.users.field.current")}
            error={touched && current === "" ? t("settings.users.error.current") : undefined}
          >
            <TextInput
              type="password"
              value={current}
              autoComplete="current-password"
              onChange={(e) => setCurrent(e.target.value)}
            />
          </Field>
        )}
        <Field
          label={t("settings.users.field.newPassword")}
          help={t("settings.users.field.password.help", { min: PASSWORD_MIN_LENGTH })}
          error={touched ? passError : undefined}
        >
          <TextInput
            type="password"
            value={password}
            autoComplete="new-password"
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>
        {error && (
          <Banner tone="danger" urgent>
            {error}
          </Banner>
        )}
      </form>
    </Dialog>
  );
}
