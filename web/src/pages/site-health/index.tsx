import { type SiteCheckItem, siteCheckResponseSchema } from "@scp/shared/wordpress";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { api } from "../../api/client.js";
import { qk } from "../../api/keys.js";
import { useCurrentUser } from "../../auth/auth.js";
import { formatDateTime, formatRelative, type MessageKey, t } from "../../i18n/t.js";
import { Page, PageSection } from "../../shell/Page.js";
import { Banner } from "../../ui/Banner.js";
import { Button } from "../../ui/Button.js";
import { Link } from "../../ui/Link.js";
import { Skeleton } from "../../ui/Skeleton.js";
import { StatusDot } from "../../ui/StatusDot.js";
import { usePlaybook } from "../playbook/api.js";
import { describeError, useAction } from "../settings/common.js";
import s from "./siteHealth.module.css";

const TONE = { ok: "success", missing: "warning", unknown: "neutral" } as const;

/** What to do about one item of the check, in one sentence. */
function advice({ key, status, details }: SiteCheckItem): string | null {
  if (status === "ok") return null;
  if (status === "unknown") return t("siteHealth.unknownHelp");
  const list = { details: details.join(", ") };
  if (key === "markup" && details.length > 0) return t("siteHealth.markup.missingFields", list);
  return t(`siteHealth.${key}.missing` as MessageKey, list);
}

function LoadFailed({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <Banner
      tone="danger"
      title={t("siteHealth.loadFailed")}
      action={
        <Button size="sm" onClick={retry}>
          {t("common.retry")}
        </Button>
      }
    >
      {describeError(error)}
    </Banner>
  );
}

function Check({ isAdmin }: { isAdmin: boolean }) {
  const qc = useQueryClient();
  const { run, pending } = useAction();
  const last = useQuery({
    queryKey: qk.siteHealth.check(),
    queryFn: ({ signal }) =>
      api.get("/api/wordpress/site-check", siteCheckResponseSchema, { signal }),
    // A sync in Settings can have run the check since the last visit.
    staleTime: 0,
  });
  const check = last.data?.check;

  async function start() {
    const res = await run(
      () => api.post("/api/wordpress/site-check", {}, siteCheckResponseSchema),
      { title: t("siteHealth.failed") },
    );
    if (res.ok) qc.setQueryData(qk.siteHealth.check(), res.value);
  }

  return (
    <PageSection
      id="site-check"
      title={t("siteHealth.check.title")}
      description={t("siteHealth.check.help")}
      actions={
        isAdmin && last.data ? (
          <Button
            variant="primary"
            icon={<RefreshCw />}
            loading={pending}
            onClick={() => void start()}
          >
            {t(check ? "siteHealth.run" : "siteHealth.runFirst")}
          </Button>
        ) : undefined
      }
    >
      <div className={s.stack} aria-live="polite">
        {last.isPending && <Skeleton lines={4} />}
        {last.isError && <LoadFailed error={last.error} retry={() => void last.refetch()} />}
        {check === null && (
          <p>
            {t("siteHealth.never")}{" "}
            <Link to="/settings/wordpress">{t("siteHealth.openSettings")}</Link>
          </p>
        )}
        {check && (
          <>
            <p className={s.last}>
              <span title={formatDateTime(check.checked_at)}>
                {t("siteHealth.last", {
                  time: `${formatRelative(check.checked_at)} (${formatDateTime(check.checked_at)})`,
                })}
              </span>{" "}
              <Link to={check.page_url} external>
                {check.page_url}
              </Link>
            </p>
            {check.error && (
              <Banner tone="warning">{t("siteHealth.error", { reason: check.error })}</Banner>
            )}
            <ul className={s.list}>
              {check.items.map((item) => (
                <li key={item.key}>
                  <StatusDot tone={TONE[item.status]} hollow={item.status !== "ok"}>
                    {t(`siteHealth.${item.key}` as MessageKey)}:{" "}
                    {t(`siteHealth.status.${item.status}` as MessageKey)}
                  </StatusDot>
                  {item.status !== "ok" && !(check.error && item.status === "unknown") && (
                    <p className={s.muted}>{advice(item)}</p>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}
        {!isAdmin && last.data && <p className={s.muted}>{t("siteHealth.adminOnly")}</p>}
      </div>
    </PageSection>
  );
}

/** The playbook's rules for the person who publishes. Read-only; the Playbook page edits them. */
function PublisherRules({ isAdmin }: { isAdmin: boolean }) {
  const playbook = usePlaybook();
  const rules = playbook.data?.categories
    .flatMap((c) => c.rules)
    .filter((r) => r.acted_by === "publisher");
  return (
    <PageSection
      id="publisher-rules"
      title={t("siteHealth.rules.title")}
      description={t("siteHealth.rules.help")}
      actions={
        <Link to="/playbook?tab=rules&acted_by=publisher">
          {t(isAdmin ? "siteHealth.rules.edit" : "siteHealth.rules.view")}
        </Link>
      }
    >
      {playbook.isPending && <Skeleton lines={4} />}
      {playbook.isError && (
        <LoadFailed error={playbook.error} retry={() => void playbook.refetch()} />
      )}
      {rules?.length === 0 && <p className={s.muted}>{t("siteHealth.rules.none")}</p>}
      {rules && rules.length > 0 && (
        <ul className={s.list}>
          {rules.map((r) => (
            <li key={r.id}>
              <h3 className={s.ruleTitle}>{r.title}</h3>
              <p className={s.muted}>{r.body}</p>
            </li>
          ))}
        </ul>
      )}
    </PageSection>
  );
}

export default function SiteHealthPage() {
  const isAdmin = useCurrentUser().role === "admin";
  return (
    <Page title={t("siteHealth.title")} description={t("siteHealth.description")}>
      <Check isAdmin={isAdmin} />
      <PublisherRules isAdmin={isAdmin} />
    </Page>
  );
}
