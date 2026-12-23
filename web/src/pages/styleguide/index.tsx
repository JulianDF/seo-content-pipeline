import { Plus, RotateCcw, Trash2 } from "lucide-react";
import { type ReactNode, useCallback, useState } from "react";
import type { JobView } from "../../api/jobs.js";
import { useAutosave } from "../../hooks/useAutosave.js";
import { Page, PageSection } from "../../shell/Page.js";
import { AutosaveStatus } from "../../ui/AutosaveStatus.js";
import { Button } from "../../ui/Button.js";
import { ConfirmDialog } from "../../ui/ConfirmDialog.js";
import { ContentScope } from "../../ui/ContentScope.js";
import { Dialog } from "../../ui/Dialog.js";
import { Field } from "../../ui/Field.js";
import { IconButton } from "../../ui/IconButton.js";
import { JobProgressView } from "../../ui/JobProgress.js";
import { Robot } from "../../ui/Robot.js";
import { EditorLayout, PanelSection } from "../../ui/SidePanel.js";
import { Spinner } from "../../ui/Spinner.js";
import { StatusDot } from "../../ui/StatusDot.js";
import { Tab, TabList, Tabs } from "../../ui/Tabs.js";
import { Textarea } from "../../ui/Textarea.js";
import { useToast } from "../../ui/Toast.js";
import s from "./index.module.css";
import { ControlsSection } from "./sections/ControlsSection.js";
import { DataSection } from "./sections/DataSection.js";
import { FormsSection } from "./sections/FormsSection.js";
import { COLOR_GROUPS, RADII, SPACE_STEPS, TYPE_STEPS } from "./tokens.js";
import ts from "./tokens.module.css";

type Preview = "inherit" | "light" | "dark";

function Specimen({
  label,
  children,
  wide,
}: {
  label: string;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <div className={wide ? `${s.specimen} ${s.wide}` : s.specimen}>
      <p className={s.specimenLabel}>{label}</p>
      <div className={s.specimenBody}>{children}</div>
    </div>
  );
}

function Swatches({ theme }: { theme: "light" | "dark" }) {
  return (
    <div className={s.swatchColumn} data-theme={theme}>
      <p className={s.themeLabel}>{theme === "light" ? "Light" : "Dark"}</p>
      {COLOR_GROUPS.map((g) => (
        <div key={g.name} className={s.swatchGroup}>
          <p className={s.swatchGroupName}>{g.name}</p>
          <ul className={s.swatchList}>
            {g.tokens.map((tok) => (
              <li key={tok} className={s.swatch}>
                <span className={ts.chip} data-token={tok} />
                <code>--color-{tok}</code>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

const now = Date.now();
const iso = (msAgo: number) => new Date(now - msAgo).toISOString();
function demoJob(over: Partial<JobView>): JobView {
  return {
    id: "00000000-0000-4000-8000-000000000000",
    type: "article.write",
    status: "running",
    steps: [],
    current_step: null,
    attempts: 1,
    max_attempts: 3,
    error: null,
    cancel_requested: false,
    subject_type: "article",
    subject_id: null,
    created_at: iso(95_000),
    started_at: iso(92_000),
    finished_at: null,
    run_after: iso(95_000),
    ...over,
  };
}
const ROBOTS = ["writer", "seo", "images", "editor", "researcher", "plain"] as const;
const ROBOT_STATES = ["idle", "working", "done", "failed", "waiting"] as const;
const STEPS = [
  { name: "Write", label: "AI writer writes the draft" },
  { name: "SEO", label: "AI SEO specialist asks for changes" },
  { name: "Edit", label: "AI editor edits the draft" },
  { name: "Ready", label: "Save the draft (no AI)" },
];
const step = (name: string, status: string) => ({
  name,
  status,
  started_at: iso(60_000),
  finished_at: status === "running" ? null : iso(30_000),
});
const JOBS: Array<{ label: string; job: JobView }> = [
  {
    label: "Running, step 3 of 4",
    job: demoJob({
      steps: [step("Write", "succeeded"), step("SEO", "succeeded"), step("Edit", "running")],
      current_step: "Edit",
    }),
  },
  {
    label: "Failed on attempt 2",
    job: demoJob({
      status: "failed",
      attempts: 2,
      steps: [step("Write", "succeeded"), step("SEO", "failed")],
      error: {
        message: "The model provider rejected the request: the API key has no credit left.",
      },
      finished_at: iso(10_000),
    }),
  },
  {
    label: "Queued for a while",
    job: demoJob({ status: "queued", started_at: null, created_at: iso(48_000) }),
  },
  {
    label: "Done",
    job: demoJob({
      status: "succeeded",
      steps: STEPS.map((x) => step(x.name, "succeeded")),
      finished_at: iso(2_000),
    }),
  },
];

function AutosaveDemo() {
  const [text, setText] = useState("Edit this text. It saves 1.2 seconds after you stop typing.");
  const [fail, setFail] = useState(false);
  const save = useCallback(
    (_v: string) =>
      new Promise<void>((resolve, reject) =>
        setTimeout(() => (fail ? reject(new Error("offline")) : resolve()), 600),
      ),
    [fail],
  );
  const autosave = useAutosave({ value: text, save });
  return (
    <div className={s.stack}>
      <Field label="Autosaved text" help="Turn on failures to see the error state and retries.">
        <Textarea value={text} onChange={(e) => setText(e.target.value)} minRows={2} />
      </Field>
      <div className={s.row}>
        <AutosaveStatus autosave={autosave} />
        <Button size="sm" variant="quiet" onClick={() => setFail((f) => !f)}>
          {fail ? "Make saves succeed" : "Make saves fail"}
        </Button>
      </div>
    </div>
  );
}

function OverlayDemo() {
  const toast = useToast();
  const [dialog, setDialog] = useState(false);
  const [confirm, setConfirm] = useState(false);
  return (
    <div className={s.row}>
      <Button onClick={() => setDialog(true)}>Open dialog</Button>
      <Button variant="danger" icon={<Trash2 />} onClick={() => setConfirm(true)}>
        Delete idea
      </Button>
      <Button
        onClick={() =>
          toast.show({
            title: "Idea archived",
            action: {
              label: "Undo",
              onClick: () => toast.show({ title: "Idea restored", tone: "success" }),
            },
          })
        }
      >
        Toast with Undo
      </Button>
      <Button onClick={() => toast.show({ title: "Draft pushed to WordPress", tone: "success" })}>
        Success toast
      </Button>
      <Button
        onClick={() =>
          toast.show({
            title: "Could not save the brief",
            description: "Could not reach the server. Check your connection.",
            tone: "danger",
            action: { label: "Retry", onClick: () => undefined },
          })
        }
      >
        Error toast (stays)
      </Button>
      <Dialog
        open={dialog}
        onOpenChange={setDialog}
        title="Rename cluster"
        description="The new name is used in idea lists and reports. Articles keep their keywords."
        footer={
          <>
            <Button onClick={() => setDialog(false)}>Cancel</Button>
            <Button variant="primary" onClick={() => setDialog(false)}>
              Save name
            </Button>
          </>
        }
      >
        <Field label="Cluster name">
          <Textarea defaultValue="Home espresso basics" minRows={1} />
        </Field>
      </Dialog>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title="Delete this idea?"
        description="It is removed from the list and cannot be restored. Drafts made from it are kept."
        confirmLabel="Delete idea"
        danger
        onConfirm={() => new Promise((r) => setTimeout(r, 800))}
      />
    </div>
  );
}

export default function StyleguidePage() {
  const [preview, setPreview] = useState<Preview>("inherit");
  const [panelOpen, setPanelOpen] = useState(true);
  return (
    <Page
      title="Styleguide"
      layout="wide"
      description="Every token and component, in every state. Use it to review the design system and as a reference while building pages."
      actions={
        <Tabs
          variant="segmented"
          value={preview}
          onValueChange={(v) => setPreview(v as Preview)}
          activationMode="automatic"
        >
          <TabList aria-label="Preview theme">
            <Tab value="inherit">App theme</Tab>
            <Tab value="light">Light</Tab>
            <Tab value="dark">Dark</Tab>
          </TabList>
        </Tabs>
      }
    >
      <div className={s.preview} data-theme={preview === "inherit" ? undefined : preview}>
        <PageSection
          id="sg-colour"
          title="Colour"
          description="Side by side in both themes. All text pairs pass WCAG AA (node web/scripts/contrast.mjs)."
        >
          <div className={s.swatchGrid}>
            <Swatches theme="light" />
            <Swatches theme="dark" />
          </div>
        </PageSection>

        <PageSection
          id="sg-type"
          title="Type"
          description="Source Serif 4 for article text and titles, IBM Plex Sans for the interface, IBM Plex Mono for ids and code."
        >
          <div className={s.typeList}>
            {TYPE_STEPS.map((step) => (
              <div key={step} className={s.typeRow}>
                <code className={s.typeName}>--text-{step}</code>
                <p
                  className={`${ts.typeSample} ${["4xl", "3xl", "2xl", "xl"].includes(step) ? s.serif : ""}`}
                  data-step={step}
                >
                  {["4xl", "3xl", "2xl", "xl"].includes(step)
                    ? "How to keep tomatoes healthy through a dry summer"
                    : "Ideas are proposed from your search data and the playbook."}
                </p>
              </div>
            ))}
            <div className={s.typeRow}>
              <code className={s.typeName}>--font-mono</code>
              <p className={s.mono}>job 3f2a91c0 · articles.write · 1:32</p>
            </div>
          </div>
        </PageSection>

        <PageSection id="sg-space" title="Space, radius and motion">
          <div className={s.columns}>
            <ul className={s.spaceList}>
              {SPACE_STEPS.map((n) => (
                <li key={n} className={s.spaceRow}>
                  <code>--space-{n}</code>
                  <span className={ts.spaceBar} data-step={n} />
                </li>
              ))}
            </ul>
            <div className={s.stack}>
              <div className={s.row}>
                {RADII.map((r) => (
                  <div key={r} className={s.radiusItem}>
                    <span className={ts.radiusBox} data-radius={r} />
                    <code>--radius-{r}</code>
                  </div>
                ))}
              </div>
              <p className={s.note}>
                Motion: --duration-base 150 ms with --ease-standard. Every duration is 0 when the
                system asks for reduced motion. Shadows appear only on floating layers.
              </p>
            </div>
          </div>
        </PageSection>

        <PageSection id="sg-actions" title="Actions">
          <div className={s.specimens}>
            {(["primary", "secondary", "quiet", "danger"] as const).map((v) => (
              <Specimen key={v} label={v}>
                <div className={s.row}>
                  <Button variant={v} size="sm">
                    Small
                  </Button>
                  <Button variant={v}>Medium</Button>
                  <Button variant={v} size="lg">
                    Large
                  </Button>
                  <Button variant={v} icon={<Plus />}>
                    With icon
                  </Button>
                  <Button variant={v} loading>
                    Saving
                  </Button>
                  <Button variant={v} disabled>
                    Disabled
                  </Button>
                </div>
              </Specimen>
            ))}
            <Specimen label="IconButton">
              <div className={s.row}>
                <IconButton label="Restore version" icon={<RotateCcw />} />
                <IconButton label="Restore version" icon={<RotateCcw />} variant="secondary" />
                <IconButton label="Restore version" icon={<RotateCcw />} size="sm" />
                <IconButton label="Restore version" icon={<RotateCcw />} disabled />
              </div>
            </Specimen>
          </div>
        </PageSection>

        <ControlsSection />

        <PageSection id="sg-status" title="Status">
          <div className={s.specimens}>
            <Specimen label="StatusDot: always a dot plus a word">
              <div className={s.row}>
                <StatusDot tone="neutral" hollow>
                  Draft
                </StatusDot>
                <StatusDot tone="accent" pulse>
                  Writing
                </StatusDot>
                <StatusDot tone="info">In review</StatusDot>
                <StatusDot tone="success">Pushed</StatusDot>
                <StatusDot tone="warning">Needs changes</StatusDot>
                <StatusDot tone="danger">Failed</StatusDot>
              </div>
            </Specimen>
            <Specimen label="Robot: only where an AI works" wide>
              <div className={s.robots}>
                <div className={s.row}>
                  {ROBOTS.map((role) => (
                    <Robot key={role} as={role} size="lg" />
                  ))}
                </div>
                {ROBOTS.map((role) => (
                  <div key={role} className={s.row}>
                    {ROBOT_STATES.map((state) => (
                      <Robot key={state} as={role} state={state} />
                    ))}
                    <Button size="sm" icon={<Robot as={role} size="text" />}>
                      {role}
                    </Button>
                    <Button size="sm" variant="primary" icon={<Robot as={role} size="text" />}>
                      {role}
                    </Button>
                    <StatusDot tone="accent" robot={role}>
                      AI at work
                    </StatusDot>
                  </div>
                ))}
              </div>
            </Specimen>
            <Specimen label="Spinner">
              <div className={s.row}>
                <Spinner size="sm" />
                <Spinner />
                <Spinner size="lg" />
              </div>
            </Specimen>
          </div>
        </PageSection>

        <PageSection
          id="sg-jobs"
          title="Job progress"
          description="Named steps, the current one marked, elapsed time, the error and Retry or Cancel."
        >
          <div className={s.jobGrid}>
            {JOBS.map(({ label, job }) => (
              <Specimen key={label} label={label}>
                <JobProgressView
                  job={job}
                  title="Writing the draft"
                  steps={STEPS}
                  onRetry={() => undefined}
                  onCancel={() => undefined}
                />
              </Specimen>
            ))}
          </div>
          <Specimen label="Horizontal" wide>
            <JobProgressView
              job={JOBS[0]?.job ?? demoJob({})}
              title="Refreshing the article"
              steps={STEPS}
              orientation="horizontal"
              onCancel={() => undefined}
            />
          </Specimen>
        </PageSection>

        <PageSection id="sg-autosave" title="Autosave">
          <AutosaveDemo />
        </PageSection>

        <PageSection id="sg-overlays" title="Dialogs and toasts">
          <OverlayDemo />
        </PageSection>

        <FormsSection />
        <DataSection />

        <PageSection
          id="sg-content"
          title="Article content"
          description="ContentScope sets lang and dir. Article typography uses logical properties, so right-to-left text mirrors without extra rules."
        >
          <div className={s.contentGrid}>
            <ContentScope lang="en" prose className={s.contentSample}>
              <h2>How to keep tomatoes healthy through a dry summer</h2>
              <p>
                Tomatoes need deep, regular watering more than frequent light watering. A thick
                layer of mulch keeps the soil cool and holds moisture for days.
              </p>
              <ul>
                <li>Water at the base, early in the morning.</li>
                <li>Pinch out side shoots on cordon varieties.</li>
              </ul>
              <blockquote>Consistency matters more than quantity.</blockquote>
            </ContentScope>
            <ContentScope lang="he" prose className={s.contentSample}>
              <h2>איך לשמור על עגבניות בריאות בקיץ יבש</h2>
              <p>
                עגבניות זקוקות להשקיה עמוקה וסדירה יותר מאשר להשקיה קלה ותכופה. שכבה עבה של חיפוי
                שומרת על קרירות האדמה ועל הלחות במשך ימים.
              </p>
              <ul>
                <li>השקו בבסיס הצמח, מוקדם בבוקר.</li>
                <li>הסירו חוטרים צדדיים בזנים מטפסים.</li>
              </ul>
              <blockquote>עקביות חשובה יותר מכמות.</blockquote>
            </ContentScope>
            <ContentScope lang="ar" prose className={s.contentSample}>
              <h2>كيف تحضّر قهوة مقطّرة في المنزل</h2>
              <p>
                ابدأ بحبوب مطحونة طحنًا متوسطًا وماء ساخن قبل الغليان بقليل. اسكب الماء ببطء وعلى
                دفعات حتى تتشبع القهوة بالتساوي.
              </p>
              <ul>
                <li>استخدم ميزانًا لقياس القهوة والماء.</li>
                <li>اترك القهوة ترتاح ثلاثين ثانية قبل السكب الثاني.</li>
              </ul>
            </ContentScope>
          </div>
        </PageSection>

        <PageSection
          id="sg-editor"
          title="Editor layout"
          description="The full-bleed layout for the draft editor: a centred reading column and a side panel that becomes a sheet on narrow screens."
        >
          <div className={s.editorFrame}>
            <EditorLayout
              panelLabel="Checks"
              panelOpen={panelOpen}
              onPanelOpenChange={setPanelOpen}
              toolbar={
                <>
                  <AutosaveStatus
                    autosave={{
                      state: "saved",
                      lastSavedAt: new Date(now - 40_000),
                      error: null,
                      retry: () => undefined,
                    }}
                  />
                  <span className={s.grow} />
                  <Button size="sm" variant="quiet" onClick={() => setPanelOpen((v) => !v)}>
                    {panelOpen ? "Hide panel" : "Show panel"}
                  </Button>
                </>
              }
              panel={
                <>
                  <PanelSection title="Checks">
                    <div className={s.stack}>
                      <StatusDot tone="success">Title length</StatusDot>
                      <StatusDot tone="warning">Keyword in first paragraph</StatusDot>
                      <StatusDot tone="danger">Meta description missing</StatusDot>
                    </div>
                  </PanelSection>
                  <PanelSection title="Comments">
                    <p className={s.note}>No comments yet.</p>
                  </PanelSection>
                </>
              }
            >
              <ContentScope lang="en" prose>
                <h1>How to keep tomatoes healthy through a dry summer</h1>
                <p>
                  Tomatoes need deep, regular watering more than frequent light watering. A thick
                  layer of mulch keeps the soil cool and holds moisture for days, which means the
                  plants spend less energy recovering from stress and more on setting fruit.
                </p>
              </ContentScope>
            </EditorLayout>
          </div>
        </PageSection>
      </div>
    </Page>
  );
}
