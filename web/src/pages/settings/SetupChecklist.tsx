import { useQuery } from "@tanstack/react-query";
import { api } from "../../api/client.js";
import { qk } from "../../api/keys.js";
import { type MessageKey, t } from "../../i18n/t.js";
import { Banner } from "../../ui/Banner.js";
import { Link } from "../../ui/Link.js";
import { StatusDot } from "../../ui/StatusDot.js";
import { useIsAdmin } from "./common.js";
import s from "./SetupChecklist.module.css";
import { type SetupStatus, setupStatusSchema } from "./schemas.js";

type Step = {
  id: string;
  required: boolean;
  done: boolean;
  hint: string | null;
  name: string;
  why: string;
  to: string;
};

/** Wording and the page to open for each step key. Done, required and hints come from the server. */
const DEFINITIONS: Record<string, { name: MessageKey; why: MessageKey; to: string }> = {
  profile: {
    name: "settings.setup.profile",
    why: "settings.setup.profile.why",
    to: "/settings/site",
  },
  model: { name: "settings.setup.model", why: "settings.setup.model.why", to: "/settings/models" },
  audience: {
    name: "settings.setup.audience",
    why: "settings.setup.audience.why",
    to: "/settings/audience",
  },
  wordpress: {
    name: "settings.setup.wordpress",
    why: "settings.setup.wordpress.why",
    to: "/settings/wordpress",
  },
  brief: { name: "settings.setup.brief", why: "settings.setup.brief.why", to: "/settings/site" },
  embeddings: {
    name: "settings.setup.embeddings",
    why: "settings.setup.embeddings.why",
    to: "/settings/models",
  },
  images: {
    name: "settings.setup.images",
    why: "settings.setup.images.why",
    to: "/settings/models",
  },
  performance: {
    name: "settings.setup.performance",
    why: "settings.setup.performance.why",
    to: "/settings/performance",
  },
  limit: { name: "settings.setup.limit", why: "settings.setup.limit.why", to: "/settings/models" },
};

function buildSteps(status: SetupStatus): Step[] {
  const out: Step[] = [];
  for (const step of status.steps) {
    const def = DEFINITIONS[step.key];
    if (!def) continue;
    out.push({
      id: step.key,
      required: step.required,
      done: step.done,
      hint: step.hint,
      name: t(def.name),
      why: t(def.why),
      to: def.to,
    });
  }
  return out;
}

/**
 * The first-run checklist. Renders nothing while loading, when the status cannot be read, or
 * once every required step is done. `compact` lists only the missing required steps as links,
 * for the empty states of other pages.
 */
export function SetupChecklist({ compact = false }: { compact?: boolean }) {
  const admin = useIsAdmin();
  const status = useQuery({
    queryKey: qk.settings.item("setup-status"),
    queryFn: ({ signal }) => api.get("/api/site/setup-status", setupStatusSchema, { signal }),
    staleTime: 15_000,
  });
  if (!status.data) return null;
  const steps = buildSteps(status.data);
  const required = steps.filter((x) => x.required);
  const missing = required.filter((x) => !x.done);
  if (missing.length === 0) return null;

  // The Models section is for admins: an editor gets the name without a dead end.
  const name = (step: Step) =>
    admin || step.to !== "/settings/models" ? <Link to={step.to}>{step.name}</Link> : step.name;

  if (compact) {
    return (
      <Banner tone="info" title={t("settings.setup.compact.title")}>
        <ul className={s.compactList} aria-label={t("settings.setup.compact.title")}>
          {missing.map((m) => (
            <li key={m.id}>
              {name(m)}
              {m.hint && <span className={s.hint}> {m.hint}</span>}
            </li>
          ))}
        </ul>
      </Banner>
    );
  }

  const optional = steps.filter((x) => !x.required);
  const row = (step: Step) => (
    <li key={step.id} className={s.step}>
      <span>
        {step.done ? (
          <StatusDot tone="success">{t("settings.setup.done")}</StatusDot>
        ) : (
          <StatusDot tone="warning" hollow>
            {t("settings.setup.todo")}
          </StatusDot>
        )}
      </span>
      <span>
        <span className={s.name}>{name(step)}</span>
        <span className={s.why}> {step.why}</span>
        {step.hint && <span className={s.hint}> {step.hint}</span>}
      </span>
    </li>
  );
  return (
    <section className={s.checklist} aria-labelledby="setup-checklist-title">
      <div className={s.head}>
        <h2 id="setup-checklist-title">{t("settings.setup.title")}</h2>
        <p>
          {t("settings.setup.progress", {
            done: required.length - missing.length,
            total: required.length,
          })}
        </p>
      </div>
      <ol className={s.steps} aria-label={t("settings.setup.required")}>
        {required.map(row)}
      </ol>
      <p className={s.optionalTitle}>{t("settings.setup.optional")}</p>
      <ol className={s.steps} aria-label={t("settings.setup.optional")}>
        {optional.map(row)}
      </ol>
    </section>
  );
}
