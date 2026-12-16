import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { compareVersions, version } from "./updates.js";
import { backup } from "./backup.js";

// Append immutable SQL files in order. Never edit a migration after release.
const files = ["schema.sql"];
export async function migrate(db, url) {
  const migrations = await Promise.all(
    files.map(async (file) => {
      const sql = await readFile(new URL(file, import.meta.url), "utf8");
      return { sql, hash: createHash("sha256").update(sql).digest("hex") };
    }),
  );
  await db.transaction(async (tx) => {
    if (url) {
      await tx.query("SET LOCAL idle_in_transaction_session_timeout = 0");
      await tx.query("SELECT pg_advisory_xact_lock(1868784495)");
    }
    const {
      rows: [state],
    } = await tx.query(`
      SELECT to_regclass('public.oc_releases') IS NOT NULL AS tracked,
        EXISTS (SELECT FROM pg_tables WHERE schemaname='public') AS populated`);
    let applied = [];
    if (state.tracked) {
      const {
        rows: [last],
      } = await tx.query(
        "SELECT version FROM oc_releases ORDER BY id DESC LIMIT 1",
      );
      applied = (
        await tx.query("SELECT id, checksum FROM oc_migrations ORDER BY id")
      ).rows;
      if (
        !last ||
        !applied.length ||
        applied.some(
          (m, i) => m.id !== i + 1 || migrations[i]?.hash !== m.checksum,
        )
      )
        throw Error(
          "Migration history differs from this image. Check version and restore instructions.",
        );
      if (compareVersions(last.version, version) > 0)
        throw Error(
          "Database is newer than this image. Restore its matching backup before downgrading.",
        );
      if (last.version === version && applied.length === migrations.length)
        return;
    }
    // Snapshot before the first DDL, including untracked 0.3 installations.
    if (url && state.populated) await backup(url, version);
    if (!state.tracked) {
      await tx.query(
        "CREATE TABLE oc_migrations (id integer PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz DEFAULT now())",
      );
      await tx.query(
        "CREATE TABLE oc_releases (id serial PRIMARY KEY, version text NOT NULL, installed_at timestamptz DEFAULT now())",
      );
    }
    for (let i = applied.length; i < migrations.length; i++) {
      const { sql, hash } = migrations[i];
      if (url) await tx.query(sql);
      else await tx.exec(sql);
      await tx.query("INSERT INTO oc_migrations (id,checksum) VALUES ($1,$2)", [
        i + 1,
        hash,
      ]);
    }
    await tx.query("INSERT INTO oc_releases (version) VALUES ($1)", [version]);
  });
}
