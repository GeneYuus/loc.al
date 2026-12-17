import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";

const REPO_ROOT = process.cwd();

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
}

function readRepoBytes(relPath: string): Buffer {
  return fs.readFileSync(path.join(REPO_ROOT, relPath));
}

describe("Docker, GitHub Actions CI & Node 22 Boot Audit", () => {
  it("Issue 1: configures docker-publish.yml with Buildx before GHCR login, explicit registry, permissions, and Node 24 action majors", () => {
    const workflow = readRepoFile(".github/workflows/docker-publish.yml");

    // Node 24 action majors
    assert.match(workflow, /uses:\s*actions\/checkout@v6/);
    assert.match(workflow, /uses:\s*docker\/setup-buildx-action@v4/);
    assert.match(workflow, /uses:\s*docker\/login-action@v4/);
    assert.match(workflow, /uses:\s*docker\/metadata-action@v6/);
    assert.match(workflow, /uses:\s*docker\/build-push-action@v7/);

    // Clear default Docker Hub auth state must precede Buildx, and Buildx must precede GHCR Login
    const logoutIdx = workflow.indexOf("docker logout || true");
    const clearConfigIdx = workflow.indexOf("rm -f ~/.docker/config.json");
    const buildxIdx = workflow.indexOf("docker/setup-buildx-action@v4");
    const loginIdx = workflow.indexOf("docker/login-action@v4");
    assert.ok(logoutIdx > -1 && clearConfigIdx > -1 && buildxIdx > -1 && loginIdx > -1);
    assert.ok(
      logoutIdx < buildxIdx && clearConfigIdx < buildxIdx,
      "Clear default Docker Hub auth state must run BEFORE docker/setup-buildx-action"
    );
    assert.ok(
      buildxIdx < loginIdx,
      "docker/setup-buildx-action must run BEFORE docker/login-action"
    );

    // BuildKit and docker.io pulls must use Google's public mirror (mirror.gcr.io)
    assert.match(
      workflow,
      /image=mirror\.gcr\.io\/moby\/buildkit:buildx-stable-1/
    );
    assert.match(
      workflow,
      /buildkitd-config-inline:\s*\|\s*\n\s+\[registry\."docker\.io"\]\s*\n\s+mirrors\s*=\s*\["mirror\.gcr\.io"\]/
    );

    // Explicit GHCR registry + GITHUB_TOKEN credentials + required permissions
    assert.match(workflow, /REGISTRY:\s*ghcr\.io/);
    assert.match(
      workflow,
      /uses:\s*docker\/login-action@v4[\s\S]*?registry:\s*(?:ghcr\.io|\$\{\{\s*env\.REGISTRY\s*\}\})[\s\S]*?username:\s*\$\{\{\s*github\.actor\s*\}\}[\s\S]*?password:\s*\$\{\{\s*secrets\.GITHUB_TOKEN\s*\}\}/
    );
    assert.match(
      workflow,
      /permissions:\s*\n\s+contents:\s*read\s*\n\s+packages:\s*write/
    );
  });

  it("Issue 2: bundles worker.mjs (ESM) and migrate.cjs (CJS) with zero next/* or server-only imports and loads both cleanly in Node 22 without triggering main()", () => {
    const tmpDir = fs.mkdtempSync(path.join(REPO_ROOT, ".tmp-docker-ci-"));
    const workerOut = path.join(tmpDir, "worker.mjs");
    const workerMeta = path.join(tmpDir, "worker-meta.json");
    const migrateOut = path.join(tmpDir, "migrate.cjs");
    const migrateMeta = path.join(tmpDir, "migrate-meta.json");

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
          `--metafile=${workerMeta}`,
          `--outfile=${workerOut}`,
        ],
        { cwd: REPO_ROOT, stdio: "pipe", encoding: "utf8" }
      );

      execFileSync(
        "npx",
        [
          "--no-install",
          "esbuild",
          "src/db/migrate.ts",
          "--bundle",
          "--platform=node",
          "--target=node22",
          "--format=cjs",
          "--packages=external",
          "--tsconfig=tsconfig.json",
          `--metafile=${migrateMeta}`,
          `--outfile=${migrateOut}`,
        ],
        { cwd: REPO_ROOT, stdio: "pipe", encoding: "utf8" }
      );

      const inspectForbiddenExternals = (metaPath: string, label: string) => {
        const meta = JSON.parse(fs.readFileSync(metaPath, "utf8")) as {
          outputs: Record<
            string,
            { imports: Array<{ path: string; external?: boolean }> }
          >;
        };
        const externals = new Set<string>();
        for (const out of Object.values(meta.outputs)) {
          for (const imp of out.imports) {
            if (imp.external) externals.add(imp.path);
          }
        }
        const forbidden = [...externals].filter(
          (spec) => spec === "next" || spec.startsWith("next/") || spec === "server-only"
        );
        assert.deepEqual(
          forbidden,
          [],
          `${label} must have zero next/* or server-only externals, found: ${forbidden.join(", ")}`
        );
      };

      inspectForbiddenExternals(workerMeta, "worker.mjs");
      inspectForbiddenExternals(migrateMeta, "migrate.cjs");

      // Load worker.mjs in native Node 22 ESM, passing path via argv[1] to prove -e eval guard works
      const workerCheck = execFileSync(
        "node",
        [
          "--input-type=module",
          "-e",
          "import { pathToFileURL } from 'node:url'; const w = await import(pathToFileURL(process.argv[1]).href); if (typeof w.createArenaBridgeWorker !== 'function') throw new Error('missing export'); console.log('WORKER_OK');",
          workerOut,
        ],
        { cwd: REPO_ROOT, stdio: "pipe", encoding: "utf8" }
      );
      assert.equal(workerCheck.trim(), "WORKER_OK");

      // Load migrate.cjs in Node 22 CJS, passing path via argv[1] to prove -e eval guard works
      const migrateCheck = execFileSync(
        "node",
        [
          "-e",
          "const m = require(process.argv[1]); if (typeof m.runStartupMigration !== 'function') throw new Error('missing export'); console.log('MIGRATE_OK');",
          migrateOut,
        ],
        { cwd: REPO_ROOT, stdio: "pipe", encoding: "utf8" }
      );
      assert.equal(migrateCheck.trim(), "MIGRATE_OK");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("Issue 2: hardens Dockerfile Node 22 smoke test, migrate pool cleanup, and entrypoint early signal traps", () => {
    const dockerfile = readRepoFile("docker/Dockerfile");
    assert.match(dockerfile, /^FROM node:22-bookworm-slim AS base$/m);
    assert.match(
      dockerfile,
      /await import\('\/app\/dist-runtime\/worker\.mjs'\)/
    );
    assert.match(
      dockerfile,
      /require\('\/app\/dist-runtime\/migrate\.cjs'\)/
    );

    const migrateSrc = readRepoFile("src/db/migrate.ts");
    assert.match(migrateSrc, /\.finally\(\(\) => pool\.end\(\)\.catch\(\(\) => \{\}\)\)/);

    const entrypoint = readRepoFile("docker/entrypoint.sh");
    const trapIdx = entrypoint.indexOf("trap 'shutdown SIGTERM' TERM");
    const migrateIdx = entrypoint.indexOf("until node /app/dist-runtime/migrate.cjs; do");
    assert.ok(trapIdx > -1 && migrateIdx > -1);
    assert.ok(
      trapIdx < migrateIdx,
      "Signal traps must be registered BEFORE the startup migration loop"
    );

    // Verify POSIX /bin/sh syntax cleanly
    execFileSync("sh", ["-n", path.join(REPO_ROOT, "docker/entrypoint.sh")], {
      cwd: REPO_ROOT,
      stdio: "pipe",
    });
  });

  it("Issue 3: keeps all Docker & Windows PowerShell 5.1 scripts 100% pure ASCII with no BOM and PS 5.1-safe JSON parsing", () => {
    const asciiFiles = [
      "docker/install-jellyserve.ps1",
      "docker/update-jellyserve.ps1",
      "docker/docker-compose.snippet.yml",
      "docker/docker-compose.build.yml",
      "docker/.env.example",
      "docker/Dockerfile",
      "docker/entrypoint.sh",
      ".github/workflows/docker-publish.yml",
    ];

    for (const relPath of asciiFiles) {
      const bytes = readRepoBytes(relPath);
      const hasBom =
        bytes.length >= 3 &&
        bytes[0] === 0xef &&
        bytes[1] === 0xbb &&
        bytes[2] === 0xbf;
      assert.equal(hasBom, false, `${relPath} must not contain a UTF-8 BOM`);

      const nonAsciiOffsets: number[] = [];
      for (let i = 0; i < bytes.length; i++) {
        if (bytes[i] > 0x7f) {
          nonAsciiOffsets.push(i);
        }
      }
      assert.deepEqual(
        nonAsciiOffsets,
        [],
        `${relPath} contains non-ASCII bytes at offsets: ${nonAsciiOffsets.slice(0, 10).join(", ")}`
      );
    }

    const installPs1 = readRepoFile("docker/install-jellyserve.ps1");
    assert.match(installPs1, /\$rawInspect -join "`n"/);
    assert.doesNotMatch(installPs1, /\$rawInspect\s*\|\s*ConvertFrom-Json/);

    const updatePs1 = readRepoFile("docker/update-jellyserve.ps1");
    assert.match(updatePs1, /\$raw -join "`n"/);
    assert.doesNotMatch(updatePs1, /\$raw\s*\|\s*ConvertFrom-Json/);
    assert.match(
      updatePs1,
      /up -d --pull always --no-build --force-recreate --no-deps loc-al/
    );
  });

  it("Pass 41: enforces pull-only GHCR defaults, opt-in -BuildLocal override, OCI labels, and hardened docker-publish.yml", () => {
    const snippet = readRepoFile("docker/docker-compose.snippet.yml");
    const snippetNonComments = snippet
      .split(/\r?\n/)
      .filter((line) => !line.trimStart().startsWith("#"))
      .join("\n");
    assert.match(
      snippetNonComments,
      /image:\s*"\$\{LOC_AL_IMAGE:-ghcr\.io\/geneyuus\/loc\.al:latest\}"/
    );
    assert.doesNotMatch(
      snippetNonComments,
      /^\s+build:\s*$/m,
      "docker-compose.snippet.yml must have zero build: block"
    );

    const buildOverride = readRepoFile("docker/docker-compose.build.yml");
    assert.match(buildOverride, /^\s+build:\s*$/m);
    assert.match(buildOverride, /context:\s*D:\/Jellyserve\/loc\.al\/src/);
    assert.match(buildOverride, /dockerfile:\s*docker\/Dockerfile/);
    assert.match(buildOverride, /NODE_BUILD_HEAP_MB:\s*"\$\{LOC_AL_BUILD_HEAP_MB:-4096\}"/);
    assert.match(buildOverride, /image:\s*"\$\{LOC_AL_IMAGE:-loc\.al:latest\}"/);

    const dockerEnv = readRepoFile("docker/.env.example");
    const rootEnv = readRepoFile(".env.example");
    assert.match(dockerEnv, /^LOC_AL_IMAGE=ghcr\.io\/geneyuus\/loc\.al:latest$/m);
    assert.match(rootEnv, /^LOC_AL_IMAGE="ghcr\.io\/geneyuus\/loc\.al:latest"$/m);

    const installPs1 = readRepoFile("docker/install-jellyserve.ps1");
    assert.match(installPs1, /\[switch\]\$BuildLocal/);
    assert.match(installPs1, /\[switch\]\$PullImage/);
    assert.match(installPs1, /image:\s*"`\$\{LOC_AL_IMAGE:-ghcr\.io\/geneyuus\/loc\.al:latest\}"/);
    assert.match(installPs1, /"up",\s*"-d",\s*"--no-build",\s*"loc-al-db",\s*"loc-al-redis",\s*"loc-al"/);
    assert.match(installPs1, /docker\\docker-compose\.build\.yml/);
    assert.match(installPs1, /if \(\$BuildLocal\)/);
    assert.doesNotMatch(installPs1, /^\s+build:\s*$/m);

    const updatePs1 = readRepoFile("docker/update-jellyserve.ps1");
    assert.match(updatePs1, /\[switch\]\$BuildLocal/);
    assert.match(updatePs1, /\[switch\]\$PullImage/);
    assert.match(updatePs1, /if \(-not \$BuildLocal\)/);
    assert.match(updatePs1, /up -d --pull always --no-build --force-recreate --no-deps loc-al/);
    assert.match(updatePs1, /docker\\docker-compose\.build\.yml/);
    assert.match(updatePs1, /\$info\.Config\.Labels\.'org\.opencontainers\.image\.revision'/);

    const workflow = readRepoFile(".github/workflows/docker-publish.yml");
    assert.match(workflow, /pull_request:\s*\n\s+branches:\s*\n\s+-\s*main/);
    assert.match(
      workflow,
      /cancel-in-progress:\s*\$\{\{\s*github\.ref != 'refs\/heads\/main'\s*\}\}/
    );
    assert.match(workflow, /verify:\s*\n[\s\S]*?actions\/setup-node@v6[\s\S]*?node --test src\/lib\/docker-ci\.test\.ts/);
    assert.match(workflow, /build-and-push:\s*\n\s+needs:\s*verify/);
    assert.match(workflow, /type=sha,prefix=sha-,format=short/);
    assert.match(
      workflow,
      /org\.opencontainers\.image\.source=https:\/\/github\.com\/\$\{\{\s*github\.repository\s*\}\}/
    );
    assert.match(
      workflow,
      /push:\s*\$\{\{\s*github\.event_name != 'pull_request'\s*\}\}/
    );
    assert.match(workflow, /provenance:\s*false/);
    assert.match(workflow, /sbom:\s*false/);
    assert.match(workflow, /cache-from:\s*type=gha,scope=loc-al-amd64/);
    assert.match(workflow, /cache-to:\s*type=gha,mode=max,scope=loc-al-amd64/);
    assert.match(workflow, /docker buildx imagetools inspect/);

    const dockerfile = readRepoFile("docker/Dockerfile");
    assert.match(
      dockerfile,
      /LABEL org\.opencontainers\.image\.source="https:\/\/github\.com\/GeneYuus\/loc\.al"/
    );

    const dockerignore = readRepoFile(".dockerignore");
    for (const entry of [
      "HANDOFF.md",
      "DEPLOY_JELLYSERVE.md",
      "tsconfig.tsbuildinfo",
      "bun.lock",
      ".github",
    ]) {
      assert.match(
        dockerignore,
        new RegExp(`^${entry.replace(/\./g, "\\.")}$`, "m"),
        `.dockerignore must include ${entry}`
      );
    }
  });
});
