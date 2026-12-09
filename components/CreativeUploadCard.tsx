"use client";

import { useRef, useState } from "react";
import { AlertTriangle, ImageUp } from "lucide-react";
import { dashboardIconStrokeWidth } from "@/lib/theme/dashboard";
import { MAX_IMAGE_SPEC_BYTES } from "@/lib/creativeSpec";

// Same ceiling app/api/media/upload/route.ts enforces - this is just an
// early, friendlier rejection so the user doesn't wait on a round trip to
// find out a huge file won't be accepted; the server still enforces its own
// limit regardless of what this checks.
const MAX_IMAGE_BYTES = MAX_IMAGE_SPEC_BYTES;

export interface UploadResolution {
  imageHash: string;
  filename: string;
  previewUrl: string;
}

/**
 * The inline control CreativeUploadCard shows in the message list when the
 * model calls request_creative_upload (see app/api/chat/route.ts and the
 * ```request_upload fenced block it appends). Uploads straight to
 * /api/media/upload (the same endpoint the existing paperclip-attach button
 * uses) and, on success, hands the resulting image_hash back up so the page
 * can send the ```upload_confirmed follow-up message. Errors stay local so
 * the user can just pick a different file without losing the conversation.
 */
export default function CreativeUploadCard({
  resolution,
  onResolve,
}: {
  resolution?: UploadResolution;
  onResolve: (resolution: UploadResolution) => void;
}) {
  const [working, setWorking] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  async function handleFile(file: File) {
    if (!file.type.startsWith("image/")) {
      setLocalError("Please choose an image file (JPG, PNG, etc).");
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      setLocalError(
        `That image is too large (max ${Math.round(MAX_IMAGE_BYTES / (1024 * 1024))}MB) - try a smaller file.`,
      );
      return;
    }

    setLocalError(null);
    setWorking(true);
    try {
      const formData = new FormData();
      formData.append("file", file);
      const res = await fetch("/api/media/upload", { method: "POST", body: formData });
      const data = await res.json();
      if (!res.ok) {
        setLocalError(data.error || "Could not upload this image.");
        return;
      }
      if (data.kind !== "image") {
        setLocalError("That didn't come back as an image - try a different file.");
        return;
      }
      onResolve({ imageHash: data.ref as string, filename: data.filename as string, previewUrl: URL.createObjectURL(file) });
    } catch {
      setLocalError("Network error - please try again.");
    } finally {
      setWorking(false);
    }
  }

  function onInputChange(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ""; // allow re-selecting the same file after an error
    if (file) void handleFile(file);
  }

  function onDrop(e: React.DragEvent<HTMLDivElement>) {
    e.preventDefault();
    const file = e.dataTransfer.files?.[0];
    if (file) void handleFile(file);
  }

  if (resolution) {
    return (
      <div
        className="mt-2 flex items-center gap-3 rounded-[var(--db-radius-card)] p-3"
        style={{ background: "var(--db-success-bg)" }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- a transient blob: preview, not an optimizable remote asset */}
        <img src={resolution.previewUrl} alt="" className="h-14 w-14 shrink-0 rounded-lg object-cover" />
        <p className="text-sm" style={{ color: "var(--db-success-text)" }}>
          ✅ Uploaded <span className="font-medium">{resolution.filename}</span>
        </p>
      </div>
    );
  }

  return (
    <div
      className="mt-2 rounded-[var(--db-radius-card)] p-[var(--db-card-padding)]"
      style={{ background: "var(--db-surface)", border: "var(--db-border-width) solid var(--db-border)" }}
    >
      <div
        onDragOver={(e) => e.preventDefault()}
        onDrop={onDrop}
        className="flex flex-col items-center gap-2 rounded-[var(--db-radius-card)] px-4 py-6 text-center"
        style={{ border: "var(--db-border-width) dashed var(--db-border)" }}
      >
        <ImageUp size={22} strokeWidth={dashboardIconStrokeWidth} color="var(--db-text-secondary)" />
        <p className="text-sm font-medium" style={{ color: "var(--db-text-primary)" }}>
          Upload your ad image
        </p>
        <p className="text-xs" style={{ color: "var(--db-text-secondary)" }}>
          Drag and drop, or
        </p>
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={working}
          className="rounded-[var(--db-radius-pill)] px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
          style={{ background: "var(--db-accent)" }}
        >
          {working ? "Uploading…" : "Choose image"}
        </button>
        <input ref={inputRef} type="file" accept="image/*" onChange={onInputChange} className="hidden" />
      </div>
      {localError && (
        <div
          className="mt-2 flex items-start gap-2 rounded-[var(--db-radius-pill)] p-2.5 text-xs"
          style={{ background: "var(--db-danger-bg)", color: "var(--db-danger-text)" }}
        >
          <AlertTriangle size={14} strokeWidth={dashboardIconStrokeWidth} className="mt-0.5 shrink-0" />
          <span>{localError}</span>
        </div>
      )}
    </div>
  );
}
