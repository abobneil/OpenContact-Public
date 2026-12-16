import { randomUUID } from "node:crypto";
import { z } from "zod";
import { digest, Problem } from "./config.js";
import { rows, one, audit } from "./db.js";
import { integration } from "./auth.js";
import { fleetStatus } from "./fleet.js";
import { jamfSettings, jamfSetupRoutes } from "./jamf-setup.js";

export function removed(previous, current) {
  const ids = new Set(current.map((c) => c.id));
  return previous.filter((c) => !ids.has(c.id));
}
export function hold(previous, current) {
  const count = removed(previous, current).length;
  return count > 0 && (count * 5 >= previous.length || count >= 50);
}
const stale = () =>
  new Problem("The data changed. Reload and review the latest preview.", 409);
const proof = (data) => digest(JSON.stringify(data));
const input = z.object({
  id: z.guid().optional(),
  name: z.string().trim().min(1).max(128),
  ids: z.array(z.guid()).min(1).max(100),
  version: z.number().int().optional(),
  preview: z.string().optional(),
});

async function publish(db, book, next, actor, approved = false) {
  const pending = !approved && hold(book.contacts, next.contacts);
  const review = pending ? { ...next, id: randomUUID() } : null;
  const data = pending ? book : next;
  return db.transaction(async (tx) => {
    const updated = await one(
      tx,
      `UPDATE books SET name=$1,groups=$2,contacts=$3,review=$4,version=version+1,
   refreshed=CASE WHEN $4::jsonb IS NULL THEN now() ELSE refreshed END, checked=now(),error=null
   WHERE id=$5 AND version=$6 RETURNING id`,
      [
        data.name,
        JSON.stringify(data.groups),
        JSON.stringify(data.contacts),
        review ? JSON.stringify(review) : null,
        book.id,
        book.version,
      ],
    );
    if (!updated) throw stale();
    await audit(
      tx,
      actor,
      pending ? "hold" : approved ? "approve" : "publish",
      book.id,
    );
    return { pending };
  });
}
export function directoryRoutes(app, db, config, services) {
  const graph = async () =>
    services.graphClient(await integration(db, config, "entra"));
  const jamf = async () => {
    const credentials = await integration(db, config, "jamf");
    if (!credentials) throw new Problem("Connect Jamf Pro first.");
    return services.jamfClient(credentials, config);
  };
  app.get("/api/console", async (req, res) => {
    const books = await rows(db, "SELECT * FROM books ORDER BY name");
    const assignments = await rows(
      db,
      "SELECT * FROM assignments ORDER BY name",
    );
    res.json({
      books,
      mail: !!app.locals.mail,
      update: config.latest?.(),
      updater: await app.locals.updaterStatus(),
      assignments,
      ...(await fleetStatus(db)),
      ...(await jamfSettings(db, config)),
    });
  });
  app.post("/api/entra/check", async (req, res) => {
    await (await graph()).check();
    res.json({ ok: true });
  });
  app.get("/api/groups", async (req, res) =>
    res.json(await (await graph()).groups()),
  );
  app.post("/api/books", async (req, res) => {
    const { id, name, ids, version, preview } = input.parse(req.body);
    const book = id && (await one(db, "SELECT * FROM books WHERE id=$1", [id]));
    if (id && (!book || book.version !== version)) throw stale();
    const data = { name, ...(await (await graph()).roster(ids)) };
    if (!preview)
      return res.json({
        ...data,
        preview: proof(data),
        removed: book ? removed(book.contacts, data.contacts) : [],
      });
    if (preview !== proof(data)) throw stale();
    if (book) return res.json(await publish(db, book, data, req.session.actor));
    const key = randomUUID();
    await db.transaction(async (tx) => {
      await tx.query(
        "INSERT INTO books(id,name,groups,contacts) VALUES ($1,$2,$3,$4)",
        [key, name, JSON.stringify(data.groups), JSON.stringify(data.contacts)],
      );
      await audit(tx, req.session.actor, "create", key);
    });
    res.json({ id: key });
  });
  app.post("/api/books/delete", async (req, res) => {
    const { id, version } = z
      .object({ id: z.guid(), version: z.number().int() })
      .parse(req.body);
    await db.transaction(async (tx) => {
      const deleted = await one(
        tx,
        "DELETE FROM books WHERE id=$1 AND version=$2 AND NOT EXISTS(SELECT 1 FROM assignments WHERE book=$1) RETURNING id",
        [id, version],
      );
      if (!deleted)
        throw new Problem(
          "Remove all assignments and check the book version before deleting.",
          409,
        );
      await audit(tx, req.session.actor, "delete book", id);
    });
    res.json({ ok: true });
  });
  app.post("/api/review", async (req, res) => {
    const { id, proposal, approve } = z
      .object({ id: z.guid(), proposal: z.guid(), approve: z.boolean() })
      .parse(req.body);
    const book = await one(db, "SELECT * FROM books WHERE id=$1", [id]);
    if (!book?.review || book.review.id !== proposal) throw stale();
    if (approve) {
      // A held proposal may be days old. Re-read it before granting access.
      const r = book.review;
      const next = await (await graph()).roster(r.groups.map((g) => g.id));
      const canonical = (value) =>
        JSON.stringify(value, (_, v) =>
          v && typeof v === "object" && !Array.isArray(v)
            ? Object.fromEntries(
                Object.entries(v).sort(([a], [b]) => a.localeCompare(b)),
              )
            : v,
        );
      if (
        canonical(next) !==
        canonical({ groups: r.groups, contacts: r.contacts })
      ) {
        await publish(db, book, { name: r.name, ...next }, req.session.actor);
        return res.json({ changed: true });
      }
      await publish(db, book, book.review, req.session.actor, true);
    } else
      await db.transaction(async (tx) => {
        const result = await one(
          tx,
          "UPDATE books SET review=null,version=version+1 WHERE id=$1 AND version=$2 RETURNING id",
          [id, book.version],
        );
        if (!result) throw stale();
        await audit(tx, req.session.actor, "reject", id);
      });
    res.json({ ok: true });
  });
  jamfSetupRoutes(app, db, config, services);
  app.get("/api/targets", async (req, res) =>
    res.json(await (await jamf()).groups()),
  );
  app.post("/api/assignments", async (req, res) => {
    const { book, target, preview, remove, previous } = z
      .object({
        book: z.guid(),
        target: z.string().regex(/^\d+$/),
        preview: z.string().optional(),
        remove: z.boolean().default(false),
        previous: z
          .object({
            book: z.guid(),
            target: z.string().regex(/^\d+$/),
            revision: z.number().int(),
          })
          // Older tabs send null when the draft has no previous assignment.
          .nullish()
          .transform((value) => value ?? undefined),
      })
      .parse(req.body);
    const existing = await rows(
      db,
      "SELECT * FROM assignments ORDER BY book,target",
    );
    const prior =
      previous &&
      existing.find(
        (a) => a.book === previous.book && a.target === previous.target,
      );
    if (
      previous &&
      (!prior || prior.live || remove || prior.revision !== previous.revision)
    )
      throw stale();
    const row = existing.find((a) => a.book === book && a.target === target);
    if (!row && remove) throw stale();
    if (row?.live && remove)
      throw new Problem("Pause this assignment before deleting it.", 409);
    if (row && !remove && row !== prior)
      throw new Problem("This assignment already exists.", 409);
    const { name, devices } = remove
      ? row
      : await (await jamf()).devices(target);
    const others = new Set(
      existing
        .filter((a) => a !== prior && a.book === book && a.target !== target)
        .flatMap((a) => a.devices.map((d) => d.id)),
    );
    const impact = devices.filter((d) => !others.has(d.id));
    const checksum = proof({
      book,
      target,
      remove,
      name,
      devices,
      impact,
      previous,
    });
    if (!preview) return res.json({ name, devices, impact, preview: checksum });
    if (preview !== checksum) throw stale();
    await db.transaction(async (tx) => {
      if (previous || remove) {
        const old = previous || row;
        const deleted = await one(
          tx,
          "DELETE FROM assignments WHERE book=$1 AND target=$2 AND NOT live AND revision=$3 RETURNING book",
          [old.book, old.target, old.revision],
        );
        if (!deleted) throw stale();
      }
      if (!remove)
        await tx.query(
          "INSERT INTO assignments(book,target,name,devices) VALUES ($1,$2,$3,$4)",
          [book, target, name, JSON.stringify(devices)],
        );
      await audit(
        tx,
        req.session.actor,
        remove ? "remove draft" : previous ? "edit draft" : "assign draft",
        book + "/" + target,
      );
    });
    res.json({ ok: true });
  });
  let running = false;
  async function refresh(actor = "scheduler") {
    if (running) throw new Problem("Refresh already in progress.", 409);
    running = true;
    try {
      const books = await rows(db, "SELECT * FROM books WHERE review IS NULL");
      if (!books.length) return;
      const client = await graph().catch(() => null);
      for (const book of books) {
        try {
          if (!client) throw new Problem("Graph sign-in failed.");
          const data = await client.roster(book.groups.map((g) => g.id));
          await publish(db, book, { ...data, name: book.name }, actor);
        } catch (error) {
          if (error.status === 409) continue;
          await db.query(
            "UPDATE books SET error=$1,checked=now() WHERE id=$2 AND version=$3",
            [
              error instanceof Problem
                ? error.message
                : "Refresh failed. Previous data retained.",
              book.id,
              book.version,
            ],
          );
        }
      }
    } finally {
      running = false;
    }
  }
  app.post("/api/refresh", async (req, res) => {
    await refresh(req.session.actor);
    res.json({ ok: true });
  });
  return refresh;
}
