import { z } from "zod";
import { digest, Problem } from "./config.js";
import { readJson } from "./http.js";
import { jamfHost } from "./providers.js";
import { audit } from "./db.js";
import { integration, saveIntegration } from "./auth.js";

// Only the separate setup account can create roles or clients.
const privileges = [
  "Read Smart Mobile Device Groups",
  "Read Static Mobile Device Groups",
  "Read Mobile Devices",
  "Read iOS Configuration Profiles",
  "Create iOS Configuration Profiles",
  "Delete iOS Configuration Profiles",
];
const setupLabel = (config) =>
  "OpenContact " + digest(config.origin).slice(0, 10);
const endpoint = z.string().trim().url().max(512);
const clientKey = z.string().trim().min(1).max(200);
const secretValue = z.string().min(1).max(2048);
const manual = z.object({
  origin: endpoint,
  client: clientKey,
  secret: secretValue,
});
const account = z.object({
  origin: endpoint,
  username: z
    .string()
    .trim()
    .min(1)
    .max(255)
    .regex(/^[^:\r\n]+$/),
  password: secretValue,
});
const login = account.extend({ confirm: z.literal(true) });
const id = z
  .union([z.string().regex(/^[1-9]\d*$/), z.number().int().positive()])
  .transform(String);
const same = (actual, expected) =>
  Array.isArray(actual) &&
  actual.length === expected.length &&
  expected.every((p) => actual.includes(p));

// Only translate known fields. Jamf descriptions may contain submitted values.
async function validationHint(response, body) {
  const errors = await readJson(response, 65536)
    .then((data) => data?.errors)
    .catch(() => null);
  if (!Array.isArray(errors)) return "";
  for (const issue of errors) {
    const field = issue?.field;
    if (typeof field !== "string") continue;
    const index = /^privileges\[(\d+)\]$/.exec(field);
    const name = index && body?.privileges?.[Number(index[1])];
    if (name) return " Jamf rejected the privilege “" + name + "”.";
    if (field === "privileges" || index)
      return " Jamf rejected the API role privileges.";
    if (field === "displayName")
      return " Jamf rejected the name. It may already be in use.";
    if (field === "authorizationScopes")
      return " Jamf rejected the client’s role assignment.";
    if (field === "accessTokenLifetimeSeconds")
      return " Jamf rejected the token lifetime.";
  }
  return "";
}

// These POSTs can create objects or rotate a secret. Never retry a write,
// follow a redirect, or include a response body in an error.
async function jamfRequest(
  origin,
  path,
  authorization,
  body,
  { method = "POST", optionalRead = false } = {},
) {
  let result;
  try {
    result = await fetch(origin + "/api/v1/" + path, {
      method,
      redirect: "manual",
      signal: AbortSignal.timeout(12000),
      headers: {
        authorization,
        accept: "application/json",
        ...(body && { "content-type": "application/json" }),
      },
      body: body && JSON.stringify(body),
    });
  } catch (e) {
    const code = e.cause?.code;
    const reason =
      e.name === "TimeoutError"
        ? "The Jamf request timed out."
        : ["ENOTFOUND", "EAI_AGAIN"].includes(code)
          ? "The OpenContact server could not resolve the Jamf hostname."
          : /CERT|TLS|SSL/.test(code || "")
            ? "The OpenContact server could not verify a secure connection to Jamf."
            : "The OpenContact server could not reach Jamf Pro.";
    throw new Problem(reason, 422);
  }
  const status = result.status;
  if (status >= 300 && status < 400)
    throw new Problem(
      "Jamf redirected the API request (HTTP " +
        status +
        "). Use the direct Jamf Pro tenant URL.",
      422,
    );
  if (!result.ok) {
    if (method === "GET" && optionalRead && status === 403) return null;
    const hint =
      status === 400 && body
        ? await validationHint(result, body)
        : status === 429
          ? " Pause before trying again."
          : status === 401 && path === "auth/token"
            ? " Check the standard Jamf username, password and account lock status."
            : status === 403
              ? " Check the account privileges and any API access restrictions."
              : "";
    throw new Problem("Jamf Pro returned HTTP " + status + "." + hint, 422);
  }
  if (path !== "auth/invalidate-token") {
    try {
      return await readJson(result, 2 * 1024 * 1024);
    } catch {
      throw new Problem(
        "Jamf did not return API data. Check the direct tenant URL.",
        422,
      );
    }
  }
}

async function withSetupLogin(input, work) {
  const { origin } = input;
  let auth;
  try {
    const credentials = Buffer.from(
      input.username + ":" + input.password,
    ).toString("base64");
    const result = await jamfRequest(
      origin,
      "auth/token",
      "Basic " + credentials,
    );
    auth = "Bearer " + z.string().min(1).regex(/^\S+$/).parse(result.token);
  } catch (e) {
    throw new Problem(
      "Jamf API sign-in failed. " +
        (e instanceof Problem
          ? e.message
          : "Jamf did not issue an API token.") +
        " Use a Jamf Pro account with its own password. SSO is unavailable here.",
      422,
    );
  } finally {
    delete input.password;
    delete input.username;
  }
  let result, failure, warning;
  try {
    result = await work(auth);
  } catch (e) {
    failure = e;
  } finally {
    try {
      await jamfRequest(origin, "auth/invalidate-token", auth);
    } catch {
      warning =
        "Jamf could not confirm sign-out. The temporary setup token may remain valid until expiry.";
    }
  }
  if (failure) {
    if (failure instanceof Problem && warning) failure.message += " " + warning;
    throw failure;
  }
  return { ...result, warning };
}

const setupRights = ["Create API Roles", "Create API Integrations"];
// Read only the effective rights for the current account. Never combine
// unrelated sites or send the Jamf account record back to the browser.
async function checkAccess(input) {
  return withSetupLogin(input, async (auth) => {
    let details;
    try {
      details = await jamfRequest(input.origin, "auth", auth, undefined, {
        method: "GET",
      });
    } catch (e) {
      throw new Problem(
        "Jamf API sign-in succeeded, but checking privileges failed. " +
          (e instanceof Problem
            ? e.message
            : "Review the account in Jamf Pro."),
        422,
      );
    }
    const user = details?.account;
    const bySite = user?.privilegesBySite;
    const rights = bySite?.["-1"] ?? bySite?.[user?.currentSiteId];
    let missing = null;
    if (
      user?.accessLevel === "FullAccess" &&
      user.privilegeSet === "ADMINISTRATOR"
    )
      missing = [];
    else if (
      user?.accessLevel === "FullAccess" &&
      Array.isArray(rights) &&
      rights.every((p) => typeof p === "string")
    )
      missing = setupRights.filter((p) => !rights.includes(p));
    else if (
      user?.accessLevel === "GroupBasedAccess" &&
      Array.isArray(details.accountGroups)
    ) {
      const groups = details.accountGroups.filter(
        (g) => g?.accessLevel === "FullAccess",
      );
      if (
        groups.some((g) => g.privilegeSet === "ADMINISTRATOR") ||
        setupRights.every((p) =>
          groups.some(
            (g) => Array.isArray(g.privileges) && g.privileges.includes(p),
          ),
        )
      )
        missing = [];
    }
    return { missing, siteLimited: user?.accessLevel === "SiteAccess" };
  });
}

// The setup account may only have Create permissions. Use catalog and
// name lookups when allowed, without adding read rights to the runtime client.
const optionalGet = (origin, path, auth) =>
  jamfRequest(origin, path, auth, undefined, {
    method: "GET",
    optionalRead: true,
  });

async function requestedPrivileges(origin, auth) {
  const catalog = await optionalGet(origin, "api-role-privileges", auth);
  if (catalog === null) return privileges;
  if (!Array.isArray(catalog?.privileges))
    throw new Problem("Jamf did not return a privilege list.", 422);
  const available = new Set(catalog.privileges);
  return privileges.map((name) => {
    if (available.has(name)) return name;
    // Some catalogs use the Classic API object label for this same resource.
    const equivalent = name.replace(
      "iOS Configuration Profiles",
      "Mobile Device Configuration Profiles",
    );
    if (available.has(equivalent)) return equivalent;
    throw new Problem(
      "Jamf’s API role catalog does not list “" +
        name +
        "”. No role or client was created.",
      422,
    );
  });
}

async function lookupByName(origin, auth, resource, label) {
  const filter = encodeURIComponent('displayName=="' + label + '"');
  const page = await optionalGet(origin, resource + "?filter=" + filter, auth);
  if (page === null) return null;
  if (
    !Array.isArray(page?.results) ||
    page.results.length !== page.totalCount ||
    page.results.length > 1 ||
    page.results.some((row) => row?.displayName !== label)
  )
    throw new Problem(
      "Jamf did not return a unique match for “" +
        label +
        "”. No changes were made.",
      422,
    );
  return page.results[0] || null;
}

async function provision(input, label, persist) {
  const { origin } = input;
  return withSetupLogin(input, async (auth) => {
    let stage = "checking the tenant’s privilege names";
    try {
      const requested = await requestedPrivileges(origin, auth);
      stage = "checking for an existing API client";
      if (await lookupByName(origin, auth, "api-integrations", label))
        throw new Problem(
          "An API client named “" +
            label +
            "” already exists. Its secret was not changed. Choose Use an existing API client if you have its credentials.",
          409,
        );
      stage = "checking for an existing API role";
      const existing = await lookupByName(origin, auth, "api-roles", label);
      if (!existing) stage = "creating the API role";
      const role =
        existing ??
        (await jamfRequest(origin, "api-roles", auth, {
          displayName: label,
          privileges: requested,
        }));
      const roleId = id.parse(role.id);
      if (role.displayName !== label || !same(role.privileges, requested))
        throw new Problem(
          "The role “" +
            label +
            "” does not match the six required privileges. OpenContact did not edit the role or create a client.",
          409,
        );
      stage = "creating the API client";
      const app = await jamfRequest(origin, "api-integrations", auth, {
        displayName: label,
        authorizationScopes: [label],
        enabled: true,
        accessTokenLifetimeSeconds: 300,
      });
      const integrationId = id.parse(app.id);
      if (
        app.displayName !== label ||
        app.enabled !== true ||
        !same(app.authorizationScopes, [label])
      )
        throw Error();
      const client = clientKey.parse(app.clientId);
      stage = "generating the API client secret";
      const keys = await jamfRequest(
        origin,
        "api-integrations/" + integrationId + "/client-credentials",
        auth,
      );
      if (keys.clientId !== client) throw Error();
      const secret = secretValue.parse(keys.clientSecret);
      stage = "saving the new client";
      await persist({ origin, client, secret, label, roleId, integrationId });
    } catch (e) {
      const reason =
        e instanceof Problem ? e.message : "The result could not be verified.";
      throw new Problem(
        "Jamf API sign-in succeeded. Setup stopped while " +
          stage +
          ". " +
          reason,
        e instanceof Problem ? e.status : 422,
      );
    }
  });
}

export async function jamfSettings(db, config) {
  const current = await integration(db, config, "jamf");
  const pending = await integration(db, config, "jamf-pending");
  return {
    jamf: current && {
      origin: current.origin,
      client: current.client,
      label: current.label,
    },
    jamfSetup: {
      origin: current?.origin || pending?.origin || config.jamfOrigin,
      pending: !!pending,
      label: pending?.label || setupLabel(config),
      privileges,
    },
  };
}

export function jamfSetupRoutes(app, db, config, services) {
  // One app process per installation. Serialize automatic and manual changes
  // without holding a database transaction across Jamf network requests.
  let connecting = false;
  async function prepare(req, mode) {
    const current = await integration(db, config, "jamf");
    const pending = await integration(db, config, "jamf-pending");
    if (mode !== "manual" && current)
      throw new Problem("Jamf Pro is already connected.", 409);
    if (mode === "retry") {
      if (!pending)
        throw new Problem("No Jamf connection is awaiting a test.", 409);
      return { credentials: pending };
    }
    const input = (
      mode === "manual" ? manual : mode === "access" ? account : login
    ).parse(req.body);
    delete req.body.password;
    delete req.body.secret;
    input.origin = jamfHost(input.origin, config.jamfOrigin);
    const bound = current?.origin || pending?.origin;
    if (bound && input.origin !== bound)
      throw new Problem(
        "This installation is bound to another Jamf tenant.",
        409,
      );
    if (mode === "manual") return { credentials: input };
    if (pending)
      throw new Problem("Retry the existing Jamf connection test first.", 409);
    if (mode === "access") return checkAccess(input);
    let credentials;
    const { warning } = await provision(
      input,
      setupLabel(config),
      async (candidate) => {
        await db.transaction(async (tx) => {
          await saveIntegration(tx, config, "jamf-pending", candidate);
          await audit(
            tx,
            req.session.actor,
            "create Jamf API role and client",
            candidate.label,
          );
        });
        credentials = candidate;
      },
    );
    return { credentials, warning };
  }

  function route(path, mode) {
    app.post(path, async (req, res) => {
      if (connecting)
        throw new Problem("A Jamf connection is already in progress.", 409);
      connecting = true;
      try {
        const actor = req.session.actor;
        const prepared = await prepare(req, mode);
        if (mode === "access") return res.json(prepared);
        const { credentials, warning } = prepared;
        let groups;
        try {
          const client = await services.jamfClient(credentials, config);
          groups = await client.groups();
          if (groups.length) await client.devices(groups[0].id);
          if (mode !== "manual") await client.profiles.list();
        } catch (e) {
          if (mode === "manual") throw e;
          throw new Problem(
            [
              "The new client is saved but inactive. Retry the connection test after checking Jamf group and profile read access.",
              e instanceof Problem && e.message,
              warning,
            ]
              .filter(Boolean)
              .join(" "),
            502,
          );
        }
        await db.transaction(async (tx) => {
          await saveIntegration(tx, config, "jamf", credentials);
          await tx.query("DELETE FROM integrations WHERE name='jamf-pending'");
          await audit(tx, actor, "connect", credentials.origin);
        });
        res.json({ count: groups.length, warning });
      } catch (e) {
        // Return application failures as JSON distinct from proxy gateway errors.
        if (e instanceof Problem && e.status === 502)
          throw new Problem(e.message, 422);
        throw e;
      } finally {
        connecting = false;
      }
    });
  }
  route("/api/jamf", "manual");
  route("/api/jamf/access", "access");
  route("/api/jamf/connect", "connect");
  route("/api/jamf/retry", "retry");
}
