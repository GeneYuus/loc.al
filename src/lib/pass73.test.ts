import assert from "node:assert/strict";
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

describe("Pass 73: GitHub README, Generic Docker Setup, LLM Server Mapper & Release Polish", () => {
  it("keeps all release docs, generic compose, and env templates 100% pure ASCII with no BOM", () => {
    const asciiDocs = [
      "README.md",
      "LICENSE",
      "docker-compose.yml",
      ".env.example",
      "docs/DOCKER_SETUP.md",
      "docs/LLM_SERVER_MAPPER.md",
      "docs/ARENA_SELF_HOSTED_AUTH.md",
    ];

    for (const relPath of asciiDocs) {
      const bytes = readRepoBytes(relPath);
      const hasBom =
        bytes.length >= 3 &&
        bytes[0] === 0xef &&
        bytes[1] === 0xbb &&
        bytes[2] === 0xbf;
      assert.equal(hasBom, false, `${relPath} must not contain a UTF-8 BOM`);

      const nonAscii: number[] = [];
      for (let i = 0; i < bytes.length; i++) {
        if (bytes[i] > 0x7f) {
          nonAscii.push(i);
        }
      }
      assert.deepEqual(
        nonAscii,
        [],
        `${relPath} contains non-ASCII bytes at offsets: ${nonAscii.slice(0, 10).join(", ")}`
      );
    }
  });

  it("sanitizes personal Jellyserve IPs, hostnames, and unused Gemini placeholders from public generic files", () => {
    const sanitizedFiles = [
      "README.md",
      "docker-compose.yml",
      ".env.example",
      "docs/DOCKER_SETUP.md",
      "docs/LLM_SERVER_MAPPER.md",
      "docs/ARENA_SELF_HOSTED_AUTH.md",
      "extension/popup.html",
      "extension/popup.js",
    ];

    for (const relPath of sanitizedFiles) {
      const content = readRepoFile(relPath);
      assert.doesNotMatch(
        content,
        /100\.78\.162\.22/,
        `${relPath} must not contain personal Tailscale IP`
      );
      assert.doesNotMatch(
        content,
        /media-server|lukes-phone/i,
        `${relPath} must not contain personal hostnames`
      );
      assert.doesNotMatch(
        content,
        /MY_GEMINI_API_KEY/,
        `${relPath} must not contain unused Gemini placeholder key`
      );
    }
  });

  it("ships a pull-only generic docker-compose.yml with Postgres 17, Redis 7, healthchecks, and no public DB/Redis ports", () => {
    const compose = readRepoFile("docker-compose.yml");
    const nonComments = compose
      .split(/\r?\n/)
      .filter((line) => !line.trimStart().startsWith("#"))
      .join("\n");

    assert.match(
      nonComments,
      /image:\s*"\$\{LOC_AL_IMAGE:-ghcr\.io\/geneyuus\/loc\.al:latest\}"/
    );
    assert.doesNotMatch(
      nonComments,
      /^\s+build:\s*$/m,
      "Standalone docker-compose.yml must default to pull-only GHCR with no build: block"
    );
    assert.match(nonComments, /image:\s*postgres:17-alpine/);
    assert.match(nonComments, /image:\s*redis:7-alpine/);
    assert.match(nonComments, /LOC_AL_PORT:-3080/);
    assert.doesNotMatch(
      nonComments,
      /5432:5432|6379:6379/,
      "PostgreSQL and Redis ports must stay internal to the Docker network"
    );
    assert.match(nonComments, /pg_isready/);
    assert.match(nonComments, /redis-cli/);
    assert.match(nonComments, /http:\/\/127\.0\.0\.1:3080\/api\/health/);
  });

  it("links README.md to the generic Docker guide, LLM Home-Server Mapper, Auth guide, Jellyserve guide, and MIT License", () => {
    const readme = readRepoFile("README.md");
    assert.match(readme, /docs\/DOCKER_SETUP\.md/);
    assert.match(readme, /docs\/LLM_SERVER_MAPPER\.md/);
    assert.match(readme, /docs\/ARENA_SELF_HOSTED_AUTH\.md/);
    assert.match(readme, /DEPLOY_JELLYSERVE\.md/);
    assert.match(readme, /\(LICENSE\)/);
    assert.doesNotMatch(readme, /Local\.na|ArenaLocal/);

    const dockerGuide = readRepoFile("docs/DOCKER_SETUP.md");
    assert.match(dockerGuide, /chown -R 1001:1001/);
    assert.match(dockerGuide, /TRUST_PROXY_HEADERS/);
    assert.match(dockerGuide, /LLM_SERVER_MAPPER\.md/);

    const mapper = readRepoFile("docs/LLM_SERVER_MAPPER.md");
    assert.match(mapper, /SECTION 1: VERIFIED loc\.al RUNTIME SPECIFICATION/);
    assert.match(mapper, /1001:1001/);
    assert.match(mapper, /arm64/i);
    assert.match(mapper, /NEVER instruct me to run `docker compose down`/);
    assert.match(mapper, /TRUST_PROXY_HEADERS/);
  });

  it("returns backwards-compatible /api/health JSON including redis state and version in demo mode", async () => {
    const prevDb = process.env.DATABASE_URL;
    const prevPgHost = process.env.PGHOST;
    const prevRedis = process.env.REDIS_URL;

    delete process.env.DATABASE_URL;
    delete process.env.PGHOST;
    delete process.env.REDIS_URL;

    try {
      const { GET } = await import("../app/api/health/route");
      const response = await GET();
      assert.equal(response.status, 200);
      const body = (await response.json()) as Record<string, unknown>;
      assert.equal(body.status, "ok");
      assert.equal(body.mode, "demo");
      assert.equal(body.db, "demo-fallback");
      assert.equal(body.redis, "disabled");
      assert.equal(typeof body.version, "string");
      assert.ok((body.version as string).length > 0);
    } finally {
      if (prevDb !== undefined) process.env.DATABASE_URL = prevDb;
      if (prevPgHost !== undefined) process.env.PGHOST = prevPgHost;
      if (prevRedis !== undefined) process.env.REDIS_URL = prevRedis;
    }
  });
});
