import nodemailer from "nodemailer";
import { one, rows, audit } from "./db.js";
import { integration } from "./auth.js";
import { Problem } from "./config.js";

export function mailer(env, origin) {
  if (!env.SMTP_HOST || !env.SMTP_FROM || !env.SMTP_TO) return null;
  const port = Number(env.SMTP_PORT || 587);
  const transport = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port,
    secure: port === 465,
    requireTLS: true,
    connectionTimeout: 10000,
    socketTimeout: 20000,
    auth: env.SMTP_USER
      ? { user: env.SMTP_USER, pass: env.SMTP_PASSWORD }
      : undefined,
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  return async (kind, count) => {
    const result = await transport.sendMail({
      from: env.SMTP_FROM,
      to: env.SMTP_TO,
      subject: "OpenContact · " + kind,
      text:
        kind +
        " (" +
        count +
        "). Open the administrator console for details.\n" +
        origin +
        "/",
    });
    if (result.rejected?.length) throw Error("Recipients rejected");
  };
}
export async function monitor(db, config, send) {
  const counts = await one(
    db,
    `SELECT
 (SELECT count(*) FROM books WHERE review IS NOT NULL) AS held,
 (SELECT count(*) FROM books WHERE error IS NOT NULL) AS sync,
 (SELECT count(*) FROM assignments WHERE live AND failure IS NOT NULL) AS jamf,
 (SELECT count(*) FROM devices WHERE error IS NOT NULL) AS profiles,
 (SELECT count(DISTINCT device) FROM device_grants WHERE checked<=now()-interval '24 hours') AS suspended,
 (SELECT count(*) FROM tasks WHERE error IS NOT NULL AND name<>'Alerts') AS jobs`,
  );
  const reg = await integration(db, config, "entra");
  const problems = {
    "Removal review pending": counts.held,
    "Directory refresh failed": counts.sync,
    "Jamf membership check failed": counts.jamf,
    "Device profile needs attention": counts.profiles,
    "Stale grants suspended": counts.suspended,
    "Background operation failed": counts.jobs,
    "Entra certificate expires within 30 days":
      reg && Date.parse(reg.expires) < Date.now() + 30 * 86400000 ? 1 : 0,
  };
  for (const [kind, n] of Object.entries(problems)) {
    if (!Number(n)) {
      await db.query("DELETE FROM incidents WHERE kind=$1", [kind]);
      continue;
    }
    await db.query(
      "INSERT INTO incidents(kind,count) VALUES($1,$2) ON CONFLICT(kind) DO UPDATE SET count=excluded.count",
      [kind, n],
    );
  }
  if (!send) return;
  for (const { kind, count } of await rows(
    db,
    "SELECT * FROM incidents WHERE sent IS NULL AND (retry_at IS NULL OR retry_at<=now())",
  )) {
    try {
      await send(kind, count);
      await db.query(
        "UPDATE incidents SET sent=now(),error=null WHERE kind=$1",
        [kind],
      );
    } catch {
      await db.query(
        "UPDATE incidents SET retry_at=now()+interval '15 minutes',error='Delivery failed' WHERE kind=$1",
        [kind],
      );
    }
  }
}
export function operations(app, db, config, services, refresh, fleet) {
  const send = services.sendMail || mailer(process.env, config.origin);
  app.locals.mail = !!send;
  app.get("/api/alerts", (req, res) => res.json({ enabled: !!send }));
  app.post("/api/alerts/test", async (req, res) => {
    if (!send)
      throw new Problem(
        "Set the SMTP host, sender and recipients on the host first.",
      );
    try {
      await send("Test notification", 1);
    } catch {
      throw new Problem(
        "SMTP test failed. Check the relay and recipient settings.",
        502,
      );
    }
    await audit(db, req.session.actor, "email tested", "SMTP");
    res.json({ ok: true });
  });
  const jobs = [
    ["Directory", 900, refresh],
    ["Jamf", 300, fleet.checkGroups],
    ["Profiles", 10, fleet.work],
    ["Alerts", 60, () => monitor(db, config, send)],
    [
      "Maintenance",
      900,
      async () => {
        await db.query("DELETE FROM sessions WHERE expires<=now()");
        await db.query(
          "DELETE FROM setup_redemptions WHERE redeemed_at<now()-interval '1 day'",
        );
        await db.query(
          "DELETE FROM dav_history WHERE created<now()-interval '7 days'",
        );
        await db.query(
          "DELETE FROM dav_versions v WHERE NOT EXISTS(SELECT 1 FROM dav_history h WHERE h.revision=v.revision)",
        );
      },
    ],
  ];
  const running = new Set();
  return function start() {
    const timers = jobs.map(([name, seconds, fn]) => {
      async function run() {
        if (running.has(name)) return;
        running.add(name);
        try {
          await db.query(
            "INSERT INTO tasks(name) VALUES($1) ON CONFLICT(name) DO UPDATE SET attempted=now()",
            [name],
          );
          await fn();
          await db.query(
            "UPDATE tasks SET success=now(),error=null WHERE name=$1",
            [name],
          );
        } catch (e) {
          const message =
            e instanceof Problem
              ? e.message
              : "Operation failed. Check configuration and availability.";
          await db
            .query("UPDATE tasks SET error=$2 WHERE name=$1", [name, message])
            .catch(() => console.error("Could not update task status", name));
        } finally {
          running.delete(name);
        }
      }
      run();
      return setInterval(run, seconds * 1000);
    });
    return () => timers.forEach(clearInterval);
  };
}
