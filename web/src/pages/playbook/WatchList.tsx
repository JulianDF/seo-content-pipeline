import { RULE_CATEGORIES, type RuleCategory } from "@scp/shared";
import {
  type ResearchState,
  type WatchEntry,
  watchEntrySchema,
  watchListSchema,
} from "@scp/shared/playbook";
import { Pencil, Plus, Trash2 } from "lucide-react";
import { type FormEvent, useId, useState } from "react";
import { useApiErrorToast } from "../../api/errors.js";
import { formatDate, formatRelative, type MessageKey, t } from "../../i18n/t.js";
import { Banner } from "../../ui/Banner.js";
import { Button } from "../../ui/Button.js";
import { Checkbox } from "../../ui/Checkbox.js";
import { ConfirmDialog } from "../../ui/ConfirmDialog.js";
import { Dialog, DialogCancel } from "../../ui/Dialog.js";
import { Field, Fieldset } from "../../ui/Field.js";
import { IconButton } from "../../ui/IconButton.js";
import { Link } from "../../ui/Link.js";
import { Select } from "../../ui/Select.js";
import { Skeleton } from "../../ui/Skeleton.js";
import { Table } from "../../ui/Table.js";
import { TextInput } from "../../ui/TextInput.js";
import { useToast } from "../../ui/Toast.js";
import { useResearch, useResearchMutations } from "./api.js";
import l from "./Learning.module.css";
import { categoryLabel } from "./lib.js";
import { RunReportDetails } from "./RunReport.js";
import shared from "./shared.module.css";

type Watched = ResearchState["watch_list"][number];

/** The stored form of an entry, without its status. */
const toEntry = (e: WatchEntry): WatchEntry => ({
  url: e.url,
  title: e.title,
  type: e.type,
  authority: e.authority,
  categories: e.categories,
});

/** The sources playbook research watches, with what the last run saw. Admins edit the list. */
export function WatchList({ isAdmin }: { isAdmin: boolean }) {
  const research = useResearch();
  const { saveWatchList } = useResearchMutations();
  const showError = useApiErrorToast();
  const [editing, setEditing] = useState<Watched | "new" | null>(null);
  const [removing, setRemoving] = useState<Watched | null>(null);

  if (research.isPending) {
    return (
      <div className={shared.loading} role="status" aria-label={t("app.loading")}>
        <Skeleton variant="text" lines={4} />
      </div>
    );
  }
  if (research.isError && !research.data) {
    return (
      <Banner
        tone="danger"
        action={
          <Button size="sm" onClick={() => void research.refetch()}>
            {t("playbook.retry")}
          </Button>
        }
      >
        {t("playbook.research.loadFailed")}
      </Banner>
    );
  }
  const { watch_list: list, max_rules: maxRules, last_run: lastRun } = research.data;

  async function remove(entry: Watched) {
    try {
      await saveWatchList.mutateAsync(list.filter((e) => e.url !== entry.url).map(toEntry));
      setRemoving(null);
    } catch (err) {
      showError(err, { title: t("playbook.research.saveFailed") });
    }
  }

  return (
    <div className={shared.stack}>
      {lastRun && (
        <div className={shared.tight}>
          <p className={shared.muted}>
            {t("playbook.research.lastRun", { when: formatRelative(lastRun.finished_at) })}
          </p>
          <RunReportDetails report={lastRun.report} />
        </div>
      )}
      <Table<Watched>
        caption={t("playbook.research.heading")}
        hideCaption
        density="compact"
        rows={list}
        getRowId={(e) => e.url}
        getRowLabel={(e) => e.title}
        columns={[
          {
            key: "title",
            header: t("playbook.research.source"),
            width: "wide",
            cell: (e) => (
              <Link to={e.url} external>
                {e.title}
              </Link>
            ),
          },
          {
            key: "kind",
            header: t("playbook.research.kind"),
            cell: (e) =>
              `${t(`playbook.research.type.${e.type}` as MessageKey)}, ${t(`playbook.research.authority.${e.authority}` as MessageKey)}`,
          },
          {
            key: "checked",
            header: t("playbook.research.checked"),
            cell: (e) =>
              e.last_error
                ? `${e.last_error}${e.failed_runs > 1 ? ` ${t("playbook.research.failedRuns", { count: e.failed_runs })}` : ""}`
                : e.last_checked_at
                  ? formatDate(e.last_checked_at)
                  : t("playbook.research.never"),
          },
          {
            key: "changed",
            header: t("playbook.research.changed"),
            cell: (e) => (e.last_changed_at ? formatDate(e.last_changed_at) : "-"),
          },
          {
            key: "categories",
            header: t("playbook.research.categories"),
            priority: "low",
            cell: (e) => e.categories.map(categoryLabel).join(", "),
          },
        ]}
        {...(isAdmin
          ? {
              rowActions: (e: Watched) => (
                <span className={l.actions}>
                  <IconButton
                    label={t("playbook.research.edit", { title: e.title })}
                    icon={<Pencil />}
                    onClick={() => setEditing(e)}
                  />
                  <IconButton
                    label={t("playbook.research.remove", { title: e.title })}
                    icon={<Trash2 />}
                    disabled={list.length === 1}
                    onClick={() => setRemoving(e)}
                  />
                </span>
              ),
            }
          : {})}
      />
      {isAdmin && (
        <>
          <div className={shared.row}>
            <Button icon={<Plus aria-hidden="true" />} onClick={() => setEditing("new")}>
              {t("playbook.research.add")}
            </Button>
          </div>
          <MaxRules saved={maxRules} />
        </>
      )}
      {editing && (
        <EntryDialog
          entry={editing === "new" ? undefined : editing}
          list={list}
          onClose={() => setEditing(null)}
        />
      )}
      {removing && (
        <ConfirmDialog
          open
          onOpenChange={(o) => {
            if (!o) setRemoving(null);
          }}
          title={t("playbook.research.removeTitle")}
          description={t("playbook.research.removeBody", { title: removing.title })}
          confirmLabel={t("playbook.research.removeConfirm")}
          danger
          onConfirm={() => remove(removing)}
        />
      )}
    </div>
  );
}

function MaxRules({ saved }: { saved: number }) {
  const { saveMaxRules } = useResearchMutations();
  const showError = useApiErrorToast();
  const toast = useToast();
  // Null until something is typed, so the box follows what is stored.
  const [edit, setEdit] = useState<string | null>(null);
  const text = edit ?? String(saved);
  const value = Number(text);
  const valid = text.trim() !== "" && Number.isInteger(value) && value >= 5 && value <= 200;

  async function save() {
    try {
      await saveMaxRules.mutateAsync(value);
      setEdit(null);
      toast.show({ tone: "success", title: t("playbook.research.saved") });
    } catch (err) {
      showError(err, { title: t("playbook.research.saveFailed") });
    }
  }
  return (
    <div className={shared.form}>
      <Field
        label={t("playbook.research.maxRules")}
        help={t("playbook.research.maxRulesHelp")}
        error={valid ? undefined : t("playbook.research.maxRulesInvalid")}
      >
        <TextInput
          type="number"
          inputMode="numeric"
          min={5}
          max={200}
          value={text}
          onChange={(e) => setEdit(e.target.value)}
        />
      </Field>
      <div className={shared.row}>
        <Button
          onClick={() => void save()}
          disabled={!valid || value === saved}
          loading={saveMaxRules.isPending}
        >
          {t("playbook.research.save")}
        </Button>
      </div>
    </div>
  );
}

/** Adds a source (entry undefined) or edits one. */
function EntryDialog({
  entry,
  list,
  onClose,
}: {
  entry: Watched | undefined;
  list: readonly Watched[];
  onClose: () => void;
}) {
  const formId = useId();
  const showError = useApiErrorToast();
  const { saveWatchList } = useResearchMutations();
  const [url, setUrl] = useState(entry?.url ?? "");
  const [title, setTitle] = useState(entry?.title ?? "");
  const [type, setType] = useState<WatchEntry["type"]>(entry?.type ?? "page");
  const [authority, setAuthority] = useState<WatchEntry["authority"]>(
    entry?.authority ?? "official",
  );
  const [categories, setCategories] = useState<RuleCategory[]>(entry?.categories ?? []);
  const [submitted, setSubmitted] = useState(false);

  const next = { url: url.trim(), title: title.trim(), type, authority, categories };
  const fields = watchEntrySchema.shape;
  const others = list.filter((e) => e.url !== entry?.url);
  const errors = {
    url: !fields.url.safeParse(next.url).success
      ? t("playbook.research.errorUrl")
      : others.some((e) => e.url === next.url)
        ? t("playbook.research.errorTaken")
        : undefined,
    title: next.title === "" ? t("playbook.rule.errorRequired") : undefined,
    categories: categories.length === 0 ? t("playbook.research.errorCategories") : undefined,
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    setSubmitted(true);
    if (errors.url || errors.title || errors.categories) return;
    const value = entry
      ? list.map((x) => (x.url === entry.url ? next : toEntry(x)))
      : [...list.map(toEntry), next];
    try {
      await saveWatchList.mutateAsync(watchListSchema.parse(value));
      onClose();
    } catch (err) {
      showError(err, { title: t("playbook.research.saveFailed") });
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
      title={entry ? t("playbook.research.editTitle") : t("playbook.research.add")}
      description={t("playbook.research.editHelp")}
      dismissOnBackdrop={false}
      busy={saveWatchList.isPending}
      dirty={
        url !== (entry?.url ?? "") ||
        title !== (entry?.title ?? "") ||
        type !== (entry?.type ?? "page") ||
        authority !== (entry?.authority ?? "official") ||
        [...categories].sort().join() !== [...(entry?.categories ?? [])].sort().join()
      }
      footer={
        <>
          <DialogCancel>{t("playbook.rule.cancel")}</DialogCancel>
          <Button variant="primary" type="submit" form={formId} loading={saveWatchList.isPending}>
            {t("playbook.research.save")}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={(e) => void submit(e)} noValidate className={shared.form}>
        <Field label={t("playbook.research.url")} error={submitted ? errors.url : undefined}>
          <TextInput type="url" value={url} onChange={(e) => setUrl(e.target.value)} />
        </Field>
        <Field label={t("playbook.rule.title")} error={submitted ? errors.title : undefined}>
          <TextInput value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
        </Field>
        <Field label={t("playbook.research.typeLabel")}>
          <Select value={type} onChange={(e) => setType(e.target.value as WatchEntry["type"])}>
            <option value="page">{t("playbook.research.type.page")}</option>
            <option value="feed">{t("playbook.research.type.feed")}</option>
          </Select>
        </Field>
        <Field
          label={t("playbook.research.authorityLabel")}
          help={t("playbook.research.authorityHelp")}
        >
          <Select
            value={authority}
            onChange={(e) => setAuthority(e.target.value as WatchEntry["authority"])}
          >
            <option value="official">{t("playbook.research.authority.official")}</option>
            <option value="geo">{t("playbook.research.authority.geo")}</option>
          </Select>
        </Field>
        <Fieldset
          legend={t("playbook.research.categories")}
          help={t("playbook.research.categoriesHelp")}
          error={submitted ? errors.categories : undefined}
        >
          {RULE_CATEGORIES.map((c) => (
            <Checkbox
              key={c}
              checked={categories.includes(c)}
              onChange={(e) =>
                setCategories(
                  e.target.checked ? [...categories, c] : categories.filter((x) => x !== c),
                )
              }
            >
              {categoryLabel(c)}
            </Checkbox>
          ))}
        </Fieldset>
      </form>
    </Dialog>
  );
}
