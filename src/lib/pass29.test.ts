import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

const REPO_ROOT = process.cwd();

describe("Pass 29 — BullMQ Worker Native ESM Bundle & Public Asset Cleanup", () => {
  it("compiles src/worker/index.ts as native ESM (worker.mjs) with createRequire banner in docker/Dockerfile", () => {
    const dockerfile = fs.readFileSync(
      path.join(REPO_ROOT, "docker/Dockerfile"),
      "utf8"
    );

    assert.match(dockerfile, /migrate\.cjs & worker\.mjs/);
    assert.doesNotMatch(dockerfile, /worker\.cjs/);

    const workerRunBlock = dockerfile.match(
      /^RUN npx --no-install esbuild src\/worker\/index\.ts[\s\S]*?--outfile=\/app\/dist-runtime\/worker\.mjs$/m
    );
    assert.ok(
      workerRunBlock,
      "Expected Stage 3 RUN step compiling src/worker/index.ts to /app/dist-runtime/worker.mjs"
    );

    const block = workerRunBlock[0];
    assert.match(block, /--format=esm\b/);
    assert.match(block, /--packages=external\b/);
    assert.match(block, /--target=node22\b/);
    assert.match(
      block,
      /--banner:js="import \{ createRequire as __createRequire \} from 'node:module'; const require = __createRequire\(import\.meta\.url\);"/
    );

    // Keep migrate.cjs unchanged
    assert.match(
      dockerfile,
      /npx --no-install esbuild src\/db\/migrate\.ts[\s\S]*--format=cjs[\s\S]*--outfile=\/app\/dist-runtime\/migrate\.cjs/
    );
  });

  it("launches node /app/dist-runtime/worker.mjs in docker/entrypoint.sh without referencing worker.cjs", () => {
    const entrypoint = fs.readFileSync(
      path.join(REPO_ROOT, "docker/entrypoint.sh"),
      "utf8"
    );

    assert.match(entrypoint, /^node \/app\/dist-runtime\/worker\.mjs &$/m);
    assert.doesNotMatch(entrypoint, /worker\.cjs/);
  });

  it("bundles src/worker/index.ts with esbuild as ESM and resolves @aredotna/sdk under Node ESM without ERR_PACKAGE_PATH_NOT_EXPORTED", async () => {
    const tmpDir = fs.mkdtempSync(path.join(REPO_ROOT, ".tmp-pass29-"));
    const outFile = path.join(tmpDir, "worker.mjs");

    try {
      execFileSync(
        "npx",
        [
          "--no-install",
          "esbuild",
          "src/worker/index.ts",
          "--bundle",
          "--platform=node",
          "--target=node22",
          "--format=esm",
          "--packages=external",
          "--tsconfig=tsconfig.json",
          "--banner:js=import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);",
          `--outfile=${outFile}`,
        ],
        {
          cwd: REPO_ROOT,
          stdio: "pipe",
          encoding: "utf8",
        }
      );

      assert.ok(fs.existsSync(outFile), "Expected worker.mjs to be generated");
      const bundle = fs.readFileSync(outFile, "utf8");

      assert.match(
        bundle,
        /import\s+[\s\S]*?\s+from\s+["']@aredotna\/sdk["']/,
        "Expected native ESM import from @aredotna/sdk"
      );
      assert.doesNotMatch(
        bundle,
        /require\(\s*["']@aredotna\/sdk["']\s*\)/,
        "Worker bundle must not emit CommonJS require('@aredotna/sdk')"
      );

      // Verify ESM dynamic import in-process
      const sdkModule = await import("@aredotna/sdk");
      assert.ok(sdkModule && typeof sdkModule === "object");

      // Verify genuine Node ESM resolution of both @aredotna/sdk and the compiled worker.mjs bundle
      const nodeSmokeOutput = execFileSync(
        "node",
        [
          "--input-type=module",
          "-e",
          [
            "import { pathToFileURL } from 'node:url';",
            "const sdk = await import('@aredotna/sdk');",
            "if (!sdk || typeof sdk !== 'object') throw new Error('Failed to load @aredotna/sdk');",
            "const workerMod = await import(pathToFileURL(process.env.PASS29_WORKER_MJS).href);",
            "if (typeof workerMod.createArenaBridgeWorker !== 'function') throw new Error('Missing createArenaBridgeWorker export');",
            "console.log('NODE_ESM_OK');",
          ].join(" "),
        ],
        {
          cwd: REPO_ROOT,
          env: {
            ...process.env,
            PASS29_WORKER_MJS: outFile,
          },
          stdio: "pipe",
          encoding: "utf8",
        }
      );

      assert.match(nodeSmokeOutput, /NODE_ESM_OK/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("contains zero pass_*.md prompt files under public/assets/aistudio/", () => {
    const aiStudioDir = path.join(REPO_ROOT, "public/assets/aistudio");
    if (!fs.existsSync(aiStudioDir)) {
      return;
    }

    const entries = fs.readdirSync(aiStudioDir);
    const leakedPassPrompts = entries.filter((name) =>
      /^pass_.*\.md$/i.test(name)
    );

    assert.deepEqual(
      leakedPassPrompts,
      [],
      `Found leaked pass prompt files in public/assets/aistudio/: ${leakedPassPrompts.join(", ")}`
    );
  });
});
