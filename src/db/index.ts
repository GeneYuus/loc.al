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
    user: process.env.PGUSER ?? "loc_al",
    password:
      process.env.PGPASSWORD ??
      process.env.LOC_AL_DB_PASSWORD ??
      process.env.ARENA_DB_PASSWORD ??
      undefined,
    database: process.env.PGDATABASE ?? "loc_al",
    max: Number(process.env.PG_POOL_MAX ?? 10),
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  };
}

const globalForDb = globalThis as unknown as {
  __locAlPool?: Pool;
  __locAlDb?: NodePgDatabase<typeof schema>;
};

export function getPool(): Pool {
  if (!globalForDb.__locAlPool) {
    const nextPool = new Pool(buildPoolConfig());
    nextPool.on("error", (err) => {
      console.error("[db:pool] unexpected idle client error:", err);
    });
    globalForDb.__locAlPool = nextPool;
  }
  return globalForDb.__locAlPool;
}

export const pool: Pool = getPool();

export const db: NodePgDatabase<typeof schema> =
  globalForDb.__locAlDb ?? drizzle(pool, { schema });

globalForDb.__locAlDb = db;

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
