import { Copy, Download, MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Button } from "../../../ui/Button.js";
import { Checkbox } from "../../../ui/Checkbox.js";
import { Field, Fieldset } from "../../../ui/Field.js";
import { IconButton } from "../../../ui/IconButton.js";
import { Link } from "../../../ui/Link.js";
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "../../../ui/Menu.js";
import { Popover, PopoverContent, PopoverTrigger } from "../../../ui/Popover.js";
import { RadioGroup } from "../../../ui/RadioGroup.js";
import { Select } from "../../../ui/Select.js";
import { Switch } from "../../../ui/Switch.js";
import { Tab, TabList, TabPanel, Tabs } from "../../../ui/Tabs.js";
import { CharCount, Textarea } from "../../../ui/Textarea.js";
import { TextInput } from "../../../ui/TextInput.js";
import { Tooltip, TooltipProvider } from "../../../ui/Tooltip.js";
import s from "./FormsSection.module.css";

function Specimen({ caption, children }: { caption: string; children: ReactNode }) {
  return (
    <div className={s.specimen}>
      <span className={s.caption}>{caption}</span>
      {children}
    </div>
  );
}

export function FormsSection() {
  const [text, setText] = useState("A short brief for the draft.");
  const [radio, setRadio] = useState("weekly");
  const [view, setView] = useState("list");
  const [all, setAll] = useState(false);
  const [parts, setParts] = useState([true, false]);
  const partsAll = parts.every(Boolean);
  const partsSome = parts.some(Boolean);

  return (
    <TooltipProvider>
      <section aria-labelledby="forms-title" className={s.section}>
        <h2 id="forms-title" className={s.title}>
          Forms and overlays
        </h2>

        <div className={s.group}>
          <h3>Textarea</h3>
          <div className={s.grid}>
            <Specimen caption="Grows between 3 and 8 rows, with count">
              <Field
                label="Brief"
                help="Grows as you type."
                aside={<CharCount count={text.length} max={120} />}
              >
                <Textarea
                  minRows={3}
                  maxRows={8}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                />
              </Field>
            </Specimen>
            <Specimen caption="Mono">
              <Field label="Prompt">
                <Textarea mono defaultValue={'{\n  "tone": "calm"\n}'} />
              </Field>
            </Specimen>
            <Specimen caption="Invalid">
              <Field label="Summary" error="Add at least one sentence.">
                <Textarea defaultValue="" placeholder="Write a summary" />
              </Field>
            </Specimen>
            <Specimen caption="Disabled">
              <Field label="Locked notes">
                <Textarea disabled defaultValue="Not editable." />
              </Field>
            </Specimen>
          </div>
        </div>

        <div className={s.group}>
          <h3>Select</h3>
          <div className={s.grid}>
            <Specimen caption="Medium">
              <Field label="Language" help="Used for the draft.">
                <Select defaultValue="en">
                  <option value="en">English</option>
                  <option value="he">Hebrew</option>
                  <option value="ar">Arabic</option>
                </Select>
              </Field>
            </Specimen>
            <Specimen caption="Small">
              <Field label="Sort">
                <Select size="sm" defaultValue="new">
                  <option value="new">Newest</option>
                  <option value="old">Oldest</option>
                </Select>
              </Field>
            </Specimen>
            <Specimen caption="Invalid">
              <Field label="Category" error="Choose a category.">
                <Select defaultValue="">
                  <option value="" disabled>
                    Choose
                  </option>
                  <option value="a">Guides</option>
                </Select>
              </Field>
            </Specimen>
            <Specimen caption="Disabled">
              <Field label="Provider">
                <Select disabled defaultValue="a">
                  <option value="a">Anthropic</option>
                </Select>
              </Field>
            </Specimen>
          </div>
        </div>

        <div className={s.group}>
          <h3>Checkbox</h3>
          <div className={s.grid}>
            <Specimen caption="Unchecked, checked, disabled">
              <div className={s.stack}>
                <Checkbox>Include images</Checkbox>
                <Checkbox defaultChecked description="Adds a short summary at the top.">
                  Add summary
                </Checkbox>
                <Checkbox disabled>Unavailable</Checkbox>
                <Checkbox disabled defaultChecked>
                  Unavailable and on
                </Checkbox>
              </div>
            </Specimen>
            <Specimen caption="Indeterminate in a fieldset">
              <Fieldset legend="Sections" help="The first box shows the mixed state.">
                <Checkbox
                  checked={partsAll}
                  indeterminate={partsSome && !partsAll}
                  onChange={(e) => setParts([e.target.checked, e.target.checked])}
                >
                  All sections
                </Checkbox>
                <Checkbox
                  checked={parts[0] ?? false}
                  onChange={(e) => setParts([e.target.checked, parts[1] ?? false])}
                >
                  Introduction
                </Checkbox>
                <Checkbox
                  checked={parts[1] ?? false}
                  onChange={(e) => setParts([parts[0] ?? false, e.target.checked])}
                >
                  Conclusion
                </Checkbox>
              </Fieldset>
            </Specimen>
            <Specimen caption="Invalid">
              <Fieldset legend="Terms" error="Accept to continue.">
                <Checkbox aria-invalid="true">I have read the notes</Checkbox>
              </Fieldset>
            </Specimen>
          </div>
        </div>

        <div className={s.group}>
          <h3>Switch</h3>
          <div className={s.grid}>
            <Specimen caption="Off, on, disabled">
              <div className={s.stack}>
                <Switch checked={all} onChange={(e) => setAll(e.target.checked)}>
                  Publish automatically
                </Switch>
                <Switch defaultChecked description="Sends a weekly digest by email.">
                  Weekly digest
                </Switch>
                <Switch disabled>Locked setting</Switch>
                <Switch disabled defaultChecked>
                  Locked and on
                </Switch>
              </div>
            </Specimen>
          </div>
        </div>

        <div className={s.group}>
          <h3>Radio group</h3>
          <div className={s.grid}>
            <Specimen caption="Vertical, with descriptions">
              <RadioGroup
                name="cadence"
                legend="Research cadence"
                value={radio}
                onChange={setRadio}
                options={[
                  { value: "weekly", label: "Weekly", description: "Fresh data, more cost." },
                  { value: "biweekly", label: "Every two weeks" },
                  { value: "manual", label: "Manual", disabled: true },
                ]}
              />
            </Specimen>
            <Specimen caption="Horizontal">
              <RadioGroup
                name="density"
                legend="Density"
                orientation="horizontal"
                defaultValue="md"
                options={[
                  { value: "sm", label: "Compact" },
                  { value: "md", label: "Comfortable" },
                ]}
              />
            </Specimen>
            <Specimen caption="Invalid">
              <RadioGroup
                name="mode"
                legend="Mode"
                error="Pick one."
                options={[
                  { value: "a", label: "Draft" },
                  { value: "b", label: "Publish" },
                ]}
              />
            </Specimen>
            <Specimen caption="Disabled">
              <RadioGroup
                name="locked"
                legend="Locked"
                disabled
                defaultValue="a"
                options={[
                  { value: "a", label: "One" },
                  { value: "b", label: "Two" },
                ]}
              />
            </Specimen>
          </div>
        </div>

        <div className={s.group}>
          <h3>Tabs</h3>
          <div className={s.grid}>
            <Specimen caption="Underline, with counts">
              <Tabs defaultValue="drafts">
                <TabList aria-label="Articles">
                  <Tab value="drafts" count={4}>
                    Drafts
                  </Tab>
                  <Tab value="ready" count={12}>
                    Ready
                  </Tab>
                  <Tab value="done" disabled>
                    Archived
                  </Tab>
                </TabList>
                <TabPanel value="drafts">
                  <p className={s.panelText}>Four drafts waiting for review.</p>
                </TabPanel>
                <TabPanel value="ready">
                  <p className={s.panelText}>Twelve articles ready to publish.</p>
                </TabPanel>
              </Tabs>
            </Specimen>
            <Specimen caption="Segmented">
              <Tabs variant="segmented" value={view} onValueChange={setView}>
                <TabList aria-label="View">
                  <Tab value="list">List</Tab>
                  <Tab value="board">Board</Tab>
                  <Tab value="calendar">Calendar</Tab>
                </TabList>
              </Tabs>
              <span className={s.panelText}>Selected: {view}</span>
            </Specimen>
          </div>
        </div>

        <div className={s.group}>
          <h3>Menu</h3>
          <div className={s.grid}>
            <Specimen caption="Icons, shortcut, danger, radio items">
              <div className={s.row}>
                <Menu>
                  <MenuTrigger>
                    <Button iconEnd={<MoreHorizontal />}>Actions</Button>
                  </MenuTrigger>
                  <MenuContent>
                    <MenuLabel>Article</MenuLabel>
                    <MenuItem icon={<Pencil />} shortcut="E">
                      Edit
                    </MenuItem>
                    <MenuItem icon={<Copy />}>Duplicate</MenuItem>
                    <MenuItem icon={<Download />} disabled>
                      Export
                    </MenuItem>
                    <MenuSeparator />
                    <MenuLabel>Sort by</MenuLabel>
                    <MenuRadioGroup value="date">
                      <MenuRadioItem value="date">Date</MenuRadioItem>
                      <MenuRadioItem value="title">Title</MenuRadioItem>
                    </MenuRadioGroup>
                    <MenuSeparator />
                    <MenuItem icon={<Trash2 />} danger>
                      Delete
                    </MenuItem>
                  </MenuContent>
                </Menu>
                <Menu>
                  <MenuTrigger>
                    <IconButton label="More options" icon={<MoreHorizontal />} />
                  </MenuTrigger>
                  <MenuContent align="end">
                    <MenuItem>Rename</MenuItem>
                    <MenuItem>Move</MenuItem>
                  </MenuContent>
                </Menu>
              </div>
            </Specimen>
          </div>
        </div>

        <div className={s.group}>
          <h3>Popover</h3>
          <div className={s.grid}>
            <Specimen caption="With title and form">
              <div className={s.row}>
                <Popover>
                  <PopoverTrigger>
                    <Button>Rename</Button>
                  </PopoverTrigger>
                  <PopoverContent title="Rename article">
                    <div className={s.stack}>
                      <Field label="Title">
                        <TextInput defaultValue="Untitled" />
                      </Field>
                      <Button variant="primary">Save</Button>
                    </div>
                  </PopoverContent>
                </Popover>
              </div>
            </Specimen>
          </div>
        </div>

        <div className={s.group}>
          <h3>Tooltip</h3>
          <div className={s.grid}>
            <Specimen caption="Hover or focus">
              <div className={s.row}>
                <Tooltip content="Copy link">
                  <IconButton label="Copy link" title="" icon={<Copy />} />
                </Tooltip>
                <Tooltip content="Shown below" side="bottom">
                  <Button>Hover me</Button>
                </Tooltip>
              </div>
            </Specimen>
          </div>
        </div>

        <div className={s.group}>
          <h3>Link</h3>
          <div className={s.grid}>
            <Specimen caption="Internal">
              <Link to="/styleguide">Back to the styleguide</Link>
            </Specimen>
            <Specimen caption="Quiet">
              <Link to="/styleguide" variant="quiet">
                Quiet link
              </Link>
            </Specimen>
            <Specimen caption="External">
              <Link to="https://example.com" external>
                Example site
              </Link>
            </Specimen>
          </div>
        </div>
      </section>
    </TooltipProvider>
  );
}
