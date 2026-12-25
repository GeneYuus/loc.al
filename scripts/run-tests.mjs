import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { applyHeapCap, withTaskLock } from './task-lock.mjs';

const cwd = process.cwd();
const extraArgs = process.argv.slice(2);

function discoverDefaultTestFiles() {
  const libDir = path.join(cwd, 'src', 'lib');
  if (!fs.existsSync(libDir)) return [];
  return fs
    .readdirSync(libDir)
    .filter((name) => name.endsWith('.test.ts'))
    .sort()
    .map((name) => path.join('src', 'lib', name));
}

const targets = extraArgs.length > 0 ? extraArgs : discoverDefaultTestFiles();

const exitCode = withTaskLock('test', () => {
  const env = applyHeapCap(process.env, '1024', { semiSpaceMb: '16' });
  const result = spawnSync('bun', ['test', '--conditions=react-server', ...targets], {
    stdio: 'inherit',
    env,
    shell: process.platform === 'win32',
  });

  if (result.error) {
    console.error('[loc.al test] Failed to spawn bun test:', result.error);
    return 1;
  }
  return result.status ?? 1;
});

process.exit(exitCode);
