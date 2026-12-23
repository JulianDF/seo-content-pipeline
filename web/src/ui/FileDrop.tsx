import { type DragEvent, useRef, useState } from "react";
import { formatBytes, t } from "../i18n/t.js";
import { cx } from "./cx.js";
import s from "./FileDrop.module.css";
import { StatusDot } from "./StatusDot.js";

export type FileDropResult = {
  name: string;
  size: number;
  status: "uploading" | "done" | "error";
  message?: string;
};

export type FileDropRejection = { name: string; message: string };

export type FileDropProps = {
  accept: { mime: string[]; label: string };
  maxBytes: number;
  multiple?: boolean;
  onFiles: (files: File[]) => void;
  onReject?: (errors: FileDropRejection[]) => void;
  results?: FileDropResult[];
  disabled?: boolean;
  className?: string;
};

function matchesMime(file: File, patterns: string[]): boolean {
  return patterns.some((p) =>
    p.endsWith("/*") ? file.type.startsWith(p.slice(0, -1)) : file.type === p,
  );
}

const statusLabel = {
  uploading: () => t("file.uploading"),
  done: () => t("file.uploaded"),
  error: () => t("file.failed"),
} as const;
const statusTone = { uploading: "accent", done: "success", error: "danger" } as const;

/** Click or drag to add files. Validates type and size in the browser before calling onFiles. */
export function FileDrop({
  accept,
  maxBytes,
  multiple = false,
  onFiles,
  onReject,
  results = [],
  disabled = false,
  className,
}: FileDropProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [rejected, setRejected] = useState<FileDropRejection[]>([]);

  function handle(list: FileList | null) {
    if (!list || disabled) return;
    const picked = multiple ? Array.from(list) : Array.from(list).slice(0, 1);
    const valid: File[] = [];
    const errors: FileDropRejection[] = [];
    for (const file of picked) {
      if (!matchesMime(file, accept.mime)) {
        errors.push({ name: file.name, message: t("file.wrongType", { name: file.name }) });
      } else if (file.size > maxBytes) {
        errors.push({
          name: file.name,
          message: t("file.tooLarge", { name: file.name, size: formatBytes(maxBytes) }),
        });
      } else {
        valid.push(file);
      }
    }
    setRejected(errors);
    if (errors.length > 0) onReject?.(errors);
    if (valid.length > 0) onFiles(valid);
  }

  function onDrag(e: DragEvent<HTMLDivElement>) {
    if (disabled) return;
    e.preventDefault();
    setDragging(true);
  }
  function onDragLeave(e: DragEvent<HTMLDivElement>) {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setDragging(false);
  }
  function onDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragging(false);
    handle(e.dataTransfer.files);
  }

  const marker = "\u0001";
  const [before = "", after = ""] = t("file.drop", { browse: marker }).split(marker);
  const announcement = [
    ...rejected.map((r) => r.message),
    ...results.map((r) =>
      t("file.announce", { name: r.name, status: r.message ?? statusLabel[r.status]() }),
    ),
  ].join(". ");

  return (
    <div className={cx(s.root, className)}>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: drop target only; the button inside is the keyboard path */}
      <div
        className={cx(s.zone, dragging && s.dragging, disabled && s.disabled)}
        onDragEnter={onDrag}
        onDragOver={onDrag}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
      >
        <p className={s.prompt}>
          {before}
          <button
            type="button"
            className={s.browse}
            disabled={disabled}
            onClick={() => inputRef.current?.click()}
          >
            {t("file.browse")}
          </button>
          {after}
        </p>
        <p className={s.limits}>
          {t("file.limits", { types: accept.label, size: formatBytes(maxBytes) })}
        </p>
        <input
          ref={inputRef}
          className="visually-hidden"
          type="file"
          tabIndex={-1}
          aria-hidden="true"
          accept={accept.mime.join(",")}
          multiple={multiple}
          disabled={disabled}
          onChange={(e) => {
            handle(e.target.files);
            e.target.value = "";
          }}
        />
      </div>
      {(rejected.length > 0 || results.length > 0) && (
        // biome-ignore lint/a11y/noRedundantRoles: keeps list semantics when list-style is removed
        <ul className={s.results} role="list" aria-label={t("file.results")}>
          {rejected.map((r) => (
            <li key={`rej-${r.name}`} className={s.result}>
              <span className={s.name}>{r.name}</span>
              <StatusDot tone="danger">{t("file.failed")}</StatusDot>
              <span className={s.message}>{r.message}</span>
            </li>
          ))}
          {results.map((r) => (
            <li key={`res-${r.name}`} className={s.result}>
              <span className={s.name}>{r.name}</span>
              <span className={s.size}>{formatBytes(r.size)}</span>
              <StatusDot tone={statusTone[r.status]} pulse={r.status === "uploading"}>
                {statusLabel[r.status]()}
              </StatusDot>
              {r.message && <span className={s.message}>{r.message}</span>}
            </li>
          ))}
        </ul>
      )}
      <p className="visually-hidden" aria-live="polite">
        {announcement}
      </p>
    </div>
  );
}
