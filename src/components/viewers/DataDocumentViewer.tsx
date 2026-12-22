"use client";

import React, { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Check, Copy, Search } from "lucide-react";
import { MarkdownProse } from "@/components/MarkdownProse";
import type { StructuredDataPreviewResult } from "@/lib/media-decoders";
import { cn } from "@/lib/utils";

export interface DataDocumentViewerProps {
  data: StructuredDataPreviewResult | null;
  loading: boolean;
  title: string;
  mimeType?: string | null;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

function JsonTreeNode({
  label,
  value,
  depth = 0,
}: {
  label?: string;
  value: unknown;
  depth?: number;
}) {
  const [open, setOpen] = useState(depth < 2);

  if (value === null) {
    return (
      <div className="arena-mono-axis py-0.5 text-xs">
        {label !== undefined && (
          <span className="text-arena-fg-muted">{label}: </span>
        )}
        <span className="text-arena-fg-subtle">null</span>
      </div>
    );
  }

  if (typeof value !== "object") {
    const rendered =
      typeof value === "string"
        ? `"${value.length > 240 ? `${value.slice(0, 240)}…` : value}"`
        : String(value);
    return (
      <div className="arena-mono-axis break-all py-0.5 text-xs">
        {label !== undefined && (
          <span className="text-arena-fg-muted">{label}: </span>
        )}
        <span className="text-arena-fg">{rendered}</span>
      </div>
    );
  }

  const isArray = Array.isArray(value);
  const entries = isArray
    ? value.map((v, idx) => [String(idx), v] as const)
    : Object.entries(value as Record<string, unknown>);

  const maxVisible = 120;
  const shown = entries.slice(0, maxVisible);
  const omitted = entries.length - shown.length;

  return (
    <div className="arena-mono-axis py-0.5 text-xs">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className="inline-flex cursor-pointer items-center gap-1 text-left hover:text-arena-fg"
      >
        <span className="inline-block w-3 text-arena-fg-subtle">
          {open ? "▾" : "▸"}
        </span>
        {label !== undefined && (
          <span className="font-medium text-arena-fg">{label}: </span>
        )}
        <span className="text-arena-fg-muted">
          {isArray ? `Array[${entries.length}]` : `Object{${entries.length}}`}
        </span>
      </button>

      {open && depth < 8 && (
        <div className="ml-3.5 border-l border-arena-border pl-3">
          {shown.map(([k, v]) => (
            <JsonTreeNode key={k} label={k} value={v} depth={depth + 1} />
          ))}
          {omitted > 0 && (
            <p className="py-0.5 text-[11px] text-arena-fg-subtle">
              … {omitted} more {isArray ? "items" : "keys"}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

export function DataDocumentViewer({
  data,
  loading,
  title,
  mimeType,
}: DataDocumentViewerProps) {
  const [viewMode, setViewMode] = useState<"primary" | "tree" | "raw">("primary");
  const [query, setQuery] = useState("");
  const [sortCol, setSortCol] = useState<number | null>(null);
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  const [copied, setCopied] = useState(false);

  const parsedJson = useMemo(() => {
    if (!data || data.kind !== "json" || !data.jsonValid) return null;
    try {
      return JSON.parse(data.previewText) as unknown;
    } catch {
      return null;
    }
  }, [data]);

  const filteredTableRows = useMemo(() => {
    if (!data?.table) return [];
    const needle = query.trim().toLowerCase();
    let rows = needle
      ? data.table.rows.filter((r) =>
          r.some((cell) => cell.toLowerCase().includes(needle))
        )
      : [...data.table.rows];

    if (sortCol !== null) {
      rows = rows.sort((a, b) => {
        const av = a[sortCol] ?? "";
        const bv = b[sortCol] ?? "";
        const an = Number(av);
        const bn = Number(bv);
        let cmp = 0;
        if (av !== "" && bv !== "" && Number.isFinite(an) && Number.isFinite(bn)) {
          cmp = an - bn;
        } else {
          cmp = av.localeCompare(bv, undefined, { numeric: true });
        }
        return sortDir === "asc" ? cmp : -cmp;
      });
    }
    return rows;
  }, [data, query, sortCol, sortDir]);

  const rawLines = useMemo(() => {
    if (!data) return [];
    const source =
      data.kind === "json" && viewMode === "primary" && data.jsonFormatted
        ? data.jsonFormatted
        : data.previewText;
    const all = source.split(/\r?\n/);
    const needle = query.trim().toLowerCase();
    if (!needle) {
      return all.map((line, idx) => ({ num: idx + 1, line }));
    }
    return all
      .map((line, idx) => ({ num: idx + 1, line }))
      .filter((item) => item.line.toLowerCase().includes(needle));
  }, [data, query, viewMode]);

  const handleCopy = () => {
    if (!data || typeof navigator === "undefined" || !navigator.clipboard) return;
    const textToCopy =
      data.kind === "json" && viewMode === "primary" && data.jsonFormatted
        ? data.jsonFormatted
        : data.previewText;
    void navigator.clipboard
      .writeText(textToCopy)
      .then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1600);
      })
      .catch(() => undefined);
  };

  if (loading && !data) {
    return (
      <div className="flex w-full max-w-3xl items-center justify-center border border-arena-border bg-arena-bg py-16 text-xs text-arena-fg-muted">
        Inspecting document…
      </div>
    );
  }

  if (!data) {
    return (
      <div className="flex w-full max-w-md flex-col items-center gap-2 border border-arena-border bg-arena-bg px-8 py-10 text-center">
        <p className="text-sm font-medium text-arena-fg">{title}</p>
        <p className="text-xs text-arena-fg-muted">
          Preview unavailable for this file. Download the original below.
        </p>
      </div>
    );
  }

  const isTable = (data.kind === "csv" || data.kind === "tsv") && Boolean(data.table);
  const isJson = data.kind === "json";
  const isMarkdown = data.kind === "markdown";

  return (
    <div className="flex w-full max-w-4xl flex-col border border-arena-border bg-arena-bg">
      {/* Editorial Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-arena-border px-3.5 py-2">
        <div className="flex min-w-0 items-center gap-2 text-xs">
          <span className="arena-mono-axis border border-arena-border px-1.5 py-0.5 text-[10px] font-medium uppercase text-arena-fg">
            {data.language}
          </span>
          <span className="arena-mono-axis text-[11px] text-arena-fg-subtle">
            {formatBytes(data.byteLength)}
            {data.table
              ? ` · ${data.table.totalRows} rows · ${data.table.headers.length} cols`
              : ""}
            {data.truncated ? " · Preview truncated at 512 KB" : ""}
          </span>
        </div>

        <div className="flex items-center gap-2">
          {(isTable || !isMarkdown || viewMode === "raw") && (
            <div className="relative flex items-center border border-arena-border px-2 py-0.5">
              <Search
                className="mr-1.5 h-3 w-3 text-arena-fg-subtle"
                aria-hidden="true"
              />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={isTable ? "Filter rows…" : "Filter lines…"}
                aria-label="Filter document preview"
                className="w-28 bg-transparent text-[11px] text-arena-fg placeholder:text-arena-fg-subtle focus:outline-none sm:w-36"
              />
            </div>
          )}

          {(isTable || isJson || isMarkdown) && (
            <div className="inline-flex border border-arena-border">
              <button
                type="button"
                onClick={() => setViewMode("primary")}
                className={cn(
                  "cursor-pointer px-2 py-0.5 text-[11px] transition-colors",
                  viewMode === "primary"
                    ? "bg-arena-surface font-medium text-arena-fg"
                    : "text-arena-fg-muted hover:text-arena-fg"
                )}
              >
                {isTable ? "Table" : isMarkdown ? "Rendered" : "Formatted"}
              </button>
              {isJson && parsedJson !== null && (
                <button
                  type="button"
                  onClick={() => setViewMode("tree")}
                  className={cn(
                    "cursor-pointer border-l border-arena-border px-2 py-0.5 text-[11px] transition-colors",
                    viewMode === "tree"
                      ? "bg-arena-surface font-medium text-arena-fg"
                      : "text-arena-fg-muted hover:text-arena-fg"
                  )}
                >
                  Tree
                </button>
              )}
              <button
                type="button"
                onClick={() => setViewMode("raw")}
                className={cn(
                  "cursor-pointer border-l border-arena-border px-2 py-0.5 text-[11px] transition-colors",
                  viewMode === "raw"
                    ? "bg-arena-surface font-medium text-arena-fg"
                    : "text-arena-fg-muted hover:text-arena-fg"
                )}
              >
                Raw
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex cursor-pointer items-center gap-1 border border-arena-border px-2 py-0.5 text-[11px] text-arena-fg-muted transition-colors hover:border-arena-border-strong hover:text-arena-fg"
          >
            {copied ? (
              <>
                <Check className="h-3 w-3 text-arena-open-fg" aria-hidden="true" />
                <span className="text-arena-open-fg">Copied</span>
              </>
            ) : (
              <>
                <Copy className="h-3 w-3" aria-hidden="true" />
                <span>Copy</span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Document Viewport */}
      <div className="w-full overflow-x-auto max-[520px]:max-h-none max-[520px]:overflow-y-visible min-[521px]:max-h-[calc(100dvh-15rem)] min-[521px]:overflow-y-auto">
        {isTable && viewMode === "primary" && data.table ? (
          <table className="w-full border-collapse text-left text-xs">
            <thead className="sticky top-0 z-10 bg-arena-surface">
              <tr>
                <th className="arena-mono-axis w-10 border-b border-r border-arena-border px-2.5 py-2 text-right text-[10px] font-medium text-arena-fg-subtle">
                  #
                </th>
                {data.table.headers.map((header, idx) => {
                  const isSorted = sortCol === idx;
                  return (
                    <th
                      key={`${idx}-${header}`}
                      className="border-b border-r border-arena-border px-3 py-2 font-medium text-arena-fg last:border-r-0"
                    >
                      <button
                        type="button"
                        onClick={() => {
                          if (sortCol === idx) {
                            setSortDir((d) => (d === "asc" ? "desc" : "asc"));
                          } else {
                            setSortCol(idx);
                            setSortDir("asc");
                          }
                        }}
                        className="inline-flex w-full cursor-pointer items-center justify-between gap-1.5 text-left"
                      >
                        <span className="truncate">{header || `Col ${idx + 1}`}</span>
                        {isSorted &&
                          (sortDir === "asc" ? (
                            <ArrowUp className="h-3 w-3 shrink-0" aria-hidden="true" />
                          ) : (
                            <ArrowDown className="h-3 w-3 shrink-0" aria-hidden="true" />
                          ))}
                      </button>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody className="divide-y divide-arena-border/60">
              {filteredTableRows.length === 0 ? (
                <tr>
                  <td
                    colSpan={data.table.headers.length + 1}
                    className="px-4 py-8 text-center text-xs text-arena-fg-muted"
                  >
                    No matching rows.
                  </td>
                </tr>
              ) : (
                filteredTableRows.map((row, rIdx) => (
                  <tr key={rIdx} className="hover:bg-arena-surface/50">
                    <td className="arena-mono-axis border-r border-arena-border/60 px-2.5 py-1.5 text-right text-[10px] text-arena-fg-subtle">
                      {rIdx + 1}
                    </td>
                    {data.table!.headers.map((_, cIdx) => (
                      <td
                        key={cIdx}
                        className="arena-mono-axis max-w-[280px] truncate border-r border-arena-border/60 px-3 py-1.5 text-arena-fg-secondary last:border-r-0"
                        title={row[cIdx] ?? ""}
                      >
                        {row[cIdx] ?? ""}
                      </td>
                    ))}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        ) : isMarkdown && viewMode === "primary" ? (
          <div className="mx-auto max-w-[62ch] px-6 py-7">
            <MarkdownProse content={data.previewText} />
          </div>
        ) : isJson && viewMode === "tree" && parsedJson !== null ? (
          <div className="p-4">
            <JsonTreeNode value={parsedJson} />
          </div>
        ) : (
          <div className="arena-mono-axis py-2 text-xs leading-relaxed">
            {rawLines.length === 0 ? (
              <p className="px-4 py-8 text-center text-arena-fg-muted">
                No matching lines.
              </p>
            ) : (
              rawLines.map((item) => (
                <div
                  key={item.num}
                  className="flex hover:bg-arena-surface/50"
                >
                  <span className="w-11 shrink-0 select-none border-r border-arena-border/60 pr-2.5 text-right text-[10px] text-arena-fg-subtle">
                    {item.num}
                  </span>
                  <pre className="min-w-0 flex-1 overflow-x-visible whitespace-pre-wrap break-all px-3 text-arena-fg">
                    {item.line || " "}
                  </pre>
                </div>
              ))
            )}
          </div>
        )}
      </div>

      {mimeType && (
        <div className="flex items-center justify-between border-t border-arena-border px-3.5 py-1.5 text-[10px] text-arena-fg-subtle">
          <span className="arena-mono-axis">{mimeType}</span>
          {data.table?.truncatedRows && (
            <span>Showing first {data.table.rows.length} of {data.table.totalRows} rows</span>
          )}
        </div>
      )}
    </div>
  );
}
