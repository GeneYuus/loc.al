"use client";

import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Maximize2,
  Pause,
  Play,
  Repeat,
  Volume2,
  VolumeX,
} from "lucide-react";
import { ProgressiveBlockImage } from "@/components/ProgressiveBlockImage";
import { cn } from "@/lib/utils";

export interface EnhancedMediaPlayerProps {
  kind: "video" | "audio";
  url: string;
  title: string;
  fileSizeBytes?: number | null;
  mimeType?: string | null;
  posterUrl?: string | null;
}

const SPEED_OPTIONS = [0.5, 1, 1.25, 1.5, 2] as const;
const WAVEFORM_BARS = 64;
const MAX_WAVEFORM_DECODE_BYTES = 30 * 1024 * 1024; // 30 MB cap so huge 400 MB WAVs stay fast

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
  }
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

export function EnhancedMediaPlayer({
  kind,
  url,
  title,
  fileSizeBytes,
  mimeType,
  posterUrl,
}: EnhancedMediaPlayerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);

  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [speedIdx, setSpeedIdx] = useState(1); // 1x
  const [loop, setLoop] = useState(false);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  const [waveform, setWaveform] = useState<number[] | null>(null);
  const [mediaError, setMediaError] = useState(false);
  const [videoReady, setVideoReady] = useState(false);

  const getMediaEl = (): HTMLMediaElement | null =>
    kind === "video" ? videoRef.current : audioRef.current;

  // Reset state cleanly when URL changes
  const [prevUrl, setPrevUrl] = useState(url);
  if (prevUrl !== url) {
    setPrevUrl(url);
    setPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    setBufferedEnd(0);
    setWaveform(null);
    setMediaError(false);
    setVideoReady(false);
  }

  useLayoutEffect(() => {
    if (kind !== "video") return;
    const el = videoRef.current;
    if (el && el.readyState >= 2) {
      setVideoReady(true);
    }
  }, [kind, url]);

  // Decode lightweight static waveform peaks for audio tracks <= 30 MB
  useEffect(() => {
    if (kind !== "audio") return;
    if (fileSizeBytes && fileSizeBytes > MAX_WAVEFORM_DECODE_BYTES) return;
    if (typeof window === "undefined") return;

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return;

    const controller = new AbortController();
    let audioCtx: AudioContext | null = null;

    fetch(url, { signal: controller.signal })
      .then((res) => (res.ok ? res.arrayBuffer() : null))
      .then(async (buf) => {
        if (!buf || controller.signal.aborted) return;
        audioCtx = new AudioCtx();
        const decoded = await audioCtx.decodeAudioData(buf);
        if (controller.signal.aborted) return;
        const channel = decoded.getChannelData(0);
        const blockSize = Math.max(1, Math.floor(channel.length / WAVEFORM_BARS));
        const peaks: number[] = [];
        let maxPeak = 0.01;
        for (let i = 0; i < WAVEFORM_BARS; i++) {
          const start = i * blockSize;
          const end = Math.min(channel.length, start + blockSize);
          let sum = 0;
          const step = Math.max(1, Math.floor((end - start) / 64));
          let count = 0;
          for (let j = start; j < end; j += step) {
            sum += Math.abs(channel[j]);
            count++;
          }
          const avg = count > 0 ? sum / count : 0;
          if (avg > maxPeak) maxPeak = avg;
          peaks.push(avg);
        }
        setWaveform(peaks.map((p) => Math.max(0.12, p / maxPeak)));
      })
      .catch(() => {
        // Unsupported codec for Web Audio decode or aborted; fall back quietly
      })
      .finally(() => {
        if (audioCtx) {
          void audioCtx.close().catch(() => undefined);
        }
      });

    return () => {
      controller.abort();
      if (audioCtx) {
        void audioCtx.close().catch(() => undefined);
      }
    };
  }, [fileSizeBytes, kind, url]);

  const togglePlay = () => {
    const el = getMediaEl();
    if (!el) return;
    if (el.paused) {
      void el.play().catch(() => undefined);
    } else {
      el.pause();
    }
  };

  const handleSeek = (ratio: number) => {
    const el = getMediaEl();
    if (!el || !Number.isFinite(duration) || duration <= 0) return;
    const clamped = Math.max(0, Math.min(1, ratio));
    el.currentTime = clamped * duration;
    setCurrentTime(el.currentTime);
  };

  const cycleSpeed = () => {
    const nextIdx = (speedIdx + 1) % SPEED_OPTIONS.length;
    setSpeedIdx(nextIdx);
    const el = getMediaEl();
    if (el) el.playbackRate = SPEED_OPTIONS[nextIdx];
  };

  const toggleLoop = () => {
    const next = !loop;
    setLoop(next);
    const el = getMediaEl();
    if (el) el.loop = next;
  };

  const toggleMute = () => {
    const next = !muted;
    setMuted(next);
    const el = getMediaEl();
    if (el) el.muted = next;
  };

  const handleVolumeChange = (nextVol: number) => {
    setVolume(nextVol);
    setMuted(nextVol === 0);
    const el = getMediaEl();
    if (el) {
      el.volume = nextVol;
      el.muted = nextVol === 0;
    }
  };

  const handleFullscreen = () => {
    const el = videoRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => undefined);
    } else if (el.requestFullscreen) {
      void el.requestFullscreen().catch(() => undefined);
    }
  };

  const progressRatio = duration > 0 ? Math.min(1, currentTime / duration) : 0;
  const bufferedRatio = duration > 0 ? Math.min(1, bufferedEnd / duration) : 0;

  const updateBuffered = (el: HTMLMediaElement) => {
    if (el.buffered.length > 0) {
      setBufferedEnd(el.buffered.end(el.buffered.length - 1));
    }
  };

  return (
    <div
      className={cn(
        "flex w-full flex-col border border-arena-border bg-arena-bg",
        kind === "video" ? "max-w-3xl" : "max-w-xl"
      )}
    >
      {/* Media Viewport */}
      {kind === "video" ? (
        <div
          className={cn(
            "relative flex w-full items-center justify-center overflow-hidden bg-black",
            !videoReady && !mediaError ? "min-h-[220px]" : ""
          )}
        >
          {posterUrl && !mediaError && (
            <div
              aria-hidden="true"
              className={cn(
                "pointer-events-none absolute inset-0 flex items-center justify-center transition-opacity duration-[260ms] ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none",
                videoReady ? "opacity-0" : "opacity-100"
              )}
            >
              <ProgressiveBlockImage
                src={posterUrl}
                alt=""
                priority
                className="max-h-[64dvh] w-full object-contain"
              />
            </div>
          )}
          <video
            ref={videoRef}
            src={url}
            poster={posterUrl ?? undefined}
            playsInline
            onClick={togglePlay}
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onEnded={() => setPlaying(false)}
            onLoadedMetadata={(e) => {
              setDuration(e.currentTarget.duration || 0);
              e.currentTarget.playbackRate = SPEED_OPTIONS[speedIdx];
            }}
            onLoadedData={() => setVideoReady(true)}
            onCanPlay={() => setVideoReady(true)}
            onTimeUpdate={(e) => {
              setCurrentTime(e.currentTarget.currentTime);
              updateBuffered(e.currentTarget);
            }}
            onProgress={(e) => updateBuffered(e.currentTarget)}
            onError={() => {
              setMediaError(true);
              setVideoReady(true);
            }}
            className={cn(
              "relative z-[1] max-h-[64dvh] w-full cursor-pointer object-contain transition-opacity duration-[240ms] ease-[cubic-bezier(0.2,0,0,1)] motion-reduce:transition-none",
              videoReady || mediaError ? "opacity-100" : "opacity-0"
            )}
          />
          {mediaError && (
            <div className="absolute inset-0 z-[2] flex items-center justify-center bg-arena-bg/95 p-6 text-center text-xs text-arena-fg-muted">
              Browser cannot decode this video codec inline. Download the original file below.
            </div>
          )}
        </div>
      ) : (
        <div className="px-6 pt-6 pb-4">
          <audio
            ref={audioRef}
            src={url}
            preload="metadata"
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onEnded={() => setPlaying(false)}
            onLoadedMetadata={(e) => {
              setDuration(e.currentTarget.duration || 0);
              e.currentTarget.playbackRate = SPEED_OPTIONS[speedIdx];
            }}
            onTimeUpdate={(e) => {
              setCurrentTime(e.currentTarget.currentTime);
              updateBuffered(e.currentTarget);
            }}
            onProgress={(e) => updateBuffered(e.currentTarget)}
            onError={() => setMediaError(true)}
          />
          <div className="mb-4 flex items-baseline justify-between gap-3">
            <p className="truncate text-sm font-medium text-arena-fg">{title}</p>
            {mimeType && (
              <span className="arena-mono-axis shrink-0 text-[10px] uppercase text-arena-fg-subtle">
                {mimeType.replace(/^audio\//, "")}
              </span>
            )}
          </div>

          {mediaError ? (
            <p className="py-6 text-center text-xs text-arena-fg-muted">
              Browser cannot decode this audio codec inline. Download the original file below.
            </p>
          ) : waveform ? (
            <div
              role="slider"
              tabIndex={0}
              aria-label="Audio waveform position"
              aria-valuemin={0}
              aria-valuemax={Math.round(duration)}
              aria-valuenow={Math.round(currentTime)}
              onClick={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                handleSeek((e.clientX - rect.left) / rect.width);
              }}
              onKeyDown={(e) => {
                if (e.key === "ArrowLeft") {
                  e.preventDefault();
                  handleSeek(
                    duration > 0 ? Math.max(0, (currentTime - 5) / duration) : 0
                  );
                } else if (e.key === "ArrowRight") {
                  e.preventDefault();
                  handleSeek(
                    duration > 0 ? Math.min(1, (currentTime + 5) / duration) : 0
                  );
                }
              }}
              className="flex h-16 w-full cursor-pointer items-end gap-[2px] py-1"
            >
              {waveform.map((peak, idx) => {
                const barRatio = idx / waveform.length;
                const played = barRatio <= progressRatio;
                return (
                  <div
                    key={idx}
                    style={{ height: `${Math.round(peak * 100)}%` }}
                    className={cn(
                      "flex-1 transition-colors",
                      played ? "bg-arena-fg" : "bg-arena-border-strong"
                    )}
                  />
                );
              })}
            </div>
          ) : (
            <div className="py-4">
              <div
                onClick={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  handleSeek((e.clientX - rect.left) / rect.width);
                }}
                className="relative h-1.5 w-full cursor-pointer bg-arena-border"
              >
                <div
                  style={{ transform: `scaleX(${bufferedRatio})` }}
                  className="absolute inset-0 origin-left bg-arena-fg-subtle/35"
                />
                <div
                  style={{ transform: `scaleX(${progressRatio})` }}
                  className="absolute inset-0 origin-left bg-arena-fg"
                />
              </div>
            </div>
          )}
        </div>
      )}

      {/* Video Scrubber Strip */}
      {kind === "video" && (
        <div
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            handleSeek((e.clientX - rect.left) / rect.width);
          }}
          className="relative h-1.5 w-full cursor-pointer bg-arena-border"
        >
          <div
            style={{ transform: `scaleX(${bufferedRatio})` }}
            className="absolute inset-0 origin-left bg-arena-fg-subtle/35"
          />
          <div
            style={{ transform: `scaleX(${progressRatio})` }}
            className="absolute inset-0 origin-left bg-arena-fg"
          />
        </div>
      )}

      {/* Monochrome Transport Controls */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-arena-border px-3.5 py-2 text-xs text-arena-fg-muted">
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={togglePlay}
            aria-label={playing ? "Pause" : "Play"}
            className="inline-flex h-7 w-7 cursor-pointer items-center justify-center border border-arena-border text-arena-fg transition-colors hover:border-arena-border-strong"
          >
            {playing ? (
              <Pause className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <Play className="h-3.5 w-3.5" aria-hidden="true" />
            )}
          </button>

          <span className="arena-mono-axis text-[11px] text-arena-fg-secondary">
            {formatTime(currentTime)} / {formatTime(duration)}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={cycleSpeed}
            title="Playback speed"
            className="arena-mono-axis cursor-pointer border border-arena-border px-1.5 py-0.5 text-[11px] text-arena-fg-muted transition-colors hover:border-arena-border-strong hover:text-arena-fg"
          >
            {SPEED_OPTIONS[speedIdx]}×
          </button>

          <button
            type="button"
            onClick={toggleLoop}
            aria-pressed={loop}
            title="Toggle loop"
            aria-label="Toggle loop"
            className={cn(
              "cursor-pointer border p-1 transition-colors",
              loop
                ? "border-arena-fg bg-arena-surface text-arena-fg"
                : "border-arena-border text-arena-fg-muted hover:text-arena-fg"
            )}
          >
            <Repeat className="h-3 w-3" aria-hidden="true" />
          </button>

          <div className="hidden items-center gap-1.5 sm:flex">
            <button
              type="button"
              onClick={toggleMute}
              aria-label={muted ? "Unmute" : "Mute"}
              className="cursor-pointer p-1 text-arena-fg-muted transition-colors hover:text-arena-fg"
            >
              {muted || volume === 0 ? (
                <VolumeX className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </button>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={muted ? 0 : volume}
              onChange={(e) => handleVolumeChange(Number(e.target.value))}
              aria-label="Volume"
              className="w-16 accent-[var(--arena-fg)]"
            />
          </div>

          {kind === "video" && (
            <button
              type="button"
              onClick={handleFullscreen}
              aria-label="Fullscreen video"
              title="Fullscreen"
              className="cursor-pointer border border-arena-border p-1 text-arena-fg-muted transition-colors hover:border-arena-border-strong hover:text-arena-fg"
            >
              <Maximize2 className="h-3 w-3" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
