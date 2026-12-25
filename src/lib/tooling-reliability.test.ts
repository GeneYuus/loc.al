import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { pathToFileURL } from "node:url";

const REPO_ROOT = process.cwd();

describe("Container RAM-Safety, ESLint Isolation & Verification Lock Hardening", () => {
  it("overrides pre-set host --max-old-space-size and strips --enable-source-maps while preserving preload flags", async () => {
    const mod = (await import(
      pathToFileURL(path.join(REPO_ROOT, "scripts/task-lock.mjs")).href
    )) as {
      applyHeapCap: (
        env: Record<string, string | undefined>,
        heapMb: string,
        options?: { stripSourceMaps?: boolean }
      ) => Record<string, string>;
    };

    const result = mod.applyHeapCap(
      {
        NODE_OPTIONS:
          "--max-old-space-size=3072 --disable-warning=UNDICI-EHPA --require=/tmp/proxy.cjs --enable-source-maps",
      },
      "512"
    );

    assert.equal(result.NEXT_TELEMETRY_DISABLED, "1");
    assert.ok(result.NODE_OPTIONS.includes("--max-old-space-size=512"));
    assert.ok(!result.NODE_OPTIONS.includes("--max-old-space-size=3072"));
    assert.ok(!result.NODE_OPTIONS.includes("--enable-source-maps"));
    assert.ok(result.NODE_OPTIONS.includes("--require=/tmp/proxy.cjs"));
    assert.ok(result.NODE_OPTIONS.includes("--disable-warning=UNDICI-EHPA"));
  });

  it("excludes public/** minified bundles from ESLint and removes legacy .eslintrc.json", () => {
    const eslintConfig = fs.readFileSync(
      path.join(REPO_ROOT, "eslint.config.mjs"),
      "utf8"
    );
    assert.match(eslintConfig, /"public\/\*\*"/);
    assert.match(eslintConfig, /"\.tmp-\*\/\*\*"/);
    assert.equal(
      fs.existsSync(path.join(REPO_ROOT, ".eslintrc.json")),
      false,
      "Legacy .eslintrc.json should be removed"
    );
  });

  it("serializes lint, typecheck, test, and preview build behind scripts/task-lock.mjs and trims non-Docker webpack cache", () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")
    ) as { scripts: Record<string, string> };
    assert.equal(pkg.scripts.lint, "node scripts/run-eslint.mjs");
    assert.equal(pkg.scripts.build, "node scripts/run-next-build.mjs");
    assert.equal(pkg.scripts.dev, "node scripts/run-next-dev.mjs");
    assert.equal(pkg.scripts.typecheck, "node scripts/run-typecheck.mjs");
    assert.equal(pkg.scripts.test, "node scripts/run-tests.mjs");

    const buildScript = fs.readFileSync(
      path.join(REPO_ROOT, "scripts/run-next-build.mjs"),
      "utf8"
    );
    assert.match(buildScript, /withTaskLock\('build'/);
    assert.match(buildScript, /applyHeapCap/);

    const typecheckScript = fs.readFileSync(
      path.join(REPO_ROOT, "scripts/run-typecheck.mjs"),
      "utf8"
    );
    assert.match(typecheckScript, /withTaskLock\('typecheck'/);
    assert.match(typecheckScript, /applyHeapCap/);

    const testScript = fs.readFileSync(
      path.join(REPO_ROOT, "scripts/run-tests.mjs"),
      "utf8"
    );
    assert.match(testScript, /withTaskLock\('test'/);
    assert.match(testScript, /applyHeapCap/);

    const devScript = fs.readFileSync(
      path.join(REPO_ROOT, "scripts/run-next-dev.mjs"),
      "utf8"
    );
    assert.match(devScript, /applyHeapCap\(process\.env, '896'/);
    assert.match(devScript, /SIGTERM/);

    const nextConfig = fs.readFileSync(
      path.join(REPO_ROOT, "next.config.ts"),
      "utf8"
    );
    assert.match(nextConfig, /onDemandEntries:/);
    assert.match(
      nextConfig,
      /if \(!isDockerBuild\)[\s\S]*?config\.cache = false;/
    );
    assert.match(
      nextConfig,
      /if \(!dev && !isDockerBuild\)[\s\S]*?config\.optimization\.minimize = false;/
    );
  });
});
