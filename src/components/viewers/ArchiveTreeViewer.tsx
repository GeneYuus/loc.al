"use client";

import React, { useMemo, useState } from "react";
import { BookOpen, FileText, Folder, Search } from "lucide-react";
import type { ArchiveInspectionResult } from "@/lib/media-decoders";

export interface ArchiveTreeViewerProps {
  archive: ArchiveInspectionResult | null;
  loading: boolean;
  title: string;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  const mb = kb / 1024;
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}

export function ArchiveTreeViewer({
  archive,
  loading,
  title,
}: ArchiveTreeViewerProps) {
  const [query, setQuery] = useState("");

  const filteredEntries = useMemo(() => {
    if (!archive) return [];
    const needle = query.trim().toLowerCase();
    const list = needle
      ? archive.entries.filter((entry) =>
          entry.path.toLowerCase().includes(needle)
        )
      : archive.entries;
    return list;
  }, [archive, query]);

  if (loading && !archive) {
    return (
      <div className="flex w-full max-w-3xl items-center justify-center border border-arena-border bg-arena-bg py-16 text-xs text-arena-fg-muted">
        Reading archive directory…
      </div>
    );
  }

  if (!archive) {
    return (
      <div className="flex w-full max-w-md flex-col items-center gap-2 border border-arena-border bg-arena-bg px-8 py-10 text-center">
        <p className="text-sm font-medium text-arena-fg">{title}</p>
        <p className="text-xs text-arena-fg-muted">
          Archive directory could not be read inline. Download the original file below.
        </p>
      </div>
    );
  }

  const ratio =
    archive.totalUncompressedBytes > 0
      ? Math.max(
          0,
          Math.round(
            (1 - archive.totalCompressedBytes / archive.totalUncompressedBytes) *
              100
          )
        )
      : 0;

  return (
    <div className="flex w-full max-w-3xl flex-col border border-arena-border bg-arena-bg">
      {/* EPUB Book Header when present */}
      {archive.epub && (
        <div className="border-b border-arena-border bg-arena-surface/40 px-4 py-3.5">
          <div className="flex items-start gap-2.5">
            <BookOpen
              className="mt-0.5 h-4 w-4 shrink-0 text-arena-fg-muted"
              aria-hidden="true"
            />
            <div className="min-w-0 flex-1 space-y-1">
              <p className="truncate text-sm font-medium text-arena-fg">
                {archive.epub.title || title}
              </p>
              <p className="arena-mono-axis text-[11px] text-arena-fg-muted">
                {[
                  archive.epub.author,
                  archive.epub.language ? archive.epub.language.toUpperCase() : null,
                  archive.epub.chapterCount > 0
                    ? `${archive.epub.chapterCount} ${
                        archive.epub.chapterCount === 1 ? "chapter" : "chapters"
                      }`
                    : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Archive Summary & Search Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-arena-border px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="arena-mono-axis border border-arena-border px-1.5 py-0.5 text-[10px] font-medium uppercase text-arena-fg">
            {archive.format}
          </span>
          <span className="arena-mono-axis text-[11px] text-arena-fg-muted">
            {archive.totalEntries}{" "}
            {archive.totalEntries === 1 ? "entry" : "entries"} ·{" "}
            {formatBytes(archive.totalCompressedBytes)} →{" "}
            {formatBytes(archive.totalUncompressedBytes)}
            {ratio > 0 ? ` · ${ratio}% saved` : ""}
          </span>
        </div>

        <div className="relative flex items-center border border-arena-border px-2 py-0.5">
          <Search
            className="mr-1.5 h-3 w-3 text-arena-fg-subtle"
            aria-hidden="true"
          />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter files…"
            aria-label="Filter archive entries"
            className="w-32 bg-transparent text-[11px] text-arena-fg placeholder:text-arena-fg-subtle focus:outline-none sm:w-44"
          />
        </div>
      </div>

      {/* File Tree List */}
      <div className="max-h-[58dvh] overflow-y-auto divide-y divide-arena-border/60">
        {filteredEntries.length === 0 ? (
          <p className="px-4 py-8 text-center text-xs text-arena-fg-muted">
            No matching archive entries.
          </p>
        ) : (
          filteredEntries.map((entry, idx) => {
            const segments = entry.path.split("/").filter(Boolean);
            const depth = Math.min(6, Math.max(0, segments.length - 1));
            const leafName = segments[segments.length - 1] ?? entry.path;

            return (
              <div
                key={`${idx}-${entry.path}`}
                className="flex items-center justify-between gap-3 px-4 py-1.5 text-xs hover:bg-arena-surface/50"
              >
                <div
                  style={{ paddingLeft: `${depth * 14}px` }}
                  className="flex min-w-0 flex-1 items-center gap-2"
                >
                  {entry.isDirectory ? (
                    <Folder
                      className="h-3.5 w-3.5 shrink-0 text-arena-fg-muted"
                      aria-hidden="true"
                    />
                  ) : (
                    <FileText
                      className="h-3.5 w-3.5 shrink-0 text-arena-fg-subtle"
                      aria-hidden="true"
                    />
                  )}
                  <span
                    title={entry.path}
                    className={
                      entry.isDirectory
                        ? "truncate font-medium text-arena-fg"
                        : "arena-mono-axis truncate text-arena-fg-secondary"
                    }
                  >
                    {leafName}
                  </span>
                </div>

                {!entry.isDirectory && (
                  <div className="arena-mono-axis flex shrink-0 items-center gap-3 text-[11px] text-arena-fg-subtle">
                    <span className="hidden sm:inline">
                      {entry.compressionMethod}
                    </span>
                    <span className="w-16 text-right text-arena-fg-muted">
                      {formatBytes(entry.uncompressedSize)}
                    </span>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {archive.truncated && (
        <div className="border-t border-arena-border px-4 py-1.5 text-[11px] text-arena-fg-subtle">
          Showing first {archive.entries.length} of {archive.totalEntries} archive entries.
        </div>
      )}
    </div>
  );
}
