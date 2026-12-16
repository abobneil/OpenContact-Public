// Export only public registration material, before issuing any setup link.
import { settings } from "./config.js";
import { database, one } from "./db.js";
import { prepareRegistration } from "./auth.js";
import { script } from "./registration.js";
const config = settings(process.env);
const db = await database(process.env.DATABASE_URL);
try {
  const reg = await db.transaction(async (tx) => {
    await tx.query("LOCK TABLE integrations IN SHARE ROW EXCLUSIVE MODE");
    if (await one(tx, "SELECT 1 FROM integrations WHERE name='entra'"))
      throw new Error(
        "Setup is complete. Manage the registration in Settings.",
      );
    return prepareRegistration(tx, config);
  });
  process.stdout.write(
    process.argv.includes("--script")
      ? await script(
          { ...reg, tenant: config.tenant || reg.tenant, direct: true },
          config.callback,
        )
      : Buffer.from(reg.certificate, "base64"),
  );
} finally {
  await db.close();
}
