import { FileText, Loader2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { commands } from "@/bindings";
import { formatBytes } from "@/lib/format";
import type { Attachment } from "@/lib/types";
import { cn, errorMessage } from "@/lib/utils";
import { useApp } from "@/state/app";

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const previews = new Map<string, Promise<string>>();

/** An image's thumbnail, loaded once per attachment (and only once `enabled`). */
export function usePreview(attachment: Attachment, enabled = true): string | null {
  const [url, setUrl] = useState<string | null>(null);
  const isImage = IMAGE_TYPES.has(attachment.mime);
  useEffect(() => {
    if (!isImage || !enabled) return;
    let live = true;
    let pending = previews.get(attachment.id);
    if (!pending) {
      pending = commands.attachmentPreview(attachment.id);
      previews.set(attachment.id, pending);
      pending.catch(() => previews.delete(attachment.id));
    }
    pending.then(
      (u) => live && setUrl(u),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [attachment.id, isImage, enabled]);
  return url;
}

function open(attachment: Attachment) {
  commands.openAttachment(attachment.id).catch((e) => useApp.getState().setError(errorMessage(e)));
}

/** The files on a sent message: images as thumbnails, other files as chips. Click opens them. */
export function MessageAttachments({ attachments }: { attachments: Attachment[] }) {
  if (attachments.length === 0) return null;
  return (
    <ul className="mt-1.5 flex flex-wrap gap-2" aria-label="Attachments">
      {attachments.map((a) => (
        <li key={a.id}>
          <AttachmentTile attachment={a} onClick={() => open(a)} />
        </li>
      ))}
    </ul>
  );
}

function AttachmentTile({ attachment, onClick }: { attachment: Attachment; onClick: () => void }) {
  const preview = usePreview(attachment);
  if (preview) {
    return (
      <button
        type="button"
        onClick={onClick}
        title={`Open ${attachment.name}`}
        className="block overflow-hidden rounded-lg border border-border hover:opacity-90"
      >
        <img src={preview} alt={attachment.name} className="max-h-48 max-w-72 object-contain" />
      </button>
    );
  }
  return (
    <button
      type="button"
      onClick={onClick}
      title={`Open ${attachment.name}`}
      className="flex max-w-72 items-center gap-2 rounded-lg border border-border px-2.5 py-1.5 text-left hover:bg-hover"
    >
      <FileText className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0">
        <span className="block truncate text-[13px] font-medium">{attachment.name}</span>
        <span className="block text-[11px] text-muted-foreground">{formatBytes(attachment.size)}</span>
      </span>
    </button>
  );
}

/** A file in the composer: still uploading, or ready to send. */
export type DraftFile =
  | { key: string; status: "staging"; name: string }
  | { key: string; status: "ready"; attachment: Attachment };

export function DraftAttachments({
  files,
  onRemove,
}: {
  files: DraftFile[];
  onRemove: (key: string) => void;
}) {
  if (files.length === 0) return null;
  return (
    <ul className="flex flex-wrap gap-1.5 px-1 pb-2" aria-label="Files to send">
      {files.map((file) => {
        const name = file.status === "ready" ? file.attachment.name : file.name;
        return (
          <li
            key={file.key}
            className={cn(
              "flex max-w-60 items-center gap-1.5 rounded-md border border-border bg-muted/50 py-1 pr-1 pl-2 text-[12px]",
              file.status === "staging" && "text-muted-foreground",
            )}
          >
            {file.status === "staging" ? (
              <Loader2 className="size-3.5 shrink-0 animate-spin" aria-label="Adding" />
            ) : (
              <DraftThumb attachment={file.attachment} />
            )}
            <span className="truncate">{name}</span>
            <button
              type="button"
              onClick={() => onRemove(file.key)}
              className="rounded p-0.5 text-muted-foreground hover:bg-hover hover:text-foreground"
              title={`Remove ${name}`}
            >
              <X className="size-3" />
              <span className="sr-only">Remove {name}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function DraftThumb({ attachment }: { attachment: Attachment }) {
  const preview = usePreview(attachment);
  if (preview) return <img src={preview} alt="" className="size-5 shrink-0 rounded object-cover" />;
  return <FileText className="size-3.5 shrink-0 text-muted-foreground" />;
}

/** A file's bytes as base64, for `stage_attachment`. */
export function readAsBase64(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result ?? "");
      resolve(result.slice(result.indexOf(",") + 1));
    };
    reader.onerror = () => reject(reader.error ?? new Error("The file could not be read."));
    reader.readAsDataURL(file);
  });
}
