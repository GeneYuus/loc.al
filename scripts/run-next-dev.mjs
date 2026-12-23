import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { applyHeapCap } from './task-lock.mjs';

// Override container-default --max-old-space-size=3072 + --enable-source-maps while giving
// Next.js 15 dev Webpack compilation enough heap headroom (1536 MB) across all 50+ components
// so cold start and multi-route navigation never OOM-crash in 4 GB / 0-swap containers.
const env = applyHeapCap(process.env, '1536');

const localNextBin = path.join(process.cwd(), 'node_modules', 'next', 'dist', 'bin', 'next');
const args = process.argv.slice(2);

const child = fs.existsSync(localNextBin)
  ? spawn(process.execPath, [localNextBin, 'dev', ...args], {
      stdio: 'inherit',
      env,
    })
  : spawn('npx', ['--no-install', 'next', 'dev', ...args], {
      stdio: 'inherit',
      env,
      shell: process.platform === 'win32',
    });

const forwardSignal = (signal) => {
  if (!child.killed) {
    child.kill(signal);
  }
};

process.on('SIGINT', () => forwardSignal('SIGINT'));
process.on('SIGTERM', () => forwardSignal('SIGTERM'));

child.on('error', (error) => {
  console.error('[loc.al dev] Failed to spawn next dev:', error);
  process.exit(1);
});

child.on('exit', (code, signal) => {
  if (signal) {
    process.exit(signal === 'SIGINT' ? 130 : 143);
  }
  process.exit(code ?? 1);
});
