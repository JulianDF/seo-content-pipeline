import { authResponseSchema } from "@scp/shared";
import { useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useRef, useState } from "react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { ApiError, api } from "../api/client.js";
import { qk } from "../api/keys.js";
import { useBrand } from "../brand/useBrand.js";
import { useDocumentTitle } from "../hooks/useDocumentTitle.js";
import { t } from "../i18n/t.js";
import { Logo } from "../shell/Logo.js";
import { Banner } from "../ui/Banner.js";
import { Button } from "../ui/Button.js";
import { Field } from "../ui/Field.js";
import { TextInput } from "../ui/TextInput.js";
import { useMe } from "./auth.js";
import s from "./LoginPage.module.css";

function messageFor(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === "invalid_credentials") return t("login.error.invalid_credentials");
    if (err.code === "too_many_attempts") return t("login.error.too_many_attempts");
  }
  return t("login.error.generic");
}

export function LoginPage() {
  useDocumentTitle(t("login.title"));
  const brand = useBrand();
  const me = useMe();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const location = useLocation();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const passwordRef = useRef<HTMLInputElement>(null);

  const from = (location.state as { from?: string } | null)?.from;
  const target = from && from !== "/login" ? from : "/ideas";
  if (me.data) return <Navigate to={target} replace />;

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      const res = await api.post(
        "/api/auth/login",
        {
          username: String(form.get("username") ?? ""),
          password: String(form.get("password") ?? ""),
        },
        authResponseSchema,
      );
      qc.setQueryData(qk.auth.me(), res.user);
      navigate(target, { replace: true });
    } catch (err) {
      setError(messageFor(err));
      passwordRef.current?.select();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={s.page}>
      <header className={s.top}>
        <Logo brand={brand} />
      </header>
      <main className={s.main}>
        <form className={s.form} onSubmit={onSubmit} noValidate={false}>
          <div className={s.intro}>
            <h1 className={s.title}>{t("login.title")}</h1>
            <p className={s.lede}>{t("login.lede")}</p>
          </div>
          {error && (
            <Banner tone="danger" urgent>
              {error}
            </Banner>
          )}
          <Field label={t("login.username")} required>
            <TextInput
              name="username"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              autoFocus
            />
          </Field>
          <Field label={t("login.password")} required>
            <TextInput
              ref={passwordRef}
              name="password"
              type="password"
              autoComplete="current-password"
            />
          </Field>
          <Button type="submit" variant="primary" size="lg" loading={busy} className={s.submit}>
            {busy ? t("login.submitting") : t("login.submit")}
          </Button>
        </form>
      </main>
      <footer className={s.footer}>{t("login.footer")}</footer>
    </div>
  );
}
