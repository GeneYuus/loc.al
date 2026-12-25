import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { applyHeapCap, withTaskLock } from './task-lock.mjs';

const isDockerBuild = process.env.LOCAL_DOCKER_BUILD === 'true';
const cwd = process.cwd();
const isolatedDistDir = '.next-build';
const isolatedDistAbs = path.join(cwd, isolatedDistDir);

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
  const dockerEnv = applyHeapCap(process.env, process.env.NODE_BUILD_HEAP_MB || '4096', {
    stripSourceMaps: false,
    semiSpaceMb: null,
  });
  const buildResult = runNodeBin(localNextBin, 'next', ['build', ...extraArgs], dockerEnv);
  if (buildResult.error) {
    console.error('[loc.al build] Failed to spawn Docker next build:', buildResult.error);
    process.exit(1);
  }
  process.exit(buildResult.status ?? 1);
}

// Memory-safe, lock-serialized preview build:
// 1. Acquire shared verify lock so concurrent `typecheck`, `test`, `lint`, and `build` never overlap in RAM.
// 2. Enforce real V8 heap caps + compact semi-space (overriding container-default --max-old-space-size=3072).
// 3. Run strict TypeScript check sequentially FIRST (`--incremental false`) so tsc exits & frees 100% of its RAM before Webpack starts.
// 4. Build into an isolated `.next-build` directory (never corrupting the live dev server's `.next/`).
// 5. Delete `.next-build` immediately afterward to reclaim memory-backed tmpfs RAM.
const exitCode = withTaskLock('build', () => {
  cleanupIsolatedDist();

  const tscEnv = applyHeapCap(process.env, '1024', { semiSpaceMb: '16' });
  const tscResult = runNodeBin(
    localTscBin,
    'tsc',
    ['--noEmit', '--incremental', 'false'],
    tscEnv
  );
  if (tscResult.error) {
    console.error('[loc.al build] Failed to spawn tsc:', tscResult.error);
    return 1;
  }
  if ((tscResult.status ?? 1) !== 0) {
    return tscResult.status ?? 1;
  }

  try {
    const buildEnv = applyHeapCap(
      {
        ...process.env,
        NODE_ENV: 'production',
        NEXT_DIST_DIR: isolatedDistDir,
        SKIP_NEXT_TYPECHECK: 'true',
      },
      '1152',
      { semiSpaceMb: '16' }
    );
    const buildResult = runNodeBin(localNextBin, 'next', ['build', ...extraArgs], buildEnv);
    if (buildResult.error) {
      console.error('[loc.al build] Failed to spawn preview next build:', buildResult.error);
      return 1;
    }
    return buildResult.status ?? 1;
  } finally {
    cleanupIsolatedDist();
  }
});

process.exit(exitCode);
