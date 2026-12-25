import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const LOCK_PATH = path.join(os.tmpdir(), 'loc-al-verify.lock');
const STALE_LOCK_MS = 10 * 60 * 1000;
const POLL_INTERVAL_MS = 150;
const MAX_WAIT_MS = 10 * 60 * 1000;

/**
 * Enforces an explicit V8 heap cap even when the host container pre-populates
 * NODE_OPTIONS with a larger `--max-old-space-size=3072` or `--enable-source-maps`,
 * while preserving container-injected flags such as `--require=...` and `--disable-warning=...`.
 */
export function applyHeapCap(baseEnv, heapMb, options = {}) {
  const stripSourceMaps = options.stripSourceMaps !== false;
  const semiSpaceMb =
    options.semiSpaceMb === undefined ? '16' : options.semiSpaceMb;
  const raw = String(baseEnv.NODE_OPTIONS || '').trim();
  const tokens = raw ? raw.split(/\s+/).filter(Boolean) : [];
  const filtered = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token === '--max-old-space-size' || token === '--max-semi-space-size') {
      // Skip separate value token as well
      i += 1;
      continue;
    }
    if (
      token.startsWith('--max-old-space-size=') ||
      token.startsWith('--max-semi-space-size=')
    ) {
      continue;
    }
    if (stripSourceMaps && token === '--enable-source-maps') {
      continue;
    }
    filtered.push(token);
  }

  filtered.push(`--max-old-space-size=${heapMb}`);
  if (semiSpaceMb !== null && semiSpaceMb !== false && String(semiSpaceMb).trim()) {
    filtered.push(`--max-semi-space-size=${semiSpaceMb}`);
  }

  return {
    ...baseEnv,
    NEXT_TELEMETRY_DISABLED: baseEnv.NEXT_TELEMETRY_DISABLED || '1',
    NODE_OPTIONS: filtered.join(' '),
  };
}

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === 'EPERM');
  }
}

function tryClearStaleLock() {
  try {
    const raw = fs.readFileSync(LOCK_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    const pid = Number(parsed?.pid);
    const startedAt = Number(parsed?.startedAt || 0);
    const ageMs = Date.now() - startedAt;
    if (!isProcessAlive(pid) || ageMs > STALE_LOCK_MS) {
      fs.unlinkSync(LOCK_PATH);
      return true;
    }
    return false;
  } catch (err) {
    if (err && err.code === 'ENOENT') return true;
    try {
      const stat = fs.statSync(LOCK_PATH);
      if (Date.now() - stat.mtimeMs > STALE_LOCK_MS) {
        fs.unlinkSync(LOCK_PATH);
        return true;
      }
    } catch {
      return true;
    }
    return false;
  }
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Serializes heavy verification commands (`lint` and `build`) in memory-constrained
 * containers so parallel invocations never spike combined RAM past 4 GB / 0 swap.
 */
export function withTaskLock(label, fn) {
  if (process.env.LOCAL_DOCKER_BUILD === 'true' || process.env.SKIP_TASK_LOCK === 'true') {
    return fn();
  }

  const deadline = Date.now() + MAX_WAIT_MS;
  let acquired = false;
  let loggedWait = false;

  while (Date.now() < deadline) {
    try {
      const fd = fs.openSync(LOCK_PATH, 'wx');
      const payload = JSON.stringify({
        pid: process.pid,
        label,
        startedAt: Date.now(),
      });
      fs.writeFileSync(fd, payload, 'utf8');
      fs.closeSync(fd);
      acquired = true;
      break;
    } catch (err) {
      if (!err || err.code !== 'EEXIST') {
        return fn();
      }
      if (tryClearStaleLock()) {
        continue;
      }
      if (!loggedWait) {
        loggedWait = true;
        console.log(`[loc.al ${label}] Waiting for another verification task to finish...`);
      }
      sleepSync(POLL_INTERVAL_MS);
    }
  }

  if (!acquired) {
    console.warn(`[loc.al ${label}] Lock wait timed out; clearing lock and proceeding.`);
    try {
      fs.unlinkSync(LOCK_PATH);
    } catch {
      // ignore
    }
  }

  const release = () => {
    try {
      const raw = fs.readFileSync(LOCK_PATH, 'utf8');
      const parsed = JSON.parse(raw);
      if (Number(parsed?.pid) === process.pid) {
        fs.unlinkSync(LOCK_PATH);
      }
    } catch {
      // Already released or replaced
    }
  };

  const onSignal = (signal) => {
    release();
    process.exit(signal === 'SIGINT' ? 130 : 143);
  };

  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  try {
    return fn();
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    release();
  }
}
