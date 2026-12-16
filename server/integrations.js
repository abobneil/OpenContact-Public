import { one } from "./db.js";
import { open, seal } from "./config.js";

export async function integration(db, config, name) {
  const row = await one(
    db,
    "SELECT encrypted FROM integrations WHERE name=$1",
    [name],
  );
  return row && open(config, row.encrypted, name);
}
export async function saveIntegration(db, config, name, data) {
  await db.query(
    "INSERT INTO integrations(name, encrypted) VALUES($1,$2) ON CONFLICT(name) DO UPDATE SET encrypted=excluded.encrypted,updated=now()",
    [name, seal(config, data, name)],
  );
}
