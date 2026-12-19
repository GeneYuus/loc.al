import fsSync from "node:fs";
import path from "node:path";

export const DEMO_MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB cap in preview demo mode
export const DEMO_MAX_CHANNELS = 60;
export const DEMO_MAX_BLOCKS = 400;
export const DEMO_MAX_COMMENTS_PER_BLOCK = 50;

/**
 * Returns true when explicit PostgreSQL configuration is present in the environment
 * (e.g. Docker Compose deployment). When true, demo data fallback MUST NEVER activate.
 */
export function hasConfiguredPostgresEnv(): boolean {
  return Boolean(
    process.env.DATABASE_URL?.trim() ||
      process.env.PGHOST?.trim() ||
      process.env.LOC_AL_DB_PASSWORD?.trim() ||
      process.env.ARENA_DB_PASSWORD?.trim()
  );
}

/**
 * Determines whether the lightweight local demo directory data store should be active.
 * - Explicitly disabled when LOCAL_DEMO_MODE=false.
 * - Strictly disabled whenever PostgreSQL environment variables are configured.
 * - Enabled automatically when no PostgreSQL configuration exists (e.g. preview sandbox).
 */
export function isDemoModeEnabled(): boolean {
  const override = process.env.LOCAL_DEMO_MODE?.trim().toLowerCase();
  if (override === "false" || override === "0") {
    return false;
  }
  if (hasConfiguredPostgresEnv()) {
    return false;
  }
  return true;
}

/**
 * Returns the base directory for the local demo fallback store and media files.
 */
export function getDemoBaseDir(): string {
  const custom =
    process.env.DEMO_DATA_DIR?.trim() || process.env.LOC_AL_DEMO_DIR?.trim();
  if (custom) {
    return path.resolve(custom);
  }
  return path.resolve(process.cwd(), ".loc-al-demo");
}

export function getDemoMediaDir(): string {
  return path.join(getDemoBaseDir(), "media");
}

export function getDemoStorePath(): string {
  return path.join(getDemoBaseDir(), "store.json");
}

function isWritableDirectory(dirPath: string): boolean {
  try {
    const stat = fsSync.statSync(dirPath);
    if (!stat.isDirectory()) return false;
    fsSync.accessSync(dirPath, fsSync.constants.R_OK | fsSync.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolves the active media root directory:
 * 1. Explicit `MEDIA_ROOT` env var (always respected for Docker and unit tests).
 * 2. Default `/data/media` if it already exists and is writable.
 * 3. Automatic fallback to `<DEMO_DATA_DIR || .loc-al-demo>/media` for preview / unmounted setups.
 */
export function resolveEffectiveMediaRoot(): string {
  const configured = process.env.MEDIA_ROOT?.trim();
  if (configured) {
    return path.resolve(configured);
  }

  const defaultDockerMediaRoot = path.resolve("/data/media");
  if (isWritableDirectory(defaultDockerMediaRoot)) {
    return defaultDockerMediaRoot;
  }

  return getDemoMediaDir();
}

export function getDemoRuntimeStatus(): {
  demoDataMode: boolean;
  demoMediaFallback: boolean;
  mediaRoot: string;
} {
  const mediaRoot = resolveEffectiveMediaRoot();
  const demoMediaDir = getDemoMediaDir();
  return {
    demoDataMode: isDemoModeEnabled(),
    demoMediaFallback: mediaRoot === demoMediaDir,
    mediaRoot,
  };
}
