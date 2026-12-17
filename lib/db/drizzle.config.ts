import { defineConfig } from "drizzle-kit";
import { existsSync } from "fs";
import path from "path";

// Local development: read DATABASE_URL from the repository's root .env file.
const rootEnv = path.resolve(__dirname, "../../.env");
if (!process.env.DATABASE_URL && existsSync(rootEnv)) {
  process.loadEnvFile(rootEnv);
}

if (!process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL, ensure the database is provisioned");
}

// Workspace schema: the flow_* tables. Applied to every company database
// (by the API, see src/lib/tenancy) and to the platform database, which also
// holds workspaces created before database-per-company.
export default defineConfig({
  schema: path.join(__dirname, "./src/schema/index.ts"),
  dialect: "postgresql",
  tablesFilter: ["flow_*"],
  dbCredentials: {
    url: process.env.DATABASE_URL,
  },
});
