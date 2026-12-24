import packageJson from "../../package.json";

/**
 * Returns the active build revision for the running loc.al container/process.
 * Prefers the Docker/CI-injected `LOC_AL_BUILD_REVISION` (short or full Git SHA),
 * falling back to `package.json` version so non-Docker dev/preview builds remain stable.
 *
 * Kept dependency-free so Server Components (like `layout.tsx`), API routes,
 * and the standalone esbuild BullMQ worker can all import it without pulling in
 * database or image-processing modules.
 */
export function getBuildRevision(
  env: Record<string, string | undefined> = process.env
): string {
  const raw = env.LOC_AL_BUILD_REVISION?.trim();
  if (raw && raw.toLowerCase() !== "unknown") {
    return raw.slice(0, 40);
  }
  return typeof packageJson.version === "string" && packageJson.version.trim()
    ? packageJson.version.trim()
    : "0.1.0";
}
