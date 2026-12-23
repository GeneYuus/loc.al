"use client";

import React from "react";
import Link from "next/link";
import { CheckCircle2 } from "lucide-react";
import { cn } from "@/lib/utils";

export interface ArenaFilterRailOption<T extends string = string> {
  id: T;
  label: string;
  count?: number;
  href?: string;
}

export interface ArenaFilterRailProps<T extends string = string> {
  label: string;
  ariaLabel?: string;
  options: readonly ArenaFilterRailOption<T>[];
  value: T;
  onChange: (value: T) => void;
  variant?: "responsive" | "desktop" | "mobile";
  className?: string;
}

export function ArenaFilterRail<T extends string = string>({
  label,
  ariaLabel,
  options,
  value,
  onChange,
  variant = "responsive",
  className,
}: ArenaFilterRailProps<T>) {
  const groupLabel = ariaLabel ?? label;

  const renderDesktop = () => (
    <div
      className={cn(
        variant === "responsive" ? "hidden min-[521px]:block" : "block"
      )}
    >
      <p className="mb-1.5 border-b border-arena-border pb-1 text-xs font-normal text-arena-fg-muted">
        {label}
      </p>
      <div
        role="radiogroup"
        aria-label={groupLabel}
        className="space-y-0.5 border-l border-arena-border pl-2.5"
      >
        {options.map((option) => {
          const active = !option.href && option.id === value;
          const itemClass = cn(
            "relative flex w-full cursor-pointer items-center gap-1.5 text-left text-[13px] leading-6 whitespace-nowrap transition-colors",
            active
              ? "font-semibold text-arena-fg"
              : "text-arena-fg-muted hover:text-arena-fg"
          );

          if (option.href) {
            return (
              <Link key={option.id} href={option.href} className={itemClass}>
                <span>{option.label}</span>
                {typeof option.count === "number" && (
                  <span className="arena-mono-axis text-xs text-arena-fg-subtle">
                    {option.count}
                  </span>
                )}
              </Link>
            );
          }

          return (
            <button
              key={option.id}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => onChange(option.id)}
              className={itemClass}
            >
              {active && (
                <span
                  aria-hidden="true"
                  className="absolute -left-[13px] h-[5px] w-[5px] rounded-full bg-arena-fg"
                />
              )}
              <span>{option.label}</span>
              {typeof option.count === "number" && (
                <span className="arena-mono-axis text-xs text-arena-fg-subtle">
                  {option.count}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );

  const renderMobile = () => (
    <div
      className={cn(
        variant === "responsive" ? "min-[521px]:hidden" : "block"
      )}
    >
      <p className="mb-2 border-b border-arena-border pb-1.5 text-xs text-arena-fg-muted">
        {label}
      </p>
      <div
        role="radiogroup"
        aria-label={groupLabel}
        className="flex flex-wrap gap-2"
      >
        {options.map((option) => {
          const active = !option.href && option.id === value;
          const pillClass = cn(
            "inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-[var(--arena-radius-1)] bg-arena-surface px-3.5 text-[13px] font-medium whitespace-nowrap transition-colors",
            active
              ? "text-arena-fg"
              : "text-arena-fg-secondary hover:text-arena-fg"
          );

          if (option.href) {
            return (
              <Link key={option.id} href={option.href} className={pillClass}>
                <span>{option.label}</span>
                {typeof option.count === "number" && (
                  <span className="arena-mono-axis text-xs text-arena-fg-muted">
                    {option.count}
                  </span>
                )}
              </Link>
            );
          }

          return (
            <button
              key={option.id}
              type="button"
              role="radio"
              aria-checked={active}
              onClick={() => onChange(option.id)}
              className={pillClass}
            >
              {active && (
                <CheckCircle2
                  className="h-[14px] w-[14px] shrink-0 text-arena-fg-muted"
                  aria-hidden="true"
                />
              )}
              <span>{option.label}</span>
              {typeof option.count === "number" && (
                <span className="arena-mono-axis text-xs text-arena-fg-muted">
                  {option.count}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );

  return (
    <div className={cn("min-w-0", className)}>
      {variant !== "mobile" && renderDesktop()}
      {variant !== "desktop" && renderMobile()}
    </div>
  );
}
