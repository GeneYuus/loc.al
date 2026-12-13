import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const isDockerBuild = process.env.LOCAL_DOCKER_BUILD === 'true';
const cwd = process.cwd();
const isolatedDistDir = '.next-build';
const isolatedDistAbs = path.join(cwd, isolatedDistDir);

function withHeapCap(baseEnv, heapMb) {
  const nextEnv = { ...baseEnv, NEXT_TELEMETRY_DISABLED: '1' };
  if (!nextEnv.NODE_OPTIONS || !nextEnv.NODE_OPTIONS.includes('--max-old-space-size')) {
    nextEnv.NODE_OPTIONS = [nextEnv.NODE_OPTIONS, `--max-old-space-size=${heapMb}`]
      .filter(Boolean)
      .join(' ');
  }
  return nextEnv;
}

function runNodeBin(binPath, fallbackCmd, args, env) {
  if (fs.existsSync(binPath)) {
    return spawnSync(process.execPath, [binPath, ...args], {
      stdio: 'inherit',
      env,
    });
  }
  return spawnSync('npx', ['--no-install', fallbackCmd, ...args], {
    stdio: 'inherit',
    env,
    shell: process.platform === 'win32',
  });
}

function cleanupIsolatedDist() {
  if (!isDockerBuild) {
    try {
      fs.rmSync(isolatedDistAbs, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup
    }
  }
}

const localTscBin = path.join(cwd, 'node_modules', 'typescript', 'bin', 'tsc');
const localNextBin = path.join(cwd, 'node_modules', 'next', 'dist', 'bin', 'next');
const extraArgs = process.argv.slice(2);

if (isDockerBuild) {
  // Full production Docker build: output='standalone', .next distDir, 4GB+ heap
  const dockerEnv = withHeapCap(process.env, '4096');
  const buildResult = runNodeBin(localNextBin, 'next', ['build', ...extraArgs], dockerEnv);
  if (buildResult.error) {
    console.error('[loc.al build] Failed to spawn Docker next build:', buildResult.error);
    process.exit(1);
  }
  process.exit(buildResult.status ?? 1);
}

// Memory-safe preview build:
// 1. Run strict TypeScript check sequentially FIRST so tsc exits & frees 100% of its RAM before Webpack starts.
// 2. Build into an isolated `.next-build` directory (never corrupting the live dev server's `.next/`).
// 3. Skip duplicate in-process `tsc` and `output: 'standalone'` NFT file tracing in preview.
// 4. Delete `.next-build` immediately afterward to reclaim memory-backed tmpfs RAM.
const tscEnv = withHeapCap(process.env, '768');
const tscResult = runNodeBin(localTscBin, 'tsc', ['--noEmit'], tscEnv);
if (tscResult.error) {
  console.error('[loc.al build] Failed to spawn tsc:', tscResult.error);
  process.exit(1);
}
if ((tscResult.status ?? 1) !== 0) {
  process.exit(tscResult.status ?? 1);
}

cleanupIsolatedDist();

try {
  const buildEnv = withHeapCap(
    {
      ...process.env,
      NEXT_DIST_DIR: isolatedDistDir,
      SKIP_NEXT_TYPECHECK: 'true',
    },
    '1024'
  );
  const buildResult = runNodeBin(localNextBin, 'next', ['build', ...extraArgs], buildEnv);
  if (buildResult.error) {
    console.error('[loc.al build] Failed to spawn preview next build:', buildResult.error);
    process.exit(1);
  }
  process.exitCode = buildResult.status ?? 1;
} finally {
  cleanupIsolatedDist();
}
