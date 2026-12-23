import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../../api/client.js";
import { qk } from "../../api/keys.js";
import { formatBytes, t } from "../../i18n/t.js";
import { Button } from "../../ui/Button.js";
import { Dialog } from "../../ui/Dialog.js";
import { FileDrop, type FileDropResult } from "../../ui/FileDrop.js";
import { describeError } from "../settings/common.js";
import s from "./images.module.css";
import { uploadResultsSchema } from "./schemas.js";

export const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

export function UploadDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [results, setResults] = useState<FileDropResult[]>([]);
  const [busy, setBusy] = useState(false);

  async function upload(files: File[]) {
    setBusy(true);
    setResults(files.map((f) => ({ name: f.name, size: f.size, status: "uploading" })));
    for (const file of files) {
      let next: Pick<FileDropResult, "status" | "message">;
      try {
        const res = await api.upload("/api/images", file, uploadResultsSchema);
        const r = res.results[0];
        if (!r) next = { status: "error", message: t("images.upload.noResult") };
        else if (!r.ok)
          next = { status: "error", message: r.error?.message ?? t("images.upload.failed") };
        else if (r.duplicate) next = { status: "done", message: t("images.upload.duplicate") };
        else next = { status: "done" };
      } catch (err) {
        next = { status: "error", message: describeError(err) };
      }
      setResults((cur) => cur.map((x) => (x.name === file.name ? { ...x, ...next } : x)));
    }
    setBusy(false);
    void qc.invalidateQueries({ queryKey: qk.images.all() });
  }

  function close() {
    setResults([]);
    onClose();
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) close();
      }}
      title={t("images.upload.title")}
      description={t("images.upload.description", { size: formatBytes(MAX_IMAGE_BYTES) })}
      busy={busy}
      footer={
        <Button variant="primary" onClick={close} disabled={busy}>
          {t("images.upload.done")}
        </Button>
      }
    >
      <div className={s.stack}>
        <FileDrop
          multiple
          disabled={busy}
          accept={{
            mime: ["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"],
            label: t("images.upload.types"),
          }}
          maxBytes={MAX_IMAGE_BYTES}
          onFiles={(f) => void upload(f)}
          results={results}
        />
        <p className={s.rowSub}>{t("images.upload.note")}</p>
      </div>
    </Dialog>
  );
}
