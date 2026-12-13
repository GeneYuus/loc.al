"use client";

import React, { useMemo, useRef, useState } from "react";
import { FileText, Link2, Upload } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import { classifySmartBlockInput } from "@/lib/feed-grouping";
import type { ConnectionWithBlock } from "@/lib/types";
import { cn } from "@/lib/utils";

export interface AddBlockCardProps {
  channelId: string;
  onBlockAdded: (connection: ConnectionWithBlock) => void;
}

export function AddBlockCard({ channelId, onBlockAdded }: AddBlockCardProps) {
  const { authenticated, promptSignIn } = useAuth();
  const [inputValue, setInputValue] = useState("");
  const [title, setTitle] = useState("");
  const [showTitleField, setShowTitleField] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [statusLabel, setStatusLabel] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const detected = useMemo(
    () => classifySmartBlockInput(inputValue),
    [inputValue]
  );

  const uploadFiles = async (files: FileList | File[]) => {
    const fileArray = Array.from(files);
    if (fileArray.length === 0) return;

    if (!authenticated) {
      promptSignIn("upload files to this channel");
      if (fileInputRef.current) fileInputRef.current.value = "";
      return;
    }

    setError(null);
    setSubmitting(true);
    setStatusLabel(
      fileArray.length === 1
        ? `Uploading ${fileArray[0].name}...`
        : `Uploading ${fileArray.length} files...`
    );

    try {
      for (const file of fileArray) {
        const formData = new FormData();
        formData.append("file", file);
        formData.append("channelId", channelId);

        const res = await fetch("/api/blocks", {
          method: "POST",
          body: formData,
        });
        if (res.status === 401) {
          promptSignIn("upload files to this channel");
          break;
        }
        const data = (await res.json()) as {
          connection?: ConnectionWithBlock;
          error?: string;
        };
        if (!res.ok || !data.connection) {
          setError(data.error ?? `Failed to upload ${file.name}.`);
          break;
        }
        onBlockAdded(data.connection);
      }
    } catch {
      setError("Network error during upload.");
    } finally {
      setSubmitting(false);
      setStatusLabel(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const submitSmartInput = async () => {
    if (detected.kind === "empty" || submitting) return;

    if (!authenticated) {
      promptSignIn("add blocks to this channel");
      return;
    }

    setError(null);
    setSubmitting(true);
    setStatusLabel(
      detected.kind === "url" ? "Scraping & mirroring..." : "Adding note..."
    );

    try {
      const payload =
        detected.kind === "url"
          ? {
              kind: "url",
              url: detected.url,
              title: title.trim() || null,
              channelId,
            }
          : {
              kind: "text",
              title: title.trim() || null,
              contentMd: detected.contentMd,
              channelId,
            };

      const res = await fetch("/api/blocks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res.status === 401) {
        promptSignIn("add blocks to this channel");
        return;
      }
      const data = (await res.json()) as {
        connection?: ConnectionWithBlock;
        error?: string;
      };

      if (!res.ok || !data.connection) {
        setError(data.error ?? "Failed to add block.");
        return;
      }

      setInputValue("");
      setTitle("");
      setShowTitleField(false);
      onBlockAdded(data.connection);
    } catch {
      setError("Network error while adding block.");
    } finally {
      setSubmitting(false);
      setStatusLabel(null);
    }
  };

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void submitSmartInput();
  };

  const handleTileDrop = (e: React.DragEvent) => {
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      e.preventDefault();
      e.stopPropagation();
      setIsDragOver(false);
      void uploadFiles(e.dataTransfer.files);
    } else {
      setIsDragOver(false);
    }
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const pastedFiles = e.clipboardData?.files;
    if (pastedFiles && pastedFiles.length > 0) {
      e.preventDefault();
      void uploadFiles(pastedFiles);
    }
  };

  return (
    <div className="flex flex-col">
      <div
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes("Files")) {
            e.preventDefault();
            e.stopPropagation();
            setIsDragOver(true);
          }
        }}
        onDragLeave={() => setIsDragOver(false)}
        onDrop={handleTileDrop}
        className={cn(
          "arena-block-cell flex flex-col justify-between bg-arena-surface p-4 transition-colors",
          isDragOver && "border-arena-fg bg-arena-bg ring-1 ring-arena-fg"
        )}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          onChange={(e) => {
            if (e.target.files) {
              void uploadFiles(e.target.files);
            }
          }}
          className="hidden"
        />

        {/* Top Header Row: Browse Files + Optional Title */}
        <div className="flex items-center justify-between gap-2 border-b border-arena-border pb-2 text-[11px] text-arena-fg-muted">
          <button
            type="button"
            disabled={submitting}
            onClick={() => {
              if (!authenticated) {
                promptSignIn("upload files to this channel");
                return;
              }
              fileInputRef.current?.click();
            }}
            className="inline-flex cursor-pointer items-center gap-1 font-medium text-arena-fg-secondary transition-colors hover:text-arena-fg disabled:opacity-50"
          >
            <Upload className="h-3 w-3" aria-hidden="true" />
            <span>Drop or upload files</span>
          </button>

          <button
            type="button"
            onClick={() => setShowTitleField((prev) => !prev)}
            className="cursor-pointer text-arena-fg-subtle hover:text-arena-fg"
          >
            {showTitleField ? "Hide title" : "+ Title"}
          </button>
        </div>

        {/* Unified Smart Dropzone & Input */}
        <form
          onSubmit={handleFormSubmit}
          className="flex flex-1 flex-col justify-between gap-2 pt-2.5"
        >
          {showTitleField && (
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Optional title..."
              aria-label="Optional block title"
              className="w-full rounded-[2px] border border-arena-border bg-arena-bg px-2.5 py-1 text-xs text-arena-fg placeholder:text-arena-fg-subtle focus:border-arena-focus focus:outline-none"
            />
          )}

          <textarea
            value={inputValue}
            onChange={(e) => {
              setInputValue(e.target.value);
              if (error) setError(null);
            }}
            onPaste={handlePaste}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                void submitSmartInput();
              }
            }}
            placeholder={
              isDragOver
                ? "Release files to upload..."
                : "Paste a URL, write Markdown, or drop images, PDFs & media..."
            }
            aria-label="Add block content: URL, Markdown text, or drop files"
            className="flex-1 resize-none rounded-[2px] border border-transparent bg-transparent p-1 text-xs leading-relaxed text-arena-fg placeholder:text-arena-fg-subtle focus:border-arena-border focus:bg-arena-bg focus:outline-none"
          />

          {/* Detected Mode Hint + Submit */}
          <div className="space-y-1.5">
            {detected.kind !== "empty" && (
              <div className="flex items-center gap-1.5 text-[11px] text-arena-fg-muted">
                {detected.kind === "url" ? (
                  <>
                    <Link2 className="h-3 w-3 shrink-0" aria-hidden="true" />
                    <span className="truncate">
                      URL detected · scrapes &amp; mirrors media
                    </span>
                  </>
                ) : (
                  <>
                    <FileText className="h-3 w-3 shrink-0" aria-hidden="true" />
                    <span className="truncate">
                      Markdown note · ⌘/Ctrl+Enter to add
                    </span>
                  </>
                )}
              </div>
            )}

            <button
              type="submit"
              disabled={submitting || detected.kind === "empty"}
              className="w-full cursor-pointer rounded-[3px] border border-arena-fg bg-arena-fg py-1.5 text-xs font-medium text-arena-bg transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {statusLabel
                ? statusLabel
                : detected.kind === "url"
                  ? "Add URL"
                  : detected.kind === "text"
                    ? "Add Text"
                    : "Add block"}
            </button>
          </div>
        </form>

        {error && (
          <p
            role="alert"
            className="mt-1.5 line-clamp-2 text-[11px] text-arena-private-fg"
          >
            {error}
          </p>
        )}
      </div>

      <p className="mt-2 text-xs text-arena-fg-muted">Add block</p>
    </div>
  );
}
