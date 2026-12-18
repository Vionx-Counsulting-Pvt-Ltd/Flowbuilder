import { defineConfig } from "drizzle-kit";
import { existsSync } from "fs";
import path from "path";

// Control-plane (platform) schema: company registry, user directory and
// platform audit. Applied only to the platform database (DATABASE_URL).
const rootEnv = path.resolve(__dirname, "../../.env");
if (!process.env.DATABASE_URL && existsSync(rootEnv)) {
  process.loadEnvFile(rootEnv);
}

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL, ensure the database is provisioned");
}

export default defineConfig({
  schema: path.join(__dirname, "./src/control-schema.ts"),
  out: "./drizzle-control",
  dialect: "postgresql",
  tablesFilter: ["platform_*"],
  migrations: { table: "__control_migrations", schema: "drizzle" },
  dbCredentials: {
    url: process.env.DATABASE_URL,
  },
});
