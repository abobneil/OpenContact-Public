import { randomUUID } from "node:crypto";
import { z } from "zod";
import { rows, one, audit } from "./db.js";
import { Problem, random, seal, open, digest } from "./config.js";
import { InvalidProfile } from "./jamf.js";
import { integration } from "./auth.js";

const failure = (e) =>
  e instanceof Problem
    ? e.message
    : "Jamf returned an unexpected response. Verify connectivity and API permissions.";
const conflict = () =>
  new Problem("Assignment changed. Review the latest device list.", 409);
const newDevice = async (tx, config, id) => {
  const account = randomUUID(),
    secret = random();
  await tx.query(
    `UPDATE devices SET account=$2,pending=$3,state='queued',last_read=null,attempted=null,changed=now(),attempts=0,retry_at=now(),observed=null,error=null
 WHERE id=$1 AND NOT blocked AND account IS NULL`,
    [id, account, seal(config, secret, account)],
  );
};

// Run in the same transaction as each change in eligibility. Loss of the last
// grant immediately disables reads, independently of the Jamf cleanup job.
export async function reconcile(tx, config) {
  await tx.query(`INSERT INTO devices(id,name)
 SELECT device,max(name) FROM device_grants GROUP BY device
 ON CONFLICT (id) DO UPDATE SET name=excluded.name WHERE devices.name<>excluded.name`);
  await tx.query(`UPDATE devices SET state='removing',verifier=null,pending=null,retry_at=now(),attempts=0,changed=now(),error=null
 WHERE account IS NOT NULL AND state<>'removing' AND (blocked OR NOT EXISTS(SELECT 1 FROM device_grants g WHERE g.device=devices.id))`);
  const needing = await rows(
    tx,
    `SELECT id FROM devices WHERE NOT blocked AND account IS NULL AND EXISTS(
   SELECT 1 FROM device_grants g WHERE g.device=devices.id AND g.checked>now()-interval '24 hours')`,
  );
  for (const { id } of needing) await newDevice(tx, config, id);
}

export async function fleetStatus(db) {
  const devices = await rows(
    db,
    `SELECT id,name,state,blocked,last_read,changed,error,profile,retry_at,observed,
 EXISTS(SELECT 1 FROM device_grants g WHERE g.device=id AND g.checked>now()-interval '24 hours') AS eligible
 FROM devices ORDER BY name,id`,
  );
  return {
    devices,
    tasks: await rows(db, "SELECT * FROM tasks ORDER BY name"),
    incidents: await rows(db, "SELECT * FROM incidents ORDER BY opened DESC"),
    audit: await rows(db, "SELECT * FROM audit ORDER BY at DESC LIMIT 80"),
  };
}

export function fleetRoutes(app, db, config, services) {
  async function jamf() {
    const reg = await integration(db, config, "jamf");
    if (!reg) throw new Problem("Connect Jamf Pro before deploying.");
    return services.jamfClient(reg, config);
  }
  app.post("/api/jamf/check", async (req, res) => {
    const client = await jamf();
    const groups = await client.groups();
    await client.profiles.list();
    if (groups.length) await client.devices(groups[0].id);
    res.json({ groups: groups.length });
  });
  app.post("/api/deploy", async (req, res) => {
    const { book, target, mode, pilot, confirm, encrypted } = z
      .object({
        book: z.guid(),
        target: z.string().regex(/^\d+$/),
        mode: z.enum(["pilot", "group", "pause"]),
        pilot: z.string().regex(/^\d+$/).optional(),
        confirm: z.string().optional(),
        encrypted: z.boolean().optional(),
      })
      .parse(req.body);
    const current = await one(
      db,
      "SELECT * FROM assignments WHERE book=$1 AND target=$2",
      [book, target],
    );
    if (!current) throw conflict();
    const live = mode !== "pause";
    if (live && !config.origin.startsWith("https://"))
      throw new Problem("Configure your public HTTPS origin before deploying.");
    const selected = mode === "pilot" ? pilot : null;
    let { name, devices } = current;
    if (live) {
      const client = await jamf();
      await client.profiles.list();
      ({ name, devices } = await client.devices(target));
      if (!devices.length)
        throw new Problem("Select a populated mobile device group.");
      if (mode === "pilot" && !devices.some((d) => d.id === selected))
        throw new Problem("Choose a pilot device in this Jamf group.");
    }
    const before = current.live
      ? current.devices.filter((d) => !current.pilot || current.pilot === d.id)
      : [];
    const after = live
      ? devices.filter((d) => !selected || selected === d.id)
      : [];
    const others = await rows(
      db,
      "SELECT DISTINCT device FROM device_grants WHERE book=$1 AND target<>$2",
      [book, target],
    );
    const covered = new Set(others.map((d) => d.device));
    const blocked = new Set(
      (await rows(db, "SELECT id FROM devices WHERE blocked")).map((d) => d.id),
    );
    const change = (a, b) =>
      a.filter(
        (d) =>
          !covered.has(d.id) &&
          !blocked.has(d.id) &&
          !b.some((other) => other.id === d.id),
      );
    const impact = {
      add: change(after, before),
      remove: change(before, after),
      blocked: after.filter((d) => blocked.has(d.id)),
      total: after.length,
    };
    const token = digest(
      JSON.stringify([
        book,
        target,
        current.revision,
        mode,
        selected,
        after.map((d) => d.id),
        impact,
      ]),
    );
    if (!confirm) return res.json({ ...impact, confirm: token });
    if (confirm !== token) throw conflict();
    if (live && !encrypted)
      throw new Problem(
        "Confirm your MDM profile delivery and target selection.",
      );
    await db.transaction(async (tx) => {
      const result = await one(
        tx,
        `UPDATE assignments SET name=$3,devices=$4,live=$5,pilot=$6,checked=now(),failure=null,revision=revision+1 WHERE book=$1 AND target=$2 AND revision=$7 RETURNING book`,
        [
          book,
          target,
          name,
          JSON.stringify(devices),
          live,
          selected,
          current.revision,
        ],
      );
      if (!result) throw conflict();
      await reconcile(tx, config);
      await audit(
        tx,
        req.session.actor,
        "deploy " + mode,
        book + "/" + target + " (" + after.length + ")",
      );
    });
    res.json({ ok: true });
  });
  app.post("/api/device", async (req, res) => {
    const { id, action } = z
      .object({
        id: z.string().regex(/^\d+$/),
        action: z.enum(["revoke", "authorize", "retry", "rotate"]),
      })
      .parse(req.body);
    await db.transaction(async (tx) => {
      const d = await one(tx, "SELECT * FROM devices WHERE id=$1 FOR UPDATE", [
        id,
      ]);
      if (!d) throw new Problem("Device not found.", 404);
      if (action === "retry" && d.state === "inactive")
        throw new Problem("No pending work for this device.");
      if (action === "retry")
        await tx.query(
          "UPDATE devices SET retry_at=now(),observed=null WHERE id=$1",
          [id],
        );
      else if (action === "rotate") {
        if (d.blocked || !d.account)
          throw new Problem("This device has no active credential.");
        await tx.query(
          "UPDATE devices SET verifier=null,pending=null,state='removing',retry_at=now(),changed=now() WHERE id=$1",
          [id],
        );
      } else {
        if (action === "authorize" && d.account)
          throw new Problem("Wait for Jamf cleanup before reauthorizing.");
        await tx.query(
          "UPDATE devices SET blocked=$2,changed=now() WHERE id=$1",
          [id, action === "revoke"],
        );
      }
      await reconcile(tx, config);
      await audit(tx, req.session.actor, action, id);
    });
    res.json({ ok: true });
  });

  let polling = false,
    working = false;
  async function checkGroups() {
    if (polling) return;
    polling = true;
    try {
      const rules = await rows(
        db,
        "SELECT DISTINCT target FROM assignments WHERE live",
      );
      if (!rules.length) return;
      const client = await jamf();
      let errors = 0;
      for (const { target } of rules) {
        const at = new Date();
        try {
          const { name, devices } = await client.devices(target);
          await db.transaction(async (tx) => {
            await tx.query(
              `UPDATE assignments SET devices=$1,name=$2,checked=now(),failure=null,
            revision=revision+CASE WHEN devices<>$1::jsonb THEN 1 ELSE 0 END WHERE target=$3 AND live AND checked<=$4`,
              [JSON.stringify(devices), name, target, at],
            );
            await reconcile(tx, config);
          });
        } catch (e) {
          errors++;
          await db.query(
            "UPDATE assignments SET failure=$1 WHERE live AND target=$2",
            [failure(e), target],
          );
        }
      }
      if (errors)
        throw new Problem(
          "One or more Jamf group checks failed. Cached memberships retained.",
          502,
        );
    } finally {
      polling = false;
    }
  }
  async function processDevice(client, d) {
    const profiles = client.profiles;
    if (d.state === "removing") {
      if (d.attempted || d.profile) await profiles.inspect(d, true);
      await db.transaction(async (tx) => {
        await tx.query(
          `UPDATE devices SET account=null,profile=null,state='inactive',error=null,retry_at=null,attempted=null,changed=now(),observed=null WHERE account=$1 AND state='removing'`,
          [d.account],
        );
        await tx.query("DELETE FROM dav_history WHERE account=$1", [d.account]);
        await audit(tx, "worker", "profile withdrawn", d.id);
        await reconcile(tx, config);
      });
      return;
    }
    if (d.state === "queued") {
      const secret = open(config, d.pending, d.account);
      // Establish durable intent first. Recover a successful but unacknowledged
      // create by matching the unique account name before any repeat POST.
      const claimed = await one(
        db,
        `UPDATE devices SET attempted=now() WHERE account=$1 AND NOT blocked AND state='queued' AND EXISTS(SELECT 1 FROM device_grants WHERE device=$2 AND checked>now()-interval '24 hours') RETURNING id`,
        [d.account, d.id],
      );
      if (!claimed) return;
      let profile = d.attempted ? await profiles.inspect(d) : null;
      if (!profile) {
        profile = await profiles.create(d, config.origin, secret);
        await db.query("UPDATE devices SET profile=$1 WHERE account=$2", [
          profile,
          d.account,
        ]);
        if (!(await profiles.inspect({ ...d, profile })))
          throw new Problem(
            "Waiting for Jamf to return the scoped profile.",
            502,
          );
      }
      const saved = await one(
        db,
        `UPDATE devices SET profile=$1,verifier=$2,pending=null,state='requested',error=null,changed=now(),retry_at=now()+interval '2 minutes',attempts=0
       WHERE account=$3 AND state='queued' AND NOT blocked RETURNING id`,
        [profile, digest(secret), d.account],
      );
      if (saved) await audit(db, "worker", "profile requested", d.id);
      return;
    }
    if (!(await profiles.inspect(d)))
      throw new InvalidProfile(
        "Managed profile is absent in Jamf. Verify the device before reauthorizing.",
        502,
      );
    const installed = await profiles.installed(d);
    await db.query(
      `UPDATE devices SET state=$1,observed=now(),error=null,attempts=0,retry_at=now()+interval '30 minutes'
   WHERE account=$2 AND state IN ('requested','installed')`,
      [installed ? "installed" : "requested", d.account],
    );
  }
  async function work() {
    if (working) return;
    working = true;
    try {
      const due = await rows(
        db,
        `SELECT * FROM devices WHERE retry_at<=now() AND
     (state='removing' OR EXISTS(SELECT 1 FROM device_grants g WHERE g.device=devices.id AND g.checked>now()-interval '24 hours'))
     ORDER BY CASE state WHEN 'removing' THEN 0 WHEN 'queued' THEN 1 ELSE 2 END,retry_at LIMIT 20`,
      );
      if (!due.length) return;
      const client = await jamf();
      for (const device of due) {
        try {
          await processDevice(client, device);
        } catch (e) {
          if (e instanceof InvalidProfile && device.state !== "removing") {
            await db.query(
              "UPDATE devices SET verifier=null,blocked=true,pending=null,state='removing',retry_at=now(),error=$1 WHERE account=$2",
              [failure(e), device.account],
            );
            await audit(db, "worker", "blocked invalid profile", device.id);
            continue;
          }
          const delay = Math.min(3600, 60 * 2 ** device.attempts);
          await db.query(
            `UPDATE devices SET attempts=attempts+1,error=$1,retry_at=now()+$2*interval '1 second' WHERE account=$3 AND state=$4`,
            [failure(e), delay, device.account, device.state],
          );
        }
      }
    } finally {
      working = false;
    }
  }
  app.post("/api/fleet/check", async (req, res) => {
    await checkGroups();
    await work();
    res.json({ ok: true });
  });
  return { checkGroups, work };
}
