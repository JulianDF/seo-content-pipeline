import { Bold, Grid2x2, Rows3 } from "lucide-react";
import { type ReactNode, useState } from "react";
import { PageSection } from "../../../shell/Page.js";
import { Button } from "../../../ui/Button.js";
import { ChipGroup } from "../../../ui/ChipGroup.js";
import { Dialog } from "../../../ui/Dialog.js";
import { Field } from "../../../ui/Field.js";
import { IconButton } from "../../../ui/IconButton.js";
import { Table } from "../../../ui/Table.js";
import { TextInput } from "../../../ui/TextInput.js";
import { ToggleButton, ToggleGroup } from "../../../ui/ToggleGroup.js";
import s from "./ControlsSection.module.css";

type Row = { id: string; title: string; clicks: number; impressions: number; position: string };
const ROWS: Row[] = [
  { id: "r1", title: "Pour-over coffee at home", clicks: 412, impressions: 9_870, position: "6.2" },
  { id: "r2", title: "Choosing a grinder", clicks: 238, impressions: 7_410, position: "8.9" },
  {
    id: "r3",
    title: "Cold brew without bitterness",
    clicks: 96,
    impressions: 3_020,
    position: "11.4",
  },
];

const REASONS = [
  { value: "relevant", label: "Not relevant" },
  { value: "covered", label: "Already covered" },
  { value: "strict", label: "Too strict" },
] as const;

function Specimen({ caption, children }: { caption: string; children: ReactNode }) {
  return (
    <div className={s.specimen}>
      <span className={s.caption}>{caption}</span>
      {children}
    </div>
  );
}

/** Controls added with the Published and Settings follow-up. */
export function ControlsSection() {
  const [period, setPeriod] = useState("28");
  const [view, setView] = useState<"grid" | "list">("grid");
  const [bold, setBold] = useState(false);
  const [reason, setReason] = useState<(typeof REASONS)[number]["value"] | null>("covered");
  const [dialog, setDialog] = useState(false);
  const [dialogPlain, setDialogPlain] = useState(false);

  return (
    <PageSection
      id="sg-controls"
      title="Toggles, chips and responsive tables"
      description="Pressed state is always aria-pressed plus a visible change, never colour alone."
    >
      <div className={s.specimens}>
        <Specimen caption="ToggleGroup: one pressed option, one tab stop, arrow keys move focus">
          <ToggleGroup
            label="Period"
            value={period}
            onValueChange={setPeriod}
            options={[
              { value: "28", label: "28 days" },
              { value: "90", label: "90 days" },
              { value: "365", label: "Year", disabled: true },
            ]}
          />
        </Specimen>
        <Specimen caption="ToggleButton: on or off">
          <div className={s.row}>
            <ToggleButton pressed={bold} onClick={() => setBold((v) => !v)} icon={<Bold />}>
              Bold
            </ToggleButton>
            <ToggleButton pressed size="sm">
              Pressed (small)
            </ToggleButton>
          </div>
        </Specimen>
        <Specimen caption="IconButton with pressed">
          <div className={s.row}>
            <IconButton
              label="Grid view"
              icon={<Grid2x2 />}
              pressed={view === "grid"}
              onClick={() => setView("grid")}
            />
            <IconButton
              label="List view"
              icon={<Rows3 />}
              pressed={view === "list"}
              onClick={() => setView("list")}
            />
          </div>
        </Specimen>
        <Specimen caption="Button, link variant: an action that reads as a link">
          <p>
            Clicks fell this month.{" "}
            <Button variant="link" onClick={() => undefined}>
              Refresh this article
            </Button>{" "}
            or leave it.
          </p>
        </Specimen>
        <Specimen caption="ChipGroup: single choice, radio keys, optional clear by pressing again">
          <ChipGroup
            label="Reason for rejecting"
            chips={REASONS}
            value={reason}
            onValueChange={setReason}
          />
        </Specimen>
        <Specimen caption="Dialog: focuses the first field by default, or opt out">
          <div className={s.row}>
            <Button onClick={() => setDialog(true)}>Form dialog (first field focused)</Button>
            <Button onClick={() => setDialogPlain(true)}>Same, autoFocusField off</Button>
          </div>
        </Specimen>
        <Specimen caption="list-reset: a class for a list shown as plain blocks">
          <ul className="list-reset">
            <li>First plain item</li>
            <li>Second plain item</li>
          </ul>
        </Specimen>
        <Specimen caption="Table, column priority: resize the window or this column. Low columns move into a row detail under 44rem of table width.">
          <div className={s.narrow}>
            <Table<Row>
              caption="Posts, narrow"
              hideCaption
              density="compact"
              columns={[
                { key: "t", header: "Post", cell: (r) => r.title, width: "wide" },
                { key: "c", header: "Clicks", cell: (r) => r.clicks, numeric: true },
                {
                  key: "i",
                  header: "Impressions",
                  cell: (r) => r.impressions.toLocaleString("en"),
                  numeric: true,
                  priority: "low",
                },
                {
                  key: "p",
                  header: "Position",
                  cell: (r) => r.position,
                  numeric: true,
                  priority: "low",
                },
              ]}
              rows={ROWS}
              getRowId={(r) => r.id}
              getRowLabel={(r) => r.title}
            />
          </div>
          <Table<Row>
            caption="Posts, wide"
            hideCaption
            density="compact"
            columns={[
              { key: "t", header: "Post", cell: (r) => r.title, width: "wide" },
              { key: "c", header: "Clicks", cell: (r) => r.clicks, numeric: true },
              {
                key: "i",
                header: "Impressions",
                cell: (r) => r.impressions.toLocaleString("en"),
                numeric: true,
                priority: "low",
              },
              {
                key: "p",
                header: "Position",
                cell: (r) => r.position,
                numeric: true,
                priority: "low",
              },
            ]}
            rows={ROWS}
            getRowId={(r) => r.id}
            getRowLabel={(r) => r.title}
          />
        </Specimen>
      </div>

      <Dialog
        open={dialog}
        onOpenChange={setDialog}
        title="Name the experiment"
        footer={<Button onClick={() => setDialog(false)}>Close</Button>}
      >
        <Field label="Name">
          <TextInput />
        </Field>
      </Dialog>
      <Dialog
        open={dialogPlain}
        onOpenChange={setDialogPlain}
        title="Name the experiment"
        autoFocusField={false}
        footer={<Button onClick={() => setDialogPlain(false)}>Close</Button>}
      >
        <Field label="Name">
          <TextInput />
        </Field>
      </Dialog>
    </PageSection>
  );
}
