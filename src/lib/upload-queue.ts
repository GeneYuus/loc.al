export const CLIENT_MAX_UPLOAD_BYTES = 500 * 1024 * 1024;
export const DEFAULT_UPLOAD_CONCURRENCY = 3;

export const ACCEPTED_UPLOAD_FILE_TYPES =
  ".gif,.avif,.heic,.heif,.webp,.tiff,.tif,.bmp,.ico,.jxl,.psd,.svg,.mp4,.webm,.mov,.mkv,.avi,.mp3,.m4a,.wav,.ogg,.flac,.aiff,.aac,.mid,.pdf,.epub,.zip,.cbz,.gz,.7z,.docx,.xlsx,.pptx,.rtf,.json,.geojson,.csv,.tsv,.yaml,.yml,.xml,.toml,.woff,.woff2,.ttf,.otf,.glb,.gltf,.obj,.stl,.md,.txt,.css,.srt,.vtt,.ics,image/*,video/*,audio/*,*/*";

export interface UploadProgressState {
  total: number;
  completed: number;
  failed: number;
  bytesLoaded?: number;
  bytesTotal?: number;
}

export interface ParsedApiJsonResult<T> {
  ok: boolean;
  status: number;
  data: T | null;
  error: string | null;
}

/**
 * Validates a file on the client before starting an upload.
 * Rejects empty (0-byte) files and files exceeding `maxBytes` (default 500 MB).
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

  return parseRawJsonResponse<T>(res.ok, res.status, rawText);
}

export function parseRawJsonResponse<T>(
  ok: boolean,
  status: number,
  rawText: string
): ParsedApiJsonResult<T> {
  let parsed: T | null = null;
  if (rawText.trim().length > 0) {
    try {
      parsed = JSON.parse(rawText) as T;
    } catch {
      parsed = null;
    }
  }

  if (ok) {
    return {
      ok: true,
      status,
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
      status,
      data: parsed,
      error: parsedError,
    };
  }

  if (status === 413) {
    return {
      ok: false,
      status,
      data: parsed,
      error: "File exceeds the server upload size limit (HTTP 413).",
    };
  }

  if (status === 502 || status === 503 || status === 504) {
    return {
      ok: false,
      status,
      data: parsed,
      error: `Server temporarily unavailable (HTTP ${status}).`,
    };
  }

  return {
    ok: false,
    status,
    data: parsed,
    error: `Request failed (HTTP ${status}).`,
  };
}

/**
 * Streams a File directly to `POST /api/blocks/upload` as raw binary with
 * real-time byte-level upload progress (supports up to 500 MB without multipart
 * memory buffering on the server).
 */
export function streamUploadFileWithProgress<T>(params: {
  file: File;
  channelId?: string | null;
  title?: string | null;
  descriptionMd?: string | null;
  altText?: string | null;
  onProgress?: (loaded: number, total: number) => void;
}): Promise<ParsedApiJsonResult<T>> {
  const { file, channelId, title, descriptionMd, altText, onProgress } = params;

  return new Promise<ParsedApiJsonResult<T>>((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/blocks/upload", true);
    xhr.withCredentials = true;
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.setRequestHeader("X-Requested-With", "XMLHttpRequest");
    xhr.setRequestHeader("X-File-Name", encodeURIComponent(file.name || "upload.bin"));
    if (channelId) {
      xhr.setRequestHeader("X-Channel-Id", channelId);
    }
    if (title?.trim()) {
      xhr.setRequestHeader("X-Block-Title", encodeURIComponent(title.trim()));
    }
    if (descriptionMd?.trim()) {
      xhr.setRequestHeader(
        "X-Block-Description",
        encodeURIComponent(descriptionMd.trim())
      );
    }
    if (altText?.trim()) {
      xhr.setRequestHeader("X-Block-Alt", encodeURIComponent(altText.trim()));
    }

    xhr.upload.onprogress = (evt) => {
      if (onProgress && evt.lengthComputable) {
        onProgress(evt.loaded, evt.total);
      } else if (onProgress && file.size > 0) {
        onProgress(Math.min(evt.loaded, file.size), file.size);
      }
    };

    xhr.onload = () => {
      const ok = xhr.status >= 200 && xhr.status < 300;
      if (ok && onProgress) {
        onProgress(file.size, file.size);
      }
      resolve(parseRawJsonResponse<T>(ok, xhr.status, xhr.responseText || ""));
    };

    xhr.onerror = () => {
      resolve({
        ok: false,
        status: 0,
        data: null,
        error: "Network error while uploading file.",
      });
    };

    xhr.onabort = () => {
      resolve({
        ok: false,
        status: 0,
        data: null,
        error: "Upload cancelled.",
      });
    };

    xhr.send(file);
  });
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
 * Uses real byte-level progress when `bytesTotal > 0`, falling back to
 * settled file count with a minimum 8% initial floor as soon as a batch starts.
 */
export function computeUploadProgress(state: UploadProgressState): number {
  const total = Math.max(0, Math.floor(state.total));
  if (total === 0) {
    return 0;
  }

  const settled =
    Math.max(0, Math.floor(state.completed)) +
    Math.max(0, Math.floor(state.failed));

  if (settled >= total) {
    return 100;
  }

  if (
    typeof state.bytesTotal === "number" &&
    state.bytesTotal > 0 &&
    typeof state.bytesLoaded === "number" &&
    state.bytesLoaded > 0
  ) {
    // Cap byte transfer at 96% until server finishes hashing/previewing and responds
    const bytePct = Math.round((state.bytesLoaded / state.bytesTotal) * 96);
    return Math.min(96, Math.max(8, bytePct));
  }

  if (settled === 0) {
    return 8;
  }

  const pct = Math.round((settled / total) * 100);
  return Math.min(100, Math.max(8, pct));
}
