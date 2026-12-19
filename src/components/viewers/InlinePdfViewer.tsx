"use client";

import React, { useState } from "react";
import { ChevronLeft, ChevronRight, Download, ExternalLink } from "lucide-react";

export interface InlinePdfViewerProps {
  url: string;
  title: string;
  fileSizeBytes?: number | null;
}

function formatBytes(bytes: number | null | undefined): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

export function InlinePdfViewer({
  url,
  title,
  fileSizeBytes,
}: InlinePdfViewerProps) {
  const [page, setPage] = useState(1);
  const [draftPage, setDraftPage] = useState("1");

  const jumpToPage = (nextPage: number) => {
    const safe = Math.max(1, Math.min(9999, Math.floor(nextPage)));
    setPage(safe);
    setDraftPage(String(safe));
  };

  const iframeSrc = `${url}#page=${page}`;

  return (
    <div className="flex w-full max-w-4xl flex-col border border-arena-border bg-arena-bg">
      {/* Clean Matte PDF Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-arena-border px-3.5 py-2 text-xs text-arena-fg-muted">
        <div className="flex items-center gap-2">
          <span className="arena-mono-axis border border-arena-border px-1.5 py-0.5 text-[10px] font-medium uppercase text-arena-fg">
            PDF
          </span>
          {fileSizeBytes ? (
            <span className="arena-mono-axis text-[11px] text-arena-fg-subtle">
              {formatBytes(fileSizeBytes)}
            </span>
          ) : null}
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            const parsed = Number.parseInt(draftPage, 10);
            if (Number.isFinite(parsed) && parsed >= 1) {
              jumpToPage(parsed);
            }
          }}
          className="flex items-center gap-1.5"
        >
          <button
            type="button"
            disabled={page <= 1}
            onClick={() => jumpToPage(page - 1)}
            aria-label="Previous PDF page"
            className="cursor-pointer border border-arena-border p-1 text-arena-fg-muted transition-colors hover:border-arena-border-strong hover:text-arena-fg disabled:cursor-default disabled:opacity-35"
          >
            <ChevronLeft className="h-3 w-3" aria-hidden="true" />
          </button>
          <label className="flex items-center gap-1 text-[11px]">
            <span>Page</span>
            <input
              type="number"
              min={1}
              max={9999}
              value={draftPage}
              onChange={(e) => setDraftPage(e.target.value)}
              aria-label="Jump to PDF page"
              className="arena-mono-axis w-12 border border-arena-border bg-transparent px-1.5 py-0.5 text-center text-[11px] text-arena-fg focus:border-arena-fg focus:outline-none"
            />
          </label>
          <button
            type="button"
            onClick={() => jumpToPage(page + 1)}
            aria-label="Next PDF page"
            className="cursor-pointer border border-arena-border p-1 text-arena-fg-muted transition-colors hover:border-arena-border-strong hover:text-arena-fg"
          >
            <ChevronRight className="h-3 w-3" aria-hidden="true" />
          </button>
        </form>

        <div className="flex items-center gap-3 text-[11px]">
          <a
            href={iframeSrc}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-arena-fg-muted hover:text-arena-fg hover:underline"
          >
            <span>Open</span>
            <ExternalLink className="h-3 w-3" aria-hidden="true" />
          </a>
          <a
            href={url}
            download={title || "document.pdf"}
            className="inline-flex items-center gap-1 text-arena-fg-muted hover:text-arena-fg hover:underline"
          >
            <Download className="h-3 w-3" aria-hidden="true" />
            <span>Download</span>
          </a>
        </div>
      </div>

      {/* Inline PDF Frame */}
      <iframe
        key={page}
        src={iframeSrc}
        title={title || "PDF document"}
        className="h-[68dvh] min-h-[420px] w-full border-0 bg-arena-bg"
      />
    </div>
  );
}
