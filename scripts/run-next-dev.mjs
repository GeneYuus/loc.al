import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const env = { ...process.env };
env.NEXT_TELEMETRY_DISABLED = env.NEXT_TELEMETRY_DISABLED || '1';

// Cap dev server V8 heap so idle preview runtime stays lean (~450-650 MB instead of 1.6 GB+),
// leaving ample RAM headroom for builds and interactive requests in 4 GB containers.
if (!env.NODE_OPTIONS || !env.NODE_OPTIONS.includes('--max-old-space-size')) {
  env.NODE_OPTIONS = [env.NODE_OPTIONS, '--max-old-space-size=768']
    .filter(Boolean)
    .join(' ');
}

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
