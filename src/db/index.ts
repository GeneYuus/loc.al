import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool, type PoolConfig } from "pg";
import * as schema from "./schema";

function buildPoolConfig(): PoolConfig {
  const connectionString = process.env.DATABASE_URL?.trim();

  if (connectionString) {
    return {
      connectionString,
      max: Number(process.env.PG_POOL_MAX ?? 10),
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
    };
  }

  return {
    host: process.env.PGHOST ?? "localhost",
    port: Number(process.env.PGPORT ?? 5432),
    user: process.env.PGUSER ?? "arena",
    password:
      process.env.PGPASSWORD ?? process.env.ARENA_DB_PASSWORD ?? undefined,
    database: process.env.PGDATABASE ?? "arena_local",
    max: Number(process.env.PG_POOL_MAX ?? 10),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  };
}

const globalForDb = globalThis as unknown as {
  __localnaPool?: Pool;
  __localnaDb?: NodePgDatabase<typeof schema>;
};

export function getPool(): Pool {
  if (!globalForDb.__localnaPool) {
    globalForDb.__localnaPool = new Pool(buildPoolConfig());
  }
  return globalForDb.__localnaPool;
}

export const pool: Pool = getPool();

export const db: NodePgDatabase<typeof schema> =
  globalForDb.__localnaDb ?? drizzle(pool, { schema });

if (process.env.NODE_ENV !== "production") {
  globalForDb.__localnaDb = db;
}

export async function checkDatabaseHealth(): Promise<{
  ok: true;
  latencyMs: number;
}> {
  const start = Date.now();
  await pool.query("SELECT 1");
  return {
    ok: true,
    latencyMs: Date.now() - start,
  };
}

export { schema };
