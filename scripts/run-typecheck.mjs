import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { applyHeapCap, withTaskLock } from './task-lock.mjs';

const cwd = process.cwd();
const localTscBin = path.join(cwd, 'node_modules', 'typescript', 'bin', 'tsc');
const extraArgs = process.argv.slice(2);
const tscArgs =
  extraArgs.length > 0 ? extraArgs : ['--noEmit', '--incremental', 'false'];

const exitCode = withTaskLock('typecheck', () => {
  const env = applyHeapCap(process.env, '1024', { semiSpaceMb: '16' });
  const result = fs.existsSync(localTscBin)
    ? spawnSync(process.execPath, [localTscBin, ...tscArgs], {
        stdio: 'inherit',
        env,
      })
    : spawnSync('npx', ['--no-install', 'tsc', ...tscArgs], {
        stdio: 'inherit',
        env,
        shell: process.platform === 'win32',
      });

  if (result.error) {
    console.error('[loc.al typecheck] Failed to spawn tsc:', result.error);
    return 1;
  }
  return result.status ?? 1;
});

process.exit(exitCode);
