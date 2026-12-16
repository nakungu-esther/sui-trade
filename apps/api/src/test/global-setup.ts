import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import pg from "pg";

const databaseUrl = "postgresql://suitrade:suitrade@localhost:5432/suitrade_test?schema=public";
const adminUrl = "postgresql://suitrade:suitrade@localhost:5432/postgres";

export default async function setup(): Promise<void> {
  const client = new pg.Client({ connectionString: adminUrl });
  try {
    await client.connect();
  } catch (error) {
    throw new Error(
      "Could not connect to PostgreSQL at localhost:5432. Start it with `docker-compose up -d postgres` from the repository root.",
      { cause: error },
    );
  }
  const existing = await client.query("SELECT 1 FROM pg_database WHERE datname = $1", ["suitrade_test"]);
  if (existing.rowCount === 0) {
    await client.query("CREATE DATABASE suitrade_test");
  }
  await client.end();

  execSync("pnpm exec prisma migrate deploy", {
    cwd: fileURLToPath(new URL("../..", import.meta.url)),
    stdio: "inherit",
    env: { ...process.env, DATABASE_URL: databaseUrl },
  });
}
