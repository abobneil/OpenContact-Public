import { z } from "zod";
import { one, audit } from "./db.js";
import { digest, open, seal, random, Problem, readToken } from "./config.js";
import { script, newRegistration } from "./registration.js";
import {
  certificateInfo,
  certificateRoutes,
  completeRotation,
} from "./certificates.js";
import { beginLogin } from "./providers.js";
import { integration, saveIntegration } from "./integrations.js";
export { integration, saveIntegration };

// Call under the integrations lock so a host export and a setup session
// always use the same key pair.
export async function prepareRegistration(tx, config) {
  let saved = await integration(tx, config, "pending");
  if (!saved || Date.parse(saved.expires) <= Date.now()) {
    saved = await newRegistration(config.tenant || null);
    await saveIntegration(tx, config, "pending", saved);
  }
  return saved;
}
export function auth(app, db, config, services) {
  const cookie = config.local ? "oc_session" : "__Host-oc_session";
  const options = {
    httpOnly: true,
    secure: !config.local,
    sameSite: "lax",
    path: "/",
  };
  async function session(res, kind, actor, tx = db) {
    const value = random(),
      id = digest(value),
      maxAge = (kind === "admin" ? 480 : kind === "login" ? 10 : 30) * 60000;
    await tx.query(
      "INSERT INTO sessions(id,kind,actor,expires) VALUES ($1,$2,$3,$4)",
      [id, kind, actor, new Date(Date.now() + maxAge)],
    );
    res.cookie(cookie, value, { ...options, maxAge });
    return id;
  }
  const active = () => integration(db, config, "entra");
  const candidate = (s) => s?.candidate && open(config, s.candidate, "pending");
  const handoff = (s, reg) => digest(s.id + ":" + reg.role);
  async function store(s, reg, flow = null) {
    await db.transaction(async (tx) => {
      const changed = await one(
        tx,
        "UPDATE sessions SET candidate=$1,flow=$4 WHERE id=$2 AND candidate IS NOT DISTINCT FROM $3 AND expires>now() RETURNING id",
        [
          seal(config, reg, "pending"),
          s.id,
          s.candidate,
          flow && JSON.stringify(flow),
        ],
      );
      if (!changed)
        throw new Problem("Setup changed. Reload and try again.", 409);
      if (!(await one(tx, "SELECT 1 FROM integrations WHERE name='entra'")))
        await saveIntegration(tx, config, "pending", reg);
    });
  }
  async function verify(s, reg, client) {
    const checked = { ...reg, client: z.guid().parse(client).toLowerCase() };
    if (config.tenant && checked.tenant !== config.tenant)
      throw new Problem("Use the configured tenant.", 403);
    await (await services.graphClient(checked)).check();
    await store(s, checked);
  }
  async function requireAccess(reg, actor) {
    if (!reg.admin) return;
    const graph = await services.graphClient(reg);
    if (!(await graph.administrators.permits(reg.admin, actor)))
      throw new Problem(
        "This account is not an OpenContact administrator.",
        403,
      );
  }
  const directSetup = (pending) =>
    !!pending &&
    (pending.direct ||
      config.client ||
      (!config.setupClient &&
        !pending.guided &&
        !pending.client &&
        !pending.proposed));
  const mayChoose = (s, reg) =>
    !!(
      s?.kind === "setup" &&
      reg?.direct &&
      s.flow?.type === "choose" &&
      s.flow.client === reg.proposed &&
      s.flow.until > Date.now()
    );
  app.use(async (req, res, next) => {
    const value = req.headers.cookie
      ?.split(/;\s*/)
      .find((c) => c.startsWith(cookie + "="))
      ?.slice(cookie.length + 1);
    if (value)
      req.session = await one(
        db,
        "SELECT * FROM sessions WHERE id=$1 AND expires>now()",
        [digest(value)],
      );
    if (
      req.session?.kind === "admin" &&
      req.path.toLowerCase().startsWith("/api/") &&
      req.path !== "/api/logout" &&
      (/^\/api\/(updates\/install\/?$|certificate\/)/i.test(req.path) ||
        Date.now() - new Date(req.session.admin_checked).getTime() >= 300000)
    ) {
      const reg = await active();
      if (reg?.admin) {
        try {
          await requireAccess(reg, req.session.actor);
        } catch (e) {
          if (
            e instanceof Problem &&
            e.status === 502 &&
            /^\/api\/certificate\//i.test(req.path)
          )
            throw new Problem(
              "Could not verify administrator access with the active certificate. " +
                e.message,
              422,
            );
          if (e.status !== 403) throw e;
          await db.query("DELETE FROM sessions WHERE id=$1", [req.session.id]);
          req.session = null;
          throw new Problem(
            "Administrator access has changed. Sign in again.",
            401,
          );
        }
        await db.query("UPDATE sessions SET admin_checked=now() WHERE id=$1", [
          req.session.id,
        ]);
      }
    }
    next();
  });
  app.post("/api/setup", async (req, res) => {
    const token = z.string().max(400).parse(req.body.token);
    const mode = readToken(config, token);
    await db.transaction(async (tx) => {
      await tx.query("LOCK TABLE integrations IN SHARE ROW EXCLUSIVE MODE");
      if (
        mode === "start" &&
        (await one(tx, "SELECT name FROM integrations WHERE name='entra'"))
      )
        throw new Problem("Setup is already complete.", 403);
      const redeemed = await one(
        tx,
        "INSERT INTO setup_redemptions(token_hash) VALUES ($1) ON CONFLICT DO NOTHING RETURNING token_hash",
        [digest(token)],
      );
      if (!redeemed)
        throw new Problem("This setup link has already been used.", 403);
      await tx.query(
        mode === "recover"
          ? "DELETE FROM sessions"
          : "DELETE FROM sessions WHERE kind='setup'",
      );
      const id = await session(res, "setup", "host", tx);
      if (mode === "start") {
        const saved = await prepareRegistration(tx, config);
        await tx.query("UPDATE sessions SET candidate=$1 WHERE id=$2", [
          seal(config, saved, "pending"),
          id,
        ]);
      }
      await audit(tx, "host", mode, "setup");
    });
    res.json({ ok: true });
  });
  app.get("/api/session", async (req, res) => {
    const kind = req.session?.kind;
    const reg = await active();
    const pending = candidate(req.session);
    const info = (r) =>
      r && {
        tenant: r.tenant,
        client: r.client,
        admin: r.admin,
        expires: r.expires,
        thumbprint: digest(Buffer.from(r.certificate, "base64")),
        ...(kind === "admin" && r === reg ? certificateInfo(r) : {}),
      };
    res.json({
      kind: kind === "login" ? null : kind,
      configured: !!reg,
      registration: kind && kind !== "login" ? info(reg) : null,
      setupTenant: ["admin", "setup"].includes(kind)
        ? config.setupTenant
        : undefined,
      setupClient: ["admin", "setup"].includes(kind)
        ? config.setupClient
        : undefined,
      connect: kind === "setup" &&
        !reg &&
        directSetup(pending) && {
          tenant: config.tenant || pending.tenant,
          client:
            config.client || (pending.direct ? pending.proposed : undefined),
          pinned: !!config.client,
          tenantPinned: !!config.tenant,
          choose: mayChoose(req.session, pending),
        },
      pending: pending && {
        direct: pending.direct,
        ...info(pending),
        proposed: pending.proposed,
        principal: pending.principal,
        guided: pending.guided,
      },
      callback: config.callback,
    });
  });
  app.post("/api/logout", async (req, res) => {
    if (req.session)
      await db.query("DELETE FROM sessions WHERE id=$1", [req.session.id]);
    res.clearCookie(cookie, options).json({ ok: true });
  });
  app.post("/api/login", async (req, res) => {
    const test = req.body.test === true;
    const reg = test ? candidate(req.session) : await active();
    if (!reg?.client || (test && reg.direct))
      throw new Problem("Test the Graph connection first.");
    if (!test && req.session?.kind === "login")
      await db.query("DELETE FROM sessions WHERE id=$1", [req.session.id]);
    const id = test ? req.session.id : await session(res, "login", "anonymous");
    const { url, flow } = beginLogin(reg, config.callback);
    await db.query("UPDATE sessions SET flow=$1 WHERE id=$2", [
      JSON.stringify({ ...flow, test }),
      id,
    ]);
    res.json({ url });
  });
  app.get("/auth/callback", async (req, res) => {
    const s = req.session,
      flow = s?.flow;
    if (
      !flow?.state ||
      flow.until <= Date.now() ||
      flow.state !== req.query.state
    )
      throw new Problem(
        "Sign-in expired or invalid. Start sign-in again.",
        403,
      );
    const claimed = await one(
      db,
      "UPDATE sessions SET flow=null WHERE id=$1 AND flow->>'state'=$2 RETURNING id",
      [s.id, flow.state],
    );
    if (claimed && ["connect", "verify-owner"].includes(flow.type)) {
      const pending = candidate(s);
      if (
        s.kind !== "setup" ||
        !pending?.direct ||
        pending.proposed !== flow.client ||
        (await active())
      )
        throw new Problem("Registration changed. Restart setup.", 409);
      const reg = { ...pending, client: pending.proposed };
      if (flow.type === "connect") {
        if (
          req.query.error !== undefined ||
          req.query.tenant !== reg.tenant ||
          String(req.query.admin_consent).toLowerCase() !== "true"
        )
          return res.redirect("/?registration=declined");
        // Admin consent is not an identity token. Get a signed Entra identity
        // using the existing Microsoft browser session before directory access.
        const login = beginLogin(reg, config.callback, true);
        await store(s, pending, { ...login.flow, type: "verify-owner" });
        return res.redirect(login.url);
      }
      if (req.query.error !== undefined || !req.query.code)
        return res.redirect("/?registration=declined");
      let owner;
      try {
        owner = await services.signIn(
          reg,
          flow,
          z.string().parse(req.query.code),
          config.callback,
        );
      } catch {
        return res.redirect("/?registration=owner");
      }
      try {
        await (await services.graphClient(reg)).check();
      } catch {
        return res.redirect("/?registration=permissions");
      }
      await store(s, pending, {
        type: "choose",
        owner,
        client: reg.client,
        until: Date.now() + 15 * 60000,
      });
      return res.redirect("/?registration=choose");
    }
    if (claimed && flow.type === "rotate") {
      try {
        if (req.query.error) throw new Problem("Sign-in cancelled.", 403);
        await completeRotation(
          db,
          config,
          services,
          s,
          flow,
          z.string().min(1).parse(req.query.code),
          requireAccess,
        );
      } catch {
        return res.redirect("/?rotation=failed");
      }
      return res.redirect("/?rotation=complete");
    }
    if (claimed && flow.type === "consent") {
      const reg = candidate(s);
      if (
        !reg?.proposed ||
        reg.proposed !== flow.client ||
        req.query.error !== undefined ||
        req.query.tenant !== reg.tenant ||
        String(req.query.admin_consent).toLowerCase() !== "true"
      )
        return res.redirect("/?registration=declined");
      // A consent redirect is untrusted. Prove access with our own key.
      try {
        await verify(s, reg, reg.proposed);
      } catch {
        return res.redirect("/?registration=retry");
      }
      return res.redirect("/?registration=verified");
    }
    if (!claimed || !req.query.code)
      throw new Problem("Sign-in was cancelled or already used.", 403);
    const reg = flow.test ? candidate(s) : await active();
    if (reg?.client !== flow.client)
      throw new Problem("Registration changed. Try again.", 409);
    const actor = await services.signIn(
      reg,
      flow,
      z.string().parse(req.query.code),
      config.callback,
    );
    // An administrator rotating a signing credential cannot silently replace
    // the installation's selected Entra user or security group with an app role.
    if (flow.test && s.kind === "admin") {
      const existing = await active();
      if (existing?.tenant !== reg.tenant)
        throw new Problem("Tenant changed.", 409);
      if (existing.admin) reg.admin = existing.admin;
    }
    await requireAccess(reg, actor);
    await db.transaction(async (tx) => {
      await tx.query("LOCK TABLE integrations IN SHARE ROW EXCLUSIVE MODE");
      const current = await one(
        tx,
        "DELETE FROM sessions WHERE id=$1 AND expires>now() RETURNING candidate",
        [s.id],
      );
      if (!current || current.candidate !== s.candidate)
        throw new Problem("Session changed. Start sign-in again.", 409);
      if (flow.test) {
        if (
          s.kind === "admin" &&
          (await integration(tx, config, "entra"))?.rotation
        )
          throw new Problem(
            "Finish certificate rotation before replacing the registration.",
            409,
          );
        await saveIntegration(tx, config, "entra", reg);
        await tx.query("DELETE FROM sessions");
        await tx.query("DELETE FROM integrations WHERE name='pending'");
      }
      if (flow.test && s.kind === "setup") res.clearCookie(cookie, options);
      else await session(res, "admin", actor, tx);
      await audit(tx, actor, flow.test ? "activate" : "login", reg.client);
    });
    res.redirect("/");
  });
  app.use("/api", (req, res, next) => {
    if (!["admin", "setup"].includes(req.session?.kind))
      throw new Problem("Open a valid setup link or sign in.", 401);
    next();
  });
  function first(s) {
    const pending = candidate(s);
    if (s.kind !== "setup" || !pending)
      throw new Problem("Use the first-run setup link.", 403);
    return pending;
  }
  app.get("/api/connect/certificate", async (req, res) => {
    const reg = first(req.session);
    res
      .attachment("OpenContact.cer")
      .type("application/pkix-cert")
      .send(Buffer.from(reg.certificate, "base64"));
  });
  app.get("/api/connect/script", async (req, res) => {
    const reg = first(req.session);
    if (!directSetup(reg) || config.client || (await active()))
      throw new Problem("Registration is already configured.", 403);
    res
      .attachment("Prepare-OpenContact.ps1")
      .type("text/plain")
      .send(
        await script(
          { ...reg, tenant: config.tenant || reg.tenant, direct: true },
          config.callback,
        ),
      );
  });
  app.post("/api/connect", async (req, res) => {
    const s = req.session,
      reg = first(s);
    if (!directSetup(reg) || (await active()))
      throw new Problem("Start a new installation first.", 403);
    const tenant = z
      .guid()
      .parse(config.tenant || req.body.tenant || reg.tenant)
      .toLowerCase();
    const client = z
      .guid()
      .parse(config.client || req.body.client || (reg.direct && reg.proposed))
      .toLowerCase();
    const flow = {
      type: "connect",
      client,
      state: random(),
      until: Date.now() + 600000,
    };
    const pending = {
      tenant,
      proposed: client,
      direct: true,
      role: reg.role,
      privateKey: reg.privateKey,
      certificate: reg.certificate,
      expires: reg.expires,
    };
    await store(s, pending, flow);
    const query = new URLSearchParams({
      client_id: client,
      redirect_uri: config.callback,
      state: flow.state,
      scope: "https://graph.microsoft.com/.default",
    });
    res.json({
      url:
        "https://login.microsoftonline.com/" +
        tenant +
        "/v2.0/adminconsent?" +
        query,
    });
  });
  async function picker(s) {
    const reg = first(s);
    if (!mayChoose(s, reg))
      throw new Problem(
        "Connect with Microsoft before choosing an administrator.",
        403,
      );
    return (await services.graphClient({ ...reg, client: reg.proposed }))
      .administrators;
  }
  app.post("/api/connect/search", async (req, res) => {
    const admins = await picker(req.session);
    res.json({ results: await admins.search(req.body.type, req.body.query) });
  });
  app.post("/api/connect/complete", async (req, res) => {
    const s = req.session,
      reg = first(s);
    const admin = await (await picker(s)).select(req.body.type, req.body.id);
    await db.transaction(async (tx) => {
      await tx.query("LOCK TABLE integrations IN SHARE ROW EXCLUSIVE MODE");
      const current = await one(
        tx,
        "SELECT * FROM sessions WHERE id=$1 AND expires>now() FOR UPDATE",
        [s.id],
      );
      if (
        !current ||
        current.candidate !== s.candidate ||
        !mayChoose(current, reg) ||
        (await one(tx, "SELECT 1 FROM integrations WHERE name='entra'"))
      )
        throw new Problem("Setup changed. Reload to continue.", 409);
      const { proposed, ...rest } = reg;
      await saveIntegration(tx, config, "entra", {
        ...rest,
        client: proposed,
        admin,
      });
      await tx.query("DELETE FROM integrations WHERE name='pending'");
      await tx.query("DELETE FROM sessions");
      await audit(
        tx,
        current.flow.owner,
        "choose administrator",
        admin.type + "/" + admin.id,
      );
    });
    res.clearCookie(cookie, options).json({ ok: true });
  });
  app.use("/api/registration", (req, res, next) => {
    if (req.session.kind === "setup" && directSetup(candidate(req.session)))
      throw new Problem("Continue with Microsoft sign-in.", 403);
    next();
  });
  app.post("/api/registration", async (req, res) => {
    const reg = await active();
    const old = candidate(req.session);
    const guided = req.body.guided === true;
    const tenant =
      guided && !req.body.tenant
        ? reg?.tenant || old?.tenant || null
        : z.guid().parse(req.body.tenant).toLowerCase();
    if (
      (reg && reg.tenant !== tenant) ||
      (config.tenant && config.tenant !== tenant)
    )
      throw new Problem(
        "This installation belongs to a different tenant.",
        409,
      );
    const next =
      old &&
      (!old.tenant || old.tenant === tenant) &&
      Date.parse(old.expires) > Date.now()
        ? old
        : await newRegistration(tenant);
    if (next !== old || next.tenant !== tenant || !!next.guided !== guided) {
      next.tenant = tenant;
      next.guided = guided;
      await store(req.session, next);
    }
    res.json(
      guided
        ? {
            role: next.role,
            certificate: next.certificate,
            callback: config.callback,
            binding: handoff(req.session, next),
          }
        : { ok: true },
    );
  });
  app.post("/api/registration/finish", async (req, res) => {
    const reg = candidate(req.session);
    if (!reg?.guided || req.body.binding !== handoff(req.session, reg))
      throw new Problem(
        "Return to the browser where you started setup and retry.",
        409,
      );
    const tenant = z.guid().parse(req.body.tenant).toLowerCase();
    const client = z.guid().parse(req.body.client).toLowerCase();
    if (
      (reg.tenant && reg.tenant !== tenant) ||
      (reg.proposed && reg.proposed !== client)
    )
      throw new Problem(
        "The application or tenant changed. Check the registration.",
        409,
      );
    const principal = z.guid().parse(req.body.principal).toLowerCase();
    await store(req.session, { ...reg, tenant, proposed: client, principal });
    res.json({ ok: true });
  });
  app.post("/api/registration/consent", async (req, res) => {
    const reg = candidate(req.session);
    if (!reg?.proposed) throw new Problem("Finish registration first.");
    const flow = {
      type: "consent",
      client: reg.proposed,
      state: random(),
      until: Date.now() + 600000,
    };
    const saved = await one(
      db,
      "UPDATE sessions SET flow=$1 WHERE id=$2 AND candidate=$3 RETURNING id",
      [JSON.stringify(flow), req.session.id, req.session.candidate],
    );
    if (!saved)
      throw new Problem("Registration changed. Reload and retry.", 409);
    const query = new URLSearchParams({
      client_id: reg.proposed,
      redirect_uri: config.callback,
      state: flow.state,
      scope: "https://graph.microsoft.com/.default",
    });
    res.json({
      url:
        "https://login.microsoftonline.com/" +
        reg.tenant +
        "/v2.0/adminconsent?" +
        query,
    });
  });
  app.get("/api/registration/script", async (req, res) => {
    const reg = candidate(req.session);
    if (!reg) throw new Problem("Choose your tenant first.");
    res
      .attachment("Register-OpenContact.ps1")
      .type("text/plain")
      .send(
        await script(
          reg,
          config.callback,
          reg.guided ? handoff(req.session, reg) : undefined,
        ),
      );
  });
  app.post("/api/registration/check", async (req, res) => {
    const reg = candidate(req.session);
    if (!reg?.tenant) throw new Problem("Choose your tenant first.");
    await verify(req.session, reg, reg.proposed || req.body.client);
    res.json({ ok: true });
  });
  app.use("/api", (req, res, next) => {
    if (req.session.kind !== "admin")
      throw new Problem("Administrator sign-in required.", 403);
    next();
  });
  certificateRoutes(app, db, config, services);
}
