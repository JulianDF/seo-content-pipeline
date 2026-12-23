import type { Command } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import {
  Bold,
  ImageIcon,
  Italic,
  Link2,
  List,
  ListOrdered,
  Minus,
  Quote,
  Redo2,
  Table,
  Undo2,
} from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { t } from "../../../i18n/t.js";
import { Button } from "../../../ui/Button.js";
import { Field } from "../../../ui/Field.js";
import { IconButton } from "../../../ui/IconButton.js";
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "../../../ui/Menu.js";
import { Popover, PopoverContent, PopoverTrigger } from "../../../ui/Popover.js";
import { Select } from "../../../ui/Select.js";
import { TextInput } from "../../../ui/TextInput.js";
import {
  blockKind,
  cmd,
  inBlockquote,
  inTable,
  linkAt,
  listKind,
  markActive,
  selectedImage,
} from "./commands.js";
import s from "./editor.module.css";
import { isSafeLinkHref, schema } from "./schema.js";

export type ToolbarProps = {
  view: EditorView | null;
  /** Bumped by the editor on every transaction so the toolbar re-reads the state. */
  tick: number;
  linkOpen: boolean;
  onLinkOpenChange: (open: boolean) => void;
};

const SHORT = navigator.platform.toLowerCase().includes("mac") ? "⌘" : "Ctrl+";

/** Formatting toolbar for the article body. One tab stop; arrow keys move between tools. */
export function Toolbar({ view, tick, linkOpen, onLinkOpenChange }: ToolbarProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [focusIndex, setFocusIndex] = useState(0);
  const [href, setHref] = useState("");
  const [hrefError, setHrefError] = useState<string | null>(null);
  const [altOpen, setAltOpen] = useState(false);
  const [alt, setAlt] = useState("");
  void tick;

  const state = view?.state;
  const run = (c: Command) => {
    if (!view) return;
    c(view.state, view.dispatch, view);
    view.focus();
  };
  const can = (c: Command) => (state ? c(state) : false);

  const kind = state ? blockKind(state) : "paragraph";
  const list = state ? listKind(state) : null;
  const image = state ? selectedImage(state) : null;
  const currentLink = state ? linkAt(state) : null;
  const table = state ? inTable(state) : false;

  const currentHref = currentLink ?? "";
  useEffect(() => {
    if (linkOpen) {
      setHref(currentHref);
      setHrefError(null);
    }
  }, [linkOpen, currentHref]);

  // Roving tab index over the toolbar's controls.
  const controls = () =>
    Array.from(ref.current?.querySelectorAll<HTMLElement>("[data-tool]:not(:disabled)") ?? []);
  useEffect(() => {
    controls().forEach((el, i) => {
      el.tabIndex = i === focusIndex ? 0 : -1;
    });
  });
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const items = controls();
    const at = items.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    const rtl = getComputedStyle(e.currentTarget).direction === "rtl";
    const fwd = rtl ? "ArrowLeft" : "ArrowRight";
    const back = rtl ? "ArrowRight" : "ArrowLeft";
    let next = at;
    if (e.key === fwd) next = (at + 1) % items.length;
    else if (e.key === back) next = (at - 1 + items.length) % items.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = items.length - 1;
    else return;
    e.preventDefault();
    setFocusIndex(next);
    items[next]?.focus();
  };

  const applyLink = () => {
    const value = href.trim();
    if (value !== "" && !isSafeLinkHref(value)) {
      setHrefError(t("draft.toolbar.linkInvalid"));
      return;
    }
    run(cmd.setLink(value === "" ? null : value));
    onLinkOpenChange(false);
  };

  const disabled = !view?.editable;

  return (
    <div
      ref={ref}
      role="toolbar"
      aria-label={t("draft.toolbar.label")}
      className={s.toolbar}
      onKeyDown={onKeyDown}
    >
      <Select
        size="sm"
        data-tool=""
        aria-label={t("draft.toolbar.blockType")}
        value={kind === "other" ? "" : kind}
        disabled={disabled}
        onChange={(e) => {
          const v = e.target.value;
          if (v === "paragraph") run(cmd.paragraph);
          else if (v === "h2" || v === "h3" || v === "h4")
            run(cmd.heading(Number(v[1]) as 2 | 3 | 4));
        }}
        className={s.blockSelect}
      >
        {kind === "other" && <option value="">{t("draft.toolbar.mixed")}</option>}
        <option value="paragraph">{t("draft.toolbar.paragraph")}</option>
        <option value="h2">{t("draft.toolbar.h2")}</option>
        <option value="h3">{t("draft.toolbar.h3")}</option>
        <option value="h4">{t("draft.toolbar.h4")}</option>
      </Select>
      <span className={s.sep} aria-hidden="true" />
      <IconButton
        data-tool=""
        size="sm"
        label={`${t("draft.toolbar.bold")} (${SHORT}B)`}
        icon={<Bold />}
        aria-pressed={state && schema.marks.strong ? markActive(state, schema.marks.strong) : false}
        disabled={disabled}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => run(cmd.bold)}
      />
      <IconButton
        data-tool=""
        size="sm"
        label={`${t("draft.toolbar.italic")} (${SHORT}I)`}
        icon={<Italic />}
        aria-pressed={state && schema.marks.em ? markActive(state, schema.marks.em) : false}
        disabled={disabled}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => run(cmd.italic)}
      />
      <Popover open={linkOpen} onOpenChange={onLinkOpenChange}>
        <PopoverTrigger>
          <IconButton
            data-tool=""
            size="sm"
            label={`${t("draft.toolbar.link")} (${SHORT}K)`}
            icon={<Link2 />}
            aria-pressed={Boolean(currentLink)}
            disabled={disabled || (state?.selection.empty && !currentLink)}
          />
        </PopoverTrigger>
        <PopoverContent title={t("draft.toolbar.linkTitle")} className={s.popover}>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              applyLink();
            }}
            className={s.popoverForm}
          >
            <Field label={t("draft.toolbar.linkUrl")} error={hrefError ?? undefined}>
              <TextInput
                size="sm"
                mono
                value={href}
                placeholder="https://"
                onChange={(e) => setHref(e.target.value)}
                autoFocus
              />
            </Field>
            <div className={s.popoverActions}>
              {currentLink && (
                <Button
                  size="sm"
                  variant="quiet"
                  onClick={() => {
                    run(cmd.setLink(null));
                    onLinkOpenChange(false);
                  }}
                >
                  {t("draft.toolbar.linkRemove")}
                </Button>
              )}
              <Button size="sm" variant="primary" type="submit">
                {t("draft.toolbar.linkApply")}
              </Button>
            </div>
          </form>
        </PopoverContent>
      </Popover>
      <span className={s.sep} aria-hidden="true" />
      <IconButton
        data-tool=""
        size="sm"
        label={t("draft.toolbar.bulletList")}
        icon={<List />}
        aria-pressed={list === "bullet"}
        disabled={disabled}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => run(list === "bullet" ? cmd.liftList : cmd.bulletList)}
      />
      <IconButton
        data-tool=""
        size="sm"
        label={t("draft.toolbar.orderedList")}
        icon={<ListOrdered />}
        aria-pressed={list === "ordered"}
        disabled={disabled}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => run(list === "ordered" ? cmd.liftList : cmd.orderedList)}
      />
      <IconButton
        data-tool=""
        size="sm"
        label={t("draft.toolbar.quote")}
        icon={<Quote />}
        aria-pressed={state ? inBlockquote(state) : false}
        disabled={disabled}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => run(state && inBlockquote(state) ? cmd.lift : cmd.blockquote)}
      />
      <Menu>
        <MenuTrigger>
          <IconButton
            data-tool=""
            size="sm"
            label={t("draft.toolbar.table")}
            icon={<Table />}
            aria-pressed={table}
            disabled={disabled}
          />
        </MenuTrigger>
        <MenuContent>
          <MenuItem disabled={table} onSelect={() => run(cmd.insertTable)}>
            {t("draft.toolbar.tableInsert")}
          </MenuItem>
          <MenuSeparator />
          <MenuItem disabled={!can(cmd.addRow)} onSelect={() => run(cmd.addRow)}>
            {t("draft.toolbar.tableAddRow")}
          </MenuItem>
          <MenuItem disabled={!can(cmd.addColumn)} onSelect={() => run(cmd.addColumn)}>
            {t("draft.toolbar.tableAddColumn")}
          </MenuItem>
          <MenuItem disabled={!can(cmd.deleteRow)} onSelect={() => run(cmd.deleteRow)}>
            {t("draft.toolbar.tableDeleteRow")}
          </MenuItem>
          <MenuItem disabled={!can(cmd.deleteColumn)} onSelect={() => run(cmd.deleteColumn)}>
            {t("draft.toolbar.tableDeleteColumn")}
          </MenuItem>
          <MenuItem danger disabled={!can(cmd.deleteTable)} onSelect={() => run(cmd.deleteTable)}>
            {t("draft.toolbar.tableDelete")}
          </MenuItem>
        </MenuContent>
      </Menu>
      <IconButton
        data-tool=""
        size="sm"
        label={t("draft.toolbar.rule")}
        icon={<Minus />}
        disabled={disabled}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => run(cmd.horizontalRule)}
      />
      <Popover
        open={altOpen}
        onOpenChange={(o) => {
          setAltOpen(o);
          if (o && image) setAlt(image.alt);
        }}
      >
        <PopoverTrigger>
          <IconButton
            data-tool=""
            size="sm"
            label={t("draft.toolbar.imageAlt")}
            icon={<ImageIcon />}
            disabled={disabled || !image}
          />
        </PopoverTrigger>
        <PopoverContent title={t("draft.toolbar.imageAltTitle")} className={s.popover}>
          <form
            className={s.popoverForm}
            onSubmit={(e) => {
              e.preventDefault();
              if (image) run(cmd.setImageAlt(image.pos, alt.trim()));
              setAltOpen(false);
            }}
          >
            <Field label={t("draft.toolbar.imageAltLabel")} help={t("draft.toolbar.imageAltHelp")}>
              <TextInput size="sm" value={alt} onChange={(e) => setAlt(e.target.value)} autoFocus />
            </Field>
            <div className={s.popoverActions}>
              <Button size="sm" variant="primary" type="submit">
                {t("draft.toolbar.linkApply")}
              </Button>
            </div>
          </form>
        </PopoverContent>
      </Popover>
      <span className={s.sep} aria-hidden="true" />
      <IconButton
        data-tool=""
        size="sm"
        label={`${t("draft.toolbar.undo")} (${SHORT}Z)`}
        icon={<Undo2 />}
        disabled={disabled || !can(cmd.undo)}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => run(cmd.undo)}
      />
      <IconButton
        data-tool=""
        size="sm"
        label={t("draft.toolbar.redo")}
        icon={<Redo2 />}
        disabled={disabled || !can(cmd.redo)}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => run(cmd.redo)}
      />
    </div>
  );
}
