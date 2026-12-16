import { updateCheck } from "./updates.js";
import { integration } from "./auth.js";
import { database } from "./db.js";
import { settings } from "./config.js";
import { createApp } from "./app.js";
const config = settings(process.env);
if (!config.local && !process.env.DATABASE_URL)
  throw Error("Set DATABASE_URL for an HTTPS deployment.");
const db = await database(
  process.env.DATABASE_URL,
  undefined,
  process.env.OC_REQUIRE_RESTRICTED_DB === "1",
);
// Check host bindings before exposing the console or running background jobs.
const entra = await integration(db, config, "entra");
if (entra && config.tenant && entra.tenant !== config.tenant)
  throw Error("Stored Entra tenant differs from ENTRA_TENANT_ID.");
for (const name of ["jamf", "jamf-pending"]) {
  const jamf = await integration(db, config, name);
  if (
    jamf &&
    config.jamfOrigin &&
    jamf.origin !== new URL(config.jamfOrigin).origin
  )
    throw Error("Stored Jamf tenant differs from JAMF_ORIGIN.");
}
if (!config.local && process.env.OC_UPDATE_CHECK !== "0") {
  config.latest = updateCheck();
  config.latest();
}
const { app, start } = createApp(db, config);
const server = app.listen(3000, config.local ? "127.0.0.1" : "0.0.0.0", () =>
  console.log("OpenContact listening for " + config.origin),
);
server.headersTimeout = 15000;
server.requestTimeout = 30000;
const stop = start();
for (const event of ["SIGTERM", "SIGINT"])
  process.once(event, () => {
    stop();
    server.close(() => db.close());
  });
