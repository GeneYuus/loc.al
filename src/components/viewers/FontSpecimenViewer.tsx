"use client";

import React, { useEffect, useId, useState } from "react";
import { Download, RotateCcw } from "lucide-react";
import { cn } from "@/lib/utils";

export interface FontSpecimenViewerProps {
  url: string;
  title: string;
  mimeType?: string | null;
  fileSizeBytes?: number | null;
}

const SPECIMEN_PRESETS: Array<{ id: string; label: string; text: string }> = [
  {
    id: "specimen",
    label: "Specimen",
    text: "Hamburgefontsiv 0123456789\nSphinx of black quartz, judge my vow.",
  },
  {
    id: "alphabet",
    label: "Alphabet",
    text: "ABCDEFGHIJKLMNOPQRSTUVWXYZ\nabcdefghijklmnopqrstuvwxyz\n0123456789 !?@#%&*—–“”‘’",
  },
  {
    id: "paragraph",
    label: "Paragraph",
    text: "Typography exists to honor content. Like light through clear glass, a well-cut typeface carries the rhythm, proportion, and quiet voice of every line without calling attention to itself.",
  },
  {
    id: "glyphs",
    label: "Glyphs",
    text: "A À Á Â Ã Ä Å Æ B C Ç D Ð E È É Ê Ë F G H I Ì Í Î Ï J K L M N Ñ O Ò Ó Ô Õ Ö Ø Œ P Q R S ß T U Ù Ú Û Ü V W X Y Ý Ÿ Z\n0 1 2 3 4 5 6 7 8 9 £ € ¥ ¢ § © ® ™ ° ± × ÷ ≠ ≤ ≥ ∞ → ← ↑ ↓",
  },
];

function formatBytes(bytes: number | null | undefined): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

export function FontSpecimenViewer({
  url,
  title,
  mimeType,
  fileSizeBytes,
}: FontSpecimenViewerProps) {
  const reactId = useId().replace(/[^a-zA-Z0-9]/g, "");
  const fontFamily = `LocalSpecimen_${reactId}`;

  const [loadResult, setLoadResult] = useState<{
    url: string;
    status: "ready" | "error";
    errorMsg: string | null;
  } | null>(null);
  const [text, setText] = useState(SPECIMEN_PRESETS[0].text);
  const [activePreset, setActivePreset] = useState<string>("specimen");
  const [fontSize, setFontSize] = useState(44);
  const [tracking, setTracking] = useState(0);
  const [lineHeight, setLineHeight] = useState(1.25);

  const fontFaceSupported =
    typeof window !== "undefined" && typeof FontFace !== "undefined";
  const status: "loading" | "ready" | "error" = !fontFaceSupported
    ? "error"
    : loadResult && loadResult.url === url
      ? loadResult.status
      : "loading";
  const errorMsg = !fontFaceSupported
    ? "This browser does not support dynamic FontFace loading."
    : loadResult && loadResult.url === url
      ? loadResult.errorMsg
      : null;

  useEffect(() => {
    if (!fontFaceSupported) return;
    let cancelled = false;
    let loadedFace: FontFace | null = null;

    const face = new FontFace(fontFamily, `url("${url}")`);
    face
      .load()
      .then((readyFace) => {
        if (cancelled) return;
        loadedFace = readyFace;
        document.fonts.add(readyFace);
        setLoadResult({ url, status: "ready", errorMsg: null });
      })
      .catch(() => {
        if (!cancelled) {
          setLoadResult({
            url,
            status: "error",
            errorMsg:
              "Could not load this font in the browser. You can still download the original file.",
          });
        }
      });

    return () => {
      cancelled = true;
      if (loadedFace) {
        try {
          document.fonts.delete(loadedFace);
        } catch {
          // Ignore FontFaceSet cleanup errors
        }
      }
    };
  }, [fontFaceSupported, fontFamily, url]);

  const resetControls = () => {
    setFontSize(44);
    setTracking(0);
    setLineHeight(1.25);
  };

  return (
    <div className="flex w-full max-w-3xl flex-col border border-arena-border bg-arena-bg">
      {/* Top Specimen Header & Presets */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-arena-border px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2 text-xs">
          <span className="arena-mono-axis border border-arena-border px-1.5 py-0.5 text-[10px] font-medium uppercase text-arena-fg">
            FONT
          </span>
          <span className="truncate font-medium text-arena-fg">{title}</span>
          {fileSizeBytes ? (
            <span className="arena-mono-axis shrink-0 text-[11px] text-arena-fg-subtle">
              {formatBytes(fileSizeBytes)}
            </span>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-1">
          {SPECIMEN_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => {
                setActivePreset(preset.id);
                setText(preset.text);
                if (preset.id === "paragraph") setFontSize(22);
                else if (preset.id === "glyphs") setFontSize(26);
                else if (preset.id === "alphabet") setFontSize(34);
                else setFontSize(44);
              }}
              className={cn(
                "cursor-pointer px-2 py-1 text-[11px] transition-colors",
                activePreset === preset.id
                  ? "bg-arena-surface font-medium text-arena-fg"
                  : "text-arena-fg-muted hover:text-arena-fg"
              )}
            >
              {preset.label}
            </button>
          ))}
        </div>
      </div>

      {/* Interactive Sliders Bar */}
      <div className="grid grid-cols-1 gap-3 border-b border-arena-border px-4 py-2.5 text-[11px] text-arena-fg-muted sm:grid-cols-3">
        <label className="flex items-center gap-2">
          <span className="w-12 shrink-0">Size</span>
          <input
            type="range"
            min={14}
            max={128}
            step={1}
            value={fontSize}
            onChange={(e) => setFontSize(Number(e.target.value))}
            className="min-w-0 flex-1 accent-[var(--arena-fg)]"
          />
          <span className="arena-mono-axis w-10 text-right text-arena-fg">
            {fontSize}px
          </span>
        </label>

        <label className="flex items-center gap-2">
          <span className="w-14 shrink-0">Tracking</span>
          <input
            type="range"
            min={-0.06}
            max={0.2}
            step={0.005}
            value={tracking}
            onChange={(e) => setTracking(Number(e.target.value))}
            className="min-w-0 flex-1 accent-[var(--arena-fg)]"
          />
          <span className="arena-mono-axis w-12 text-right text-arena-fg">
            {tracking >= 0 ? `+${tracking.toFixed(2)}` : tracking.toFixed(2)}em
          </span>
        </label>

        <div className="flex items-center gap-2">
          <label className="flex min-w-0 flex-1 items-center gap-2">
            <span className="w-12 shrink-0">Leading</span>
            <input
              type="range"
              min={1}
              max={2}
              step={0.05}
              value={lineHeight}
              onChange={(e) => setLineHeight(Number(e.target.value))}
              className="min-w-0 flex-1 accent-[var(--arena-fg)]"
            />
            <span className="arena-mono-axis w-9 text-right text-arena-fg">
              {lineHeight.toFixed(2)}
            </span>
          </label>
          <button
            type="button"
            onClick={resetControls}
            title="Reset type metrics"
            aria-label="Reset type metrics"
            className="cursor-pointer p-1 text-arena-fg-muted transition-colors hover:text-arena-fg"
          >
            <RotateCcw className="h-3 w-3" aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* Live Editable Type Canvas */}
      <div className="min-h-[260px] p-5 sm:p-7">
        {status === "error" ? (
          <div className="flex min-h-[200px] flex-col items-center justify-center gap-2 text-center">
            <p className="text-xs text-arena-fg-muted">{errorMsg}</p>
            {mimeType && (
              <p className="arena-mono-axis text-[11px] text-arena-fg-subtle">
                {mimeType}
              </p>
            )}
            <a
              href={url}
              download={title}
              className="mt-1 inline-flex items-center gap-1.5 text-xs text-arena-fg hover:underline"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Download font file</span>
            </a>
          </div>
        ) : (
          <textarea
            value={text}
            onChange={(e) => {
              setActivePreset("custom");
              setText(e.target.value);
            }}
            aria-label="Editable font specimen preview"
            spellCheck={false}
            rows={5}
            style={{
              fontFamily:
                status === "ready" ? `"${fontFamily}", sans-serif` : undefined,
              fontSize: `${fontSize}px`,
              letterSpacing: `${tracking}em`,
              lineHeight,
            }}
            className={cn(
              "min-h-[240px] w-full resize-y bg-transparent text-arena-fg focus:outline-none",
              status === "loading" && "opacity-40"
            )}
          />
        )}
      </div>

      {/* Quiet Footer */}
      <div className="flex items-center justify-between border-t border-arena-border px-4 py-2 text-[11px] text-arena-fg-subtle">
        <span>Click specimen text to edit live</span>
        <span className="arena-mono-axis">
          {status === "loading"
            ? "Loading typeface…"
            : status === "ready"
              ? mimeType || "Loaded via FontFace"
              : "Unavailable"}
        </span>
      </div>
    </div>
  );
}
