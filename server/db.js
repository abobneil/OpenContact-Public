import { migrate } from "./migrations.js";
import pg from "pg";

export async function database(url, path = ".data", restricted = false) {
  let db;
  if (url) {
    const pool = new pg.Pool({
      connectionString: url,
      connectionTimeoutMillis: 10000,
      statement_timeout: 60000,
      idle_in_transaction_session_timeout: 30000,
    });
    pool.on("error", () => console.error("Idle PostgreSQL connection lost."));
    if (restricted) {
      const { rows } = await pool.query(
        "SELECT 1 FROM pg_roles WHERE rolname=current_user AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)",
      );
      if (!rows.length) {
        await pool.end();
        throw Error(
          "Production requires an unprivileged PostgreSQL login. See the deployment guide.",
        );
      }
    }
    db = {
      query: (...args) => pool.query(...args),
      exec: (sql) => pool.query(sql),
      close: () => pool.end(),
      async transaction(fn) {
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          const value = await fn(client);
          await client.query("COMMIT");
          return value;
        } catch (error) {
          await client.query("ROLLBACK");
          throw error;
        } finally {
          client.release();
        }
      },
    };
  } else {
    const { PGlite } = await import("@electric-sql/pglite");
    db = new PGlite(path);
  }
  try {
    await migrate(db, url);
  } catch (error) {
    await db.close();
    throw error;
  }
  return db;
}
export const rows = async (db, sql, args = []) =>
  (await db.query(sql, args)).rows;
export const one = async (...args) => (await rows(...args))[0];
export const audit = (db, actor, action, target) =>
  db.query("INSERT INTO audit(actor,action,target) VALUES ($1,$2,$3)", [
    actor,
    action,
    target,
  ]);
