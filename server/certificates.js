import { randomUUID } from "node:crypto";
import { z } from "zod";
import { audit, one } from "./db.js";
import { Problem } from "./config.js";
import { fingerprint } from "./certificate-graph.js";
import { newRegistration } from "./registration.js";
import { beginLogin, EntraTokenError } from "./providers.js";
import { integration, saveIntegration } from "./integrations.js";

const changed = () =>
  new Problem("Certificate state changed. Reload Settings and try again.", 409);
function staged(reg, id) {
  const r = reg?.rotation;
  if (!r?.next || r.id !== id) throw changed();
  if (r.busyUntil > Date.now())
    throw new Problem(
      "An Entra request is in progress. Wait a minute and reload Settings.",
      409,
    );
  return r;
}
export function certificateInfo(reg) {
  const r = reg.rotation;
  return {
    fingerprint: fingerprint(reg),
    rotation: r && {
      id: r.id,
      previous: r.previous && {
        fingerprint: r.previous.fingerprint,
        removable: !!(
          r.previous.keyId &&
          reg.objectId &&
          r.previous.keyId !== reg.keyId
        ),
      },
      next: r.next && {
        fingerprint: fingerprint(r.next),
        expires: r.next.expires,
      },
      added: !!r.next?.keyId,
      attempted: !!r.attempted,
      needsId: !!r.needsId,
    },
  };
}
function replacement(reg, id) {
  const r = staged(reg, id);
  if (Date.parse(r.next.expires) <= Date.now())
    throw new Problem(
      "The staged certificate expired. Cancel and start again.",
      409,
    );
  const { rotation, ...rest } = reg;
  return {
    ...rest,
    ...r.next,
    keyId: r.next.keyId,
    rotation: {
      id: r.id,
      previous: { fingerprint: fingerprint(reg), keyId: reg.keyId },
    },
  };
}
async function change(db, config, s, fn) {
  return db.transaction(async (tx) => {
    await tx.query("LOCK TABLE integrations IN SHARE ROW EXCLUSIVE MODE");
    if (
      !(await one(
        tx,
        "SELECT id FROM sessions WHERE id=$1 AND kind='admin' AND expires>now() FOR UPDATE",
        [s.id],
      ))
    )
      throw changed();
    const current = await integration(tx, config, "entra");
    if (!current) throw changed();
    const event = await fn(current);
    await saveIntegration(tx, config, "entra", current);
    await audit(
      tx,
      s.actor,
      event,
      fingerprint(current.rotation?.next || current),
    );
  });
}

// Redeem the authorization code using the new key while normal logins still use the old one.
export async function completeRotation(
  db,
  config,
  services,
  s,
  flow,
  code,
  requireAccess,
) {
  if (s.kind !== "admin" || !code) throw changed();
  const reg = await integration(db, config, "entra");
  const next = replacement(reg, flow.rotation);
  if (next.client !== flow.client) throw changed();
  const actor = await services.signIn(next, flow, code, config.callback);
  if (actor !== s.actor)
    throw new Problem("Use the same administrator account.", 403);
  await requireAccess(next, actor);
  await change(db, config, s, (current) => {
    const final = replacement(current, flow.rotation);
    if (
      final.client !== next.client ||
      final.tenant !== next.tenant ||
      final.certificate !== next.certificate
    )
      throw changed();
    Object.assign(current, final);
    return "Activated Entra certificate";
  });
}

export function certificateRoutes(app, db, config, services) {
  const active = () => integration(db, config, "entra");
  const path = "/api/certificate";
  app.post(path + "/start", async (req, res) => {
    const current = await active();
    if (
      !current ||
      current.rotation ||
      current.client !== req.body.client ||
      fingerprint(current) !== req.body.fingerprint
    )
      throw changed();
    const { certificate, privateKey, expires } = await newRegistration(
      current.tenant,
    );
    await change(db, config, req.session, (reg) => {
      if (
        reg.rotation ||
        reg.certificate !== current.certificate ||
        reg.client !== current.client
      )
        throw changed();
      reg.rotation = {
        id: randomUUID(),
        next: { certificate, privateKey, expires },
      };
      return "Prepared Entra certificate";
    });
    res.json({ ok: true });
  });
  app.get(path + "/download/:id", async (req, res) => {
    const r = staged(await active(), req.params.id);
    res
      .attachment("OpenContact-" + fingerprint(r.next).slice(0, 12) + ".cer")
      .type("application/pkix-cert")
      .send(Buffer.from(r.next.certificate, "base64"));
  });
  app.post(path + "/add", async (req, res) => {
    const { id, objectId } = z
      .object({ id: z.guid(), objectId: z.guid().optional() })
      .strict()
      .parse(req.body);
    const reg = await active();
    const r = staged(reg, id);
    if (r.attempted) throw changed();
    const graph = await services.certificateClient(reg);
    const found =
      reg.objectId || (r.needsId && objectId) ? null : await graph.lookup();
    const issuer = reg.objectId || found?.objectId || objectId;
    if (!issuer) {
      await change(db, config, req.session, (current) => {
        staged(current, id).needsId = true;
        return "Entra application object ID required";
      });
      return res.json({ needsId: true });
    }
    // Commit intent first. A timeout or restart must never generate a second addKey.
    await change(db, config, req.session, (current) => {
      const pending = staged(current, id);
      if (pending.attempted) throw changed();
      pending.attempted = true;
      pending.busyUntil = Date.now() + 60000;
      if (found?.keyId) current.keyId = found.keyId;
      return "Requested Entra certificate upload";
    });
    let keyId;
    try {
      keyId = await graph.add(issuer, r.next.certificate);
    } finally {
      await change(db, config, req.session, (current) => {
        if (current.rotation?.id !== id || !current.rotation.next)
          throw changed();
        delete current.rotation.busyUntil;
        if (keyId) {
          current.objectId = issuer;
          current.rotation.next.keyId = keyId;
        }
        return keyId
          ? "Added Entra certificate"
          : "Entra certificate upload unconfirmed";
      });
    }
    res.json({ ok: true });
  });
  app.post(path + "/verify", async (req, res) => {
    const next = replacement(await active(), req.body.id);
    // A failed prerequisite must not create a sign-in flow or replay addKey.
    let graph;
    try {
      graph = await services.graphClient(next);
    } catch (e) {
      const rejected = e instanceof EntraTokenError && e.invalidClient;
      const detail = e instanceof Problem ? e.message + " " : "";
      const hint = rejected
        ? "Check that the replacement thumbprint is in Entra. Wait a few minutes, then choose Verify and sign in again."
        : "Check the Microsoft connection and retry verification.";
      return res.status(422).json({
        error:
          "Could not authenticate with the replacement certificate. " +
          detail +
          hint +
          " The active certificate is unchanged.",
        retryVerification: rejected,
      });
    }
    try {
      await graph.check();
    } catch (e) {
      const detail =
        e instanceof Problem
          ? e.message
          : "Check directory access and retry verification.";
      throw new Problem(
        "Entra accepted the replacement certificate, but the Microsoft Graph directory check failed. " +
          detail +
          " The active certificate is unchanged.",
        422,
      );
    }
    const { flow, url } = beginLogin(next, config.callback);
    const row = await one(
      db,
      "UPDATE sessions SET flow=$1 WHERE id=$2 AND kind='admin' AND expires>now() RETURNING id",
      [
        JSON.stringify({ ...flow, type: "rotate", rotation: req.body.id }),
        req.session.id,
      ],
    );
    if (!row) throw changed();
    res.json({ url });
  });
  app.post(path + "/cancel", async (req, res) => {
    await change(db, config, req.session, (reg) => {
      staged(reg, req.body.id);
      delete reg.rotation;
      return "Cancelled Entra certificate rotation";
    });
    res.json({ ok: true });
  });
  app.post(path + "/retire", async (req, res) => {
    const { id, manual } = z
      .object({ id: z.guid(), manual: z.boolean() })
      .strict()
      .parse(req.body);
    const current = await active();
    if (!current?.rotation?.previous || current.rotation.id !== id)
      throw changed();
    await (await services.graphClient(current)).check();
    const graph = manual ? null : await services.certificateClient(current);
    await change(db, config, req.session, async (reg) => {
      const prev = reg.rotation?.previous;
      if (
        !prev ||
        reg.rotation.id !== id ||
        reg.certificate !== current.certificate
      )
        throw changed();
      if (!manual) {
        if (!reg.objectId || !prev.keyId || prev.keyId === reg.keyId)
          throw changed();
        // Serialise removal with activation. Never accept a key ID from the browser.
        await graph.remove(reg.objectId, prev.keyId);
      }
      delete reg.rotation;
      return (
        (manual
          ? "Confirmed manual retirement of "
          : "Retired Entra certificate ") + prev.fingerprint
      );
    });
    res.json({ ok: true });
  });
}
