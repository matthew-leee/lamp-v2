"use client";

import { useRef, useState } from "react";
import { computeTrimBounds } from "@/lib/image-trim";

interface AdminLogoUploadFieldProps {
  id: string;
  settingKey: string;
  label?: string;
  defaultValue: string;
  previewTone: "day" | "night" | "both";
  defaultTrimTransparent: boolean;
}

function looksLikePreviewUrl(raw: string): boolean {
  const value = raw.trim();
  if (value.startsWith("/")) {
    if (value.startsWith("//")) return false;
    if (/[\s<>"'`\\]/.test(value)) return false;
    return true;
  }
  if (/^https?:\/\//i.test(value)) {
    if (value.replace(/^https?:\/\//i, "").startsWith("/")) return false;
    try {
      const url = new URL(value);
      return (
        (url.protocol === "http:" || url.protocol === "https:") &&
        url.hostname !== ""
      );
    } catch {
      return false;
    }
  }
  return false;
}

async function trimTransparentBorders(
  file: File,
): Promise<Blob | null> {
  let bitmap: ImageBitmap | null = null;
  try {
    let width = 0;
    let height = 0;
    let source: CanvasImageSource | null = null;

    if (typeof createImageBitmap === "function") {
      bitmap = await createImageBitmap(file);
      width = bitmap.width;
      height = bitmap.height;
      source = bitmap;
    } else {
      const url = URL.createObjectURL(file);
      try {
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
          const image = new Image();
          image.onload = () => resolve(image);
          image.onerror = () => reject(new Error("decode failed"));
          image.src = url;
        });
        width = img.naturalWidth;
        height = img.naturalHeight;
        source = img;
      } finally {
        URL.revokeObjectURL(url);
      }
    }

    if (!source || width <= 0 || height <= 0) return null;

    const sourceCanvas = document.createElement("canvas");
    sourceCanvas.width = width;
    sourceCanvas.height = height;
    const sourceCtx = sourceCanvas.getContext("2d", { willReadFrequently: true });
    if (!sourceCtx) return null;
    sourceCtx.drawImage(source, 0, 0);

    const imageData = sourceCtx.getImageData(0, 0, width, height);
    const bounds = computeTrimBounds(imageData.data, width, height);
    if (!bounds) return null;

    const trimmedCanvas = document.createElement("canvas");
    trimmedCanvas.width = bounds.width;
    trimmedCanvas.height = bounds.height;
    const trimmedCtx = trimmedCanvas.getContext("2d");
    if (!trimmedCtx) return null;
    trimmedCtx.drawImage(
      sourceCanvas,
      bounds.x,
      bounds.y,
      bounds.width,
      bounds.height,
      0,
      0,
      bounds.width,
      bounds.height,
    );

    const blob = await new Promise<Blob | null>((resolve) =>
      trimmedCanvas.toBlob(resolve, "image/png"),
    );
    return blob;
  } catch {
    return null;
  } finally {
    bitmap?.close();
  }
}

export default function AdminLogoUploadField({
  id,
  settingKey,
  label,
  defaultValue,
  previewTone,
  defaultTrimTransparent,
}: AdminLogoUploadFieldProps) {
  const [val, setVal] = useState(defaultValue);
  const [trimTransparent, setTrimTransparent] = useState(defaultTrimTransparent);
  const [uploading, setUploading] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const handleFile = async (selected: File | undefined) => {
    if (!selected) return;
    setErrorMessage(null);
    setStatusMessage(null);
    setUploading(true);
    try {
      let uploadFile: Blob = selected;
      let trimSkipped = false;
      const isTrimEligible =
        trimTransparent &&
        (selected.type === "image/png" || selected.type === "image/webp");
      if (isTrimEligible) {
        const trimmed = await trimTransparentBorders(selected);
        if (trimmed) uploadFile = trimmed;
        else trimSkipped = true;
      }

      const formData = new FormData();
      if (uploadFile === selected) {
        formData.append("file", selected);
      } else {
        formData.append("file", uploadFile, "logo.png");
      }

      const res = await fetch("/admin/api/upload", {
        method: "POST",
        body: formData,
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        url?: string;
        error?: string;
      } | null;
      if (!res.ok || !data?.ok || typeof data.url !== "string") {
        setErrorMessage(data?.error ?? "Upload failed. Please try again.");
        return;
      }
      setVal(data.url);
      setStatusMessage(
        trimSkipped
          ? "Uploaded original image (trim skipped) — click Save Live Override to publish."
          : "Uploaded — click Save Live Override to publish.",
      );
    } catch {
      setErrorMessage("Upload failed. Please try again.");
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const showPreview = looksLikePreviewUrl(val);
  const previewUrl = val.trim();

  return (
    <div className="space-y-3">
      <input
        id={id}
        name="value"
        type="text"
        value={val}
        onChange={(event) => setVal(event.target.value)}
        suppressHydrationWarning
        className="w-full border border-[var(--border-hairline)] bg-[var(--surface-page)] px-3.5 py-2 text-base sm:text-sm"
      />

      <div className="flex flex-wrap items-center gap-3">
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="hidden"
          onChange={(event) => {
            const selected = event.target.files?.[0];
            void handleFile(selected);
          }}
        />
        <button
          type="button"
          disabled={uploading}
          onClick={() => fileRef.current?.click()}
          className="min-h-11 border border-[var(--border-hairline)] bg-[var(--surface-card)] px-4 py-2 text-xs uppercase tracking-[0.14em] disabled:opacity-50"
        >
          {uploading ? "Uploading…" : "Upload Image"}
        </button>

        <label className="min-h-11 inline-flex items-center gap-2 text-xs text-[var(--text-secondary)]">
          <input
            type="checkbox"
            checked={trimTransparent}
            onChange={(event) => setTrimTransparent(event.target.checked)}
            className="size-4"
          />
          Trim empty transparent borders
        </label>
      </div>

      {statusMessage && (
        <p role="status" className="text-xs text-[var(--text-secondary)]">
          {statusMessage}
        </p>
      )}
      {errorMessage && (
        <p role="alert" className="text-xs text-[var(--color-error)]">
          {errorMessage}
        </p>
      )}

      {showPreview && (
        <div className="flex flex-wrap items-end gap-3">
          {previewTone === "day" || previewTone === "both" ? (
            <div className="flex items-center justify-center border border-[var(--border-hairline)] bg-[var(--swatch-day-bg)] p-2">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={previewUrl}
                alt={`${label ?? settingKey} preview`}
                className="h-9 w-auto max-w-full object-contain"
              />
              {previewTone === "both" && (
                <span className="ml-2 text-[10px] uppercase tracking-[0.14em] text-[var(--text-secondary)]">
                  Day
                </span>
              )}
            </div>
          ) : null}
          {previewTone === "night" || previewTone === "both" ? (
            <div className="flex items-center justify-center border border-[var(--border-hairline)] bg-[var(--swatch-night-bg)] p-2">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={previewUrl}
                alt={`${label ?? settingKey} preview`}
                className="h-9 w-auto max-w-full object-contain"
              />
              {previewTone === "both" && (
                <span className="ml-2 text-[10px] uppercase tracking-[0.14em] text-[#c4b8aa]">
                  Night
                </span>
              )}
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
