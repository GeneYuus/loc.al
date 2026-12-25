import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { applyHeapCap, withTaskLock } from './task-lock.mjs';

const cwd = process.cwd();
const localEslintBin = path.join(cwd, 'node_modules', 'eslint', 'bin', 'eslint.js');
const extraArgs = process.argv.slice(2);
const targets = extraArgs.length > 0 ? extraArgs : ['.'];

const exitCode = withTaskLock('lint', () => {
  const env = applyHeapCap(process.env, '1024', { semiSpaceMb: '16' });
  const result = fs.existsSync(localEslintBin)
    ? spawnSync(process.execPath, [localEslintBin, ...targets], {
        stdio: 'inherit',
        env,
      })
    : spawnSync('npx', ['--no-install', 'eslint', ...targets], {
        stdio: 'inherit',
        env,
        shell: process.platform === 'win32',
      });

  if (result.error) {
    console.error('[loc.al lint] Failed to spawn eslint:', result.error);
    return 1;
  }
  return result.status ?? 1;
});

process.exit(exitCode);
