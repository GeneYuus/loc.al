import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { applyHeapCap } from './task-lock.mjs';

// Override container-default --max-old-space-size=3072 + --enable-source-maps so idle
// preview dev server stays lean while giving cold-start route compilation enough headroom,
// leaving ample RAM for tests, linting, and builds in 4 GB / 0-swap containers.
const env = applyHeapCap(process.env, '768');

const localNextBin = path.join(process.cwd(), 'node_modules', 'next', 'dist', 'bin', 'next');
const args = process.argv.slice(2);

const result = fs.existsSync(localNextBin)
  ? spawnSync(process.execPath, [localNextBin, 'dev', ...args], {
      stdio: 'inherit',
      env,
    })
  : spawnSync('npx', ['--no-install', 'next', 'dev', ...args], {
      stdio: 'inherit',
      env,
      shell: process.platform === 'win32',
    });

if (result.error) {
  console.error('[loc.al dev] Failed to spawn next dev:', result.error);
  process.exit(1);
}

process.exit(result.status ?? 1);
