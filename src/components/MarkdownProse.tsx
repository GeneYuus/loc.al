"use client";

import React from "react";
import Markdown from "react-markdown";
import { cn } from "@/lib/utils";

function safeUrlTransform(url: string): string {
  const trimmed = url.trim();
  if (
    trimmed.startsWith("/") ||
    trimmed.startsWith("#") ||
    trimmed.startsWith("http://") ||
    trimmed.startsWith("https://") ||
    trimmed.startsWith("mailto:")
  ) {
    return trimmed;
  }
  return "";
}

export interface MarkdownProseProps {
  content: string;
  className?: string;
  compact?: boolean;
}

function MarkdownProseInner({
  content,
  className,
  compact = false,
}: MarkdownProseProps) {
  return (
    <div
      className={cn(
        "min-w-0 max-w-full text-arena-fg-secondary arena-wrap-anywhere",
        compact ? "text-sm leading-relaxed" : "text-[0.9375rem] leading-relaxed",
        "[&_p]:mb-3 [&_p:last-child]:mb-0 [&_p]:arena-wrap-anywhere",
        "[&_h1]:mb-2 [&_h1]:text-lg [&_h1]:font-medium [&_h1]:text-arena-fg",
        "[&_h2]:mb-2 [&_h2]:text-base [&_h2]:font-medium [&_h2]:text-arena-fg",
        "[&_h3]:mb-1.5 [&_h3]:text-sm [&_h3]:font-medium [&_h3]:text-arena-fg",
        "[&_a]:break-words [&_a]:text-arena-fg [&_a]:underline [&_a]:underline-offset-2 [&_a:hover]:opacity-75",
        "[&_ul]:mb-3 [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:mb-3 [&_ol]:list-decimal [&_ol]:pl-5",
        "[&_li]:mb-1 [&_li]:arena-wrap-anywhere",
        "[&_blockquote]:my-3 [&_blockquote]:border-y [&_blockquote]:border-arena-border [&_blockquote]:py-2 [&_blockquote]:italic [&_blockquote]:text-arena-fg-muted",
        "[&_code]:arena-mono-axis [&_code]:rounded-[2px] [&_code]:bg-arena-surface [&_code]:px-1 [&_code]:py-0.5 [&_code]:text-[0.85em] [&_code]:text-arena-fg",
        "[&_pre]:my-3 [&_pre]:max-w-full [&_pre]:overflow-x-auto [&_pre]:rounded-[var(--arena-radius-1)] [&_pre]:border [&_pre]:border-arena-border [&_pre]:bg-arena-surface [&_pre]:p-3",
        "[&_pre_code]:bg-transparent [&_pre_code]:p-0",
        "[&_hr]:my-4 [&_hr]:border-arena-border",
        className
      )}
    >
      <Markdown urlTransform={safeUrlTransform}>{content}</Markdown>
    </div>
  );
}

export const MarkdownProse = React.memo(MarkdownProseInner);
MarkdownProse.displayName = "MarkdownProse";
