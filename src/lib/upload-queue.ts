export const CLIENT_MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
export const DEFAULT_UPLOAD_CONCURRENCY = 3;

export const ACCEPTED_UPLOAD_FILE_TYPES =
  ".avif,.heic,.heif,.webp,.webm,.mov,.m4a,.wav,.ogg,.flac,.pdf,.md,.txt,image/*,video/*,audio/*";

export interface UploadProgressState {
  total: number;
  completed: number;
  failed: number;
}

export interface ParsedApiJsonResult<T> {
  ok: boolean;
  status: number;
  data: T | null;
  error: string | null;
}

/**
 * Validates a file on the client before starting a multipart upload.
 * Rejects empty (0-byte) files and files exceeding `maxBytes` (default 50 MB).
 */
export function validateUploadFile(
  file: { name: string; size: number },
  maxBytes: number = CLIENT_MAX_UPLOAD_BYTES
): string | null {
  const label = file.name?.trim() || "File";
  if (!Number.isFinite(file.size) || file.size <= 0) {
    return `${label} is empty and cannot be uploaded.`;
  }
  if (file.size > maxBytes) {
    const maxMb = Math.max(1, Math.round(maxBytes / (1024 * 1024)));
    return `${label} exceeds the ${maxMb} MB upload limit.`;
  }
  return null;
}

/**
 * Safely parses an API response body as JSON without throwing `SyntaxError`
 * when a reverse proxy returns an HTML 413 / 502 / 504 page or empty response.
 */
export async function parseApiJsonSafe<T>(
  res: Response
): Promise<ParsedApiJsonResult<T>> {
  let rawText = "";
  try {
    rawText = await res.text();
  } catch {
    return {
      ok: false,
      status: res.status,
      data: null,
      error: `Failed to read server response (HTTP ${res.status}).`,
    };
  }

  let parsed: T | null = null;
  if (rawText.trim().length > 0) {
    try {
      parsed = JSON.parse(rawText) as T;
    } catch {
      parsed = null;
    }
  }

  if (res.ok) {
    return {
      ok: true,
      status: res.status,
      data: parsed,
      error: null,
    };
  }

  const parsedError =
    parsed &&
    typeof parsed === "object" &&
    "error" in parsed &&
    typeof (parsed as { error?: unknown }).error === "string" &&
    (parsed as { error: string }).error.trim().length > 0
      ? (parsed as { error: string }).error.trim()
      : null;

  if (parsedError) {
    return {
      ok: false,
      status: res.status,
      data: parsed,
      error: parsedError,
    };
  }

  if (res.status === 413) {
    return {
      ok: false,
      status: res.status,
      data: parsed,
      error: "File exceeds the server upload size limit (HTTP 413).",
    };
  }

  if (res.status === 502 || res.status === 503 || res.status === 504) {
    return {
      ok: false,
      status: res.status,
      data: parsed,
      error: `Server temporarily unavailable (HTTP ${res.status}).`,
    };
  }

  return {
    ok: false,
    status: res.status,
    data: parsed,
    error: `Request failed (HTTP ${res.status}).`,
  };
}

export type QueueItemResult<R> =
  | { ok: true; value: R }
  | { ok: false; error: unknown };

/**
 * Processes items with bounded concurrency (default 3) while preserving
 * result index ordering and returning a discriminated settled result per item
 * so a single worker failure never aborts remaining items or leaks untyped errors.
 */
export async function runBoundedQueue<T, R>(
  items: readonly T[],
  concurrency: number = DEFAULT_UPLOAD_CONCURRENCY,
  worker: (item: T, index: number) => Promise<R>
): Promise<QueueItemResult<R>[]> {
  if (items.length === 0) {
    return [];
  }

  const normalizedConcurrency =
    Number.isFinite(concurrency) && concurrency >= 1
      ? Math.floor(concurrency)
      : DEFAULT_UPLOAD_CONCURRENCY;
  const workerCount = Math.min(normalizedConcurrency, items.length);
  const results = new Array<QueueItemResult<R>>(items.length);
  let nextIndex = 0;

  const runWorker = async (): Promise<void> => {
    while (true) {
      const index = nextIndex;
      if (index >= items.length) {
        return;
      }
      nextIndex += 1;
      try {
        const value = await worker(items[index], index);
        results[index] = { ok: true, value };
      } catch (error) {
        results[index] = { ok: false, error };
      }
    }
  };

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}

/**
 * Computes a clamped 0-100 upload progress percentage.
 * Applies a minimum 8% initial floor as soon as a batch starts so the toast
 * hairline progress bar visibly activates immediately on drop.
 */
export function computeUploadProgress(state: UploadProgressState): number {
  const total = Math.max(0, Math.floor(state.total));
  if (total === 0) {
    return 0;
  }

  const settled =
    Math.max(0, Math.floor(state.completed)) +
    Math.max(0, Math.floor(state.failed));

  if (settled === 0) {
    return 8;
  }

  const pct = Math.round((settled / total) * 100);
  return Math.min(100, Math.max(8, pct));
}
