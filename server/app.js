import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { cardDAV } from "./dav.js";
import { fleetRoutes } from "./fleet.js";
import { operations } from "./operations.js";
import express from "express";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import { ZodError } from "zod";
import { Problem } from "./config.js";
import { updaterRoutes } from "./updater.js";
import { auth } from "./auth.js";
import { providers } from "./providers.js";
import { directoryRoutes } from "./directory.js";
export function createApp(db, config, services = providers) {
  const app = express();
  app.disable("x-powered-by");
  if (!config.local) app.set("trust proxy", 1);
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          "connect-src": [
            "'self'",
            "https://login.microsoftonline.com",
            "https://graph.microsoft.com",
          ],
          "script-src": ["'self'"],
          "style-src": ["'self'"],
          "frame-ancestors": ["'none'"],
          "upgrade-insecure-requests": config.local ? null : [],
        },
      },
      strictTransportSecurity: !config.local,
      referrerPolicy: { policy: "no-referrer" },
    }),
  );
  app.get("/auth/setup-bridge", (req, res) => {
    res.removeHeader("Cross-Origin-Opener-Policy");
    res
      .set("Cache-Control", "no-store")
      .type("html")
      .send(
        '<!doctype html><title>Completing Microsoft sign-in</title><body><script src="/bridge.js"></script></body>',
      );
  });
  app.get("/health", async (req, res) => {
    await db.query("SELECT 1");
    res.json({ ok: true });
  });
  cardDAV(app, db, config);
  // Each deployment gets fresh asset URLs even behind an edge cache.
  const version = randomUUID();
  const index = readFileSync(
    new URL("../public/index.html", import.meta.url),
    "utf8",
  ).replace(/\/(style\.css|app\.js|favicon\.ico)"/g, `/$1?v=${version}"`);
  app.get(["/", "/index.html"], (req, res) => {
    res.set("Cache-Control", "no-store").type("html").send(index);
  });
  for (const file of ["app.js", "bridge.js", "style.css", "favicon.ico", "source.tar.gz"])
    app.get("/" + file, (req, res) => {
      res.set("Cache-Control", "no-store").sendFile(file, { root: "public" });
    });
  app.use(
    rateLimit({
      windowMs: 60000,
      limit: 150,
      standardHeaders: true,
      legacyHeaders: false,
    }),
  );
  app.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    if (
      !["GET", "HEAD"].includes(req.method) &&
      (req.headers.origin !== config.origin || !req.is("application/json"))
    )
      throw new Problem("Invalid request origin or type.", 403);
    next();
  });
  app.use(express.json({ limit: "32kb", inflate: false }));
  app.post(
    ["/api/login", "/api/setup"],
    rateLimit({
      limit: 20,
      windowMs: 60000,
      legacyHeaders: false,
      standardHeaders: true,
      message: {
        error: "Too many sign-in attempts. Wait one minute and try again.",
      },
    }),
  );
  auth(app, db, config, services);
  updaterRoutes(app, db, config, services);
  const refresh = directoryRoutes(app, db, config, services);
  const fleet = fleetRoutes(app, db, config, services);
  const start = operations(app, db, config, services, refresh, fleet);
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const error =
      err instanceof Problem
        ? err
        : err instanceof ZodError
          ? new Problem(
              "Invalid fields or unexpected integration response. Check the values and retry.",
            )
          : err.code === "23505"
            ? new Problem("That name or assignment already exists.", 409)
            : err.status === 415
              ? new Problem("Unsupported encoding.", 415)
              : err.type === "entity.too.large"
                ? new Problem("Request too large.", 413)
                : err.type === "entity.parse.failed"
                  ? new Problem("Invalid JSON.")
                  : new Problem("Unexpected server error.", 500);
    if (error.status === 500)
      console.error("Server error", err.name, err.code || "");
    if (req.path === "/auth/callback") return res.redirect("/?signin=failed");
    // Proxies can replace 502 bodies. Keep actionable Microsoft failures visible
    // during certificate changes, including the initial administrator check.
    const certificateFailure =
      error.status === 502 && /^\/api\/certificate\//i.test(req.path);
    res
      .status(certificateFailure ? 422 : error.status)
      .json({ error: error.message });
  });
  return { app, refresh, fleet, start };
}
