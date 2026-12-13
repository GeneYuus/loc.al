import { defineConfig } from "drizzle-kit";

const databaseUrl =
  process.env.DATABASE_URL ??
  `postgresql://${encodeURIComponent(process.env.PGUSER ?? "localna")}:${encodeURIComponent(
    process.env.PGPASSWORD ?? ""
  )}@${process.env.PGHOST ?? "localhost"}:${process.env.PGPORT ?? "5432"}/${
    process.env.PGDATABASE ?? "localna"
  }`;

export default defineConfig({
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  dialect: "postgresql",
  dbCredentials: {
    url: databaseUrl,
  },
  verbose: true,
  strict: true,
});
