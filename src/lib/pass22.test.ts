import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { ensureDbAndOwner, isValidUuid, slugifyTitle } from "@/lib/db-bootstrap";

const REPO_ROOT = process.cwd();

function resolveLocalImport(fromFile: string, specifier: string): string | null {
  let base: string | null = null;
  if (specifier.startsWith("@/")) {
    base = path.join(REPO_ROOT, "src", specifier.slice(2));
  } else if (specifier.startsWith(".")) {
    base = path.resolve(path.dirname(fromFile), specifier);
  } else {
    return null;
  }

  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.mts`,
    `${base}.js`,
    `${base}.mjs`,
    path.join(base, "index.ts"),
    path.join(base, "index.tsx"),
    path.join(base, "index.js"),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

function collectForbiddenTransitiveImports(entryRelativePath: string): {
  visitedCount: number;
  violations: string[];
} {
  const entryAbs = path.join(REPO_ROOT, entryRelativePath);
  const visited = new Set<string>();
  const stack: Array<{ file: string; trail: string[] }> = [
    { file: entryAbs, trail: [entryRelativePath] },
  ];
  const violations: string[] = [];

  const importPattern =
    /(?:import|export)\s+(?:[\s\S]*?from\s+)?["']([^"']+)["']|(?:import|require)\(\s*["']([^"']+)["']\s*\)/g;

  while (stack.length > 0) {
    const current = stack.pop();
    if (!current || visited.has(current.file)) {
      continue;
    }
    visited.add(current.file);

    const source = fs.readFileSync(current.file, "utf8");
    let match: RegExpExecArray | null;
    importPattern.lastIndex = 0;

    while ((match = importPattern.exec(source)) !== null) {
      const specifier = match[1] || match[2];
      if (!specifier) continue;

      if (
        specifier === "next" ||
        specifier.startsWith("next/") ||
        specifier === "server-only"
      ) {
        violations.push([...current.trail, specifier].join(" -> "));
        continue;
      }

      const resolved = resolveLocalImport(current.file, specifier);
      if (resolved && !visited.has(resolved)) {
        const rel = path.relative(REPO_ROOT, resolved).replace(/\\/g, "/");
        stack.push({ file: resolved, trail: [...current.trail, rel] });
      }
    }
  }

  return { visitedCount: visited.size, violations };
}

describe("Pass 22 — CI/CD Docker ABI Parity, Node 24 Actions, Worker Decoupling & Jellyserve PS1 Hardening", () => {
  it("has zero next/* or server-only transitive imports from src/worker/index.ts and src/db/migrate.ts", () => {
    const workerAudit = collectForbiddenTransitiveImports("src/worker/index.ts");
    const migrateAudit = collectForbiddenTransitiveImports("src/db/migrate.ts");

    assert.ok(workerAudit.visitedCount > 5, "Expected worker graph to traverse multiple modules");
    assert.deepEqual(workerAudit.violations, []);

    assert.ok(migrateAudit.visitedCount >= 3, "Expected migrate graph to traverse db modules");
    assert.deepEqual(migrateAudit.violations, []);
  });

  it("exports framework-free helpers from src/lib/db-bootstrap.ts", () => {
    assert.equal(typeof ensureDbAndOwner, "function");
    assert.equal(slugifyTitle("Hello, Loc.al Archive!"), "hello-loc-al-archive");
    assert.equal(slugifyTitle("   "), "channel");
    assert.equal(isValidUuid("123e4567-e89b-12d3-a456-426614174000"), true);
    assert.equal(isValidUuid("not-a-uuid"), false);

    const apiHelpersSrc = fs.readFileSync(
      path.join(REPO_ROOT, "src/lib/api-helpers.ts"),
      "utf8"
    );
    assert.match(apiHelpersSrc, /export\s*\{[^}]*ensureDbAndOwner[^}]*\}\s*from\s*["']\.\/db-bootstrap["']/);
  });

  it("enforces pure ASCII (zero bytes > 0x7F) across Jellyserve PowerShell scripts", () => {
    for (const relPath of [
      "docker/install-jellyserve.ps1",
      "docker/update-jellyserve.ps1",
    ]) {
      const buf = fs.readFileSync(path.join(REPO_ROOT, relPath));
      const nonAsciiOffsets: number[] = [];
      for (let i = 0; i < buf.length; i += 1) {
        if (buf[i] > 0x7f) {
          nonAsciiOffsets.push(i);
        }
      }
      assert.deepEqual(
        nonAsciiOffsets,
        [],
        `${relPath} contains non-ASCII byte offsets: ${nonAsciiOffsets.slice(0, 10).join(", ")}`
      );
    }

    const installerSrc = fs.readFileSync(
      path.join(REPO_ROOT, "docker/install-jellyserve.ps1"),
      "utf8"
    );
    assert.match(installerSrc, /\[switch\]\$UseNamedPostgresVolume/);
    assert.match(installerSrc, /loc_al_postgres:\/var\/lib\/postgresql\/data/);
    assert.match(installerSrc, /curl -fsS http:\/\/127\.0\.0\.1:3080\/api\/health/);
    assert.match(installerSrc, /if \(\$isAdmin\)[\s\S]*loc\.al 3080/);
  });

  it("pins only Node.js 24-native action majors in .github/workflows/docker-publish.yml", () => {
    const workflow = fs.readFileSync(
      path.join(REPO_ROOT, ".github/workflows/docker-publish.yml"),
      "utf8"
    );

    assert.match(workflow, /uses:\s*actions\/checkout@v6\b/);
    assert.match(workflow, /uses:\s*docker\/setup-buildx-action@v4\b/);
    assert.match(workflow, /uses:\s*docker\/login-action@v4\b/);
    assert.match(workflow, /uses:\s*docker\/metadata-action@v6\b/);
    assert.match(workflow, /uses:\s*docker\/build-push-action@v7\b/);

    assert.doesNotMatch(workflow, /actions\/checkout@v4\b/);
    assert.doesNotMatch(workflow, /docker\/setup-buildx-action@v3\b/);
    assert.doesNotMatch(workflow, /docker\/login-action@v3\b/);
    assert.doesNotMatch(workflow, /docker\/metadata-action@v5\b/);
    assert.doesNotMatch(workflow, /docker\/build-push-action@v6\b/);

    assert.match(workflow, /platforms:\s*linux\/amd64/);
    assert.match(workflow, /NODE_BUILD_HEAP_MB=4096/);
  });

  it("uses node:22-bookworm-slim, curl healthcheck, separated Stage 3 RUN steps, and explicit esbuild devDependency", () => {
    const dockerfile = fs.readFileSync(
      path.join(REPO_ROOT, "docker/Dockerfile"),
      "utf8"
    );
    assert.match(dockerfile, /^FROM node:22-bookworm-slim AS base$/m);
    assert.doesNotMatch(dockerfile, /node:22-alpine/);
    assert.match(dockerfile, /apt-get install -y --no-install-recommends ca-certificates curl libvips42/);
    assert.match(dockerfile, /groupadd --system --gid 1001 nodejs/);
    assert.match(dockerfile, /useradd --system --uid 1001 --gid nodejs nextjs/);
    assert.match(dockerfile, /CMD curl -fsS http:\/\/127\.0\.0\.1:3080\/api\/health >\/dev\/null \|\| exit 1/);

    // Verify Stage 3 separates npm run build, migrate.cjs, and worker.mjs into distinct RUN layers
    assert.match(dockerfile, /^RUN npm run build$/m);
    assert.match(dockerfile, /^RUN mkdir -p \/app\/dist-runtime[\s\S]*migrate\.cjs$/m);
    assert.match(
      dockerfile,
      /^RUN npx --no-install esbuild src\/worker\/index\.ts[\s\S]*--format=esm[\s\S]*worker\.mjs$/m
    );

    const pkg = JSON.parse(
      fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")
    ) as { devDependencies?: Record<string, string> };
    assert.ok(
      typeof pkg.devDependencies?.esbuild === "string" &&
        pkg.devDependencies.esbuild.length > 0,
      "Expected esbuild to be explicitly pinned in package.json devDependencies"
    );

    const nextConfig = fs.readFileSync(
      path.join(REPO_ROOT, "next.config.ts"),
      "utf8"
    );
    assert.match(
      nextConfig,
      /optimizePackageImports:\s*\[\s*['"]@aredotna\/icons['"]\s*,\s*['"]lucide-react['"]\s*,\s*['"]motion['"]\s*\]/
    );
  });

  it("preserves Jellyserve Compose snippet invariants (forward slashes, Tugtainer labels x3, port 3080, curl healthcheck)", () => {
    const snippet = fs.readFileSync(
      path.join(REPO_ROOT, "docker/docker-compose.snippet.yml"),
      "utf8"
    );
    const buildOverride = fs.readFileSync(
      path.join(REPO_ROOT, "docker/docker-compose.build.yml"),
      "utf8"
    );

    assert.match(snippet, /ghcr\.io\/geneyuus\/loc\.al:latest/);
    assert.match(buildOverride, /D:\/Jellyserve\/loc\.al\/src/);
    assert.match(snippet, /D:\/Jellyserve\/loc\.al\/postgres:\/var\/lib\/postgresql\/data/);
    assert.match(snippet, /D:\/Jellyserve\/loc\.al\/redis:\/data/);
    assert.match(snippet, /D:\/Jellyserve\/loc\.al\/media:\/data\/media/);
    assert.doesNotMatch(snippet, /D:\\Jellyserve/);

    const nonCommentLines = snippet
      .split(/\r?\n/)
      .filter((line) => !line.trimStart().startsWith("#"))
      .join("\n");
    const protectedMatches =
      nonCommentLines.match(/dev\.quenary\.tugtainer\.protected:\s*"true"/g) ?? [];
    assert.equal(
      protectedMatches.length,
      3,
      "All three services (loc-al-db, loc-al-redis, loc-al) must carry Tugtainer protection"
    );

    assert.match(snippet, /"0\.0\.0\.0:3080:3080"/);
    assert.match(snippet, /BASE_URL:\s*"http:\/\/100\.78\.162\.22:3080"/);
    assert.match(snippet, /MINIFLUX_URL:\s*"\$\{MINIFLUX_URL:-http:\/\/miniflux:8080\}"/);
    assert.match(snippet, /TZ:\s*America\/New_York/);
    assert.match(snippet, /curl -fsS http:\/\/127\.0\.0\.1:3080\/api\/health >\/dev\/null \|\| exit 1/);
  });
});
