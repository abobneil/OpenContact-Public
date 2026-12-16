import { createConnection } from "node:net";
import { Problem } from "./config.js";
import { audit } from "./db.js";
import { version } from "./updates.js";

// The only host operations are read status and request one stable release.
export function hostUpdate(command) {
  return new Promise((resolve, reject) => {
    const socket = createConnection("/run/opencontact/update.sock");
    let response = "";
    socket.setEncoding("utf8");
    socket.setTimeout(2500, () => socket.destroy(Error("Updater timed out")));
    socket.on("error", reject);
    socket.once("connect", () => socket.write(JSON.stringify(command) + "\n"));
    socket.on("data", (chunk) => {
      response += chunk;
      if (response.length > 1024) socket.destroy(Error("Unexpected response"));
    });
    socket.once("end", () => {
      try {
        resolve(JSON.parse(response));
      } catch (e) {
        reject(e);
      }
    });
  });
}

export function updaterRoutes(app, db, config, services) {
  const host = services.hostUpdate || hostUpdate;
  async function status() {
    if (!config.latest) return { phase: "disabled" };
    try {
      return await host({ action: "status" });
    } catch {
      return { phase: "offline" };
    }
  }
  app.locals.updaterStatus = status;
  app.get("/api/updates", async (req, res) => {
    res.json({ version, updater: await status() });
  });
  app.post("/api/updates/check", async (req, res) => {
    if (!config.latest) throw new Problem("Update checks are disabled.", 409);
    const update = await config.latest.refresh();
    res.json({ update: update || null, updater: await status() });
  });
  app.post("/api/updates/install", async (req, res) => {
    const target = req.body?.version;
    if (
      !config.latest ||
      !target ||
      Object.keys(req.body).length !== 1 ||
      target !== config.latest()
    )
      throw new Problem(
        "Check for updates and confirm the latest release.",
        409,
      );
    await audit(db, req.session.actor, "Requested OpenContact update", target);
    let result;
    try {
      result = await host({ action: "install", version: target });
    } catch {
      throw new Problem(
        "The host update service is unavailable. Check its status before retrying.",
        503,
      );
    }
    if (!result.accepted)
      throw new Problem(
        "An update is already in progress or the host declined the request. Refresh to check progress.",
        409,
      );
    res.status(202).json({ updater: result });
  });
}
