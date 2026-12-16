import { certificateGraph } from "./certificate-graph.js";
import { readJson } from "./http.js";
import { adminDirectory } from "./admin-access.js";
import { profileClient } from "./jamf.js";
import { createPrivateKey, randomUUID } from "node:crypto";
import { SignJWT, createRemoteJWKSet, jwtVerify } from "jose";
import { z } from "zod";
import { digest, Problem, random } from "./config.js";
import { setTimeout as sleep } from "node:timers/promises";

const graph = "https://graph.microsoft.com/v1.0";
const issuer = (reg) => "https://login.microsoftonline.com/" + reg.tenant;
const keys = new Map();

// Never return Microsoft's free-form error description, tokens or request data.
export class EntraTokenError extends Problem {
  constructor(status, data) {
    const code = data?.error_codes?.[0];
    const diagnostic =
      Number.isSafeInteger(code) && code > 0 ? " (AADSTS" + code + ")" : "";
    super(
      "Microsoft Entra ID rejected the token request with HTTP " +
        status +
        diagnostic +
        ".",
      502,
    );
    this.invalidClient = data?.error === "invalid_client";
  }
}

async function request(url, opts, service) {
  for (let attempt = 0; attempt < 3; attempt++) {
    let response;
    try {
      response = await fetch(url, {
        ...opts,
        redirect: "error",
        signal: AbortSignal.timeout(15000),
      });
      if (response.ok) return await readJson(response);
      if (
        service === "Microsoft Entra ID" &&
        [400, 401].includes(response.status)
      ) {
        const data = await readJson(response, 32 * 1024).catch(() => null);
        throw new EntraTokenError(response.status, data);
      }
      await response.body?.cancel();
    } catch (e) {
      if (e instanceof EntraTokenError) throw e;
      throw new Problem(
        service +
          " did not return a valid response. Check the network and configuration.",
        502,
      );
    }
    const retry = Number(response.headers.get("retry-after") || 2 ** attempt);
    if (
      [429, 503].includes(response.status) &&
      attempt < 2 &&
      retry >= 0 &&
      retry <= 10
    ) {
      await sleep(retry * 1000);
      continue;
    }
    throw new Problem(
      service +
        " returned HTTP " +
        response.status +
        ". Check credentials, consent and permissions, then retry.",
      502,
    );
  }
}
async function token(reg, fields) {
  const endpoint = issuer(reg) + "/oauth2/v2.0/token";
  const assertion = await new SignJWT({})
    .setProtectedHeader({
      typ: "JWT",
      alg: "PS256",
      "x5t#S256": digest(Buffer.from(reg.certificate, "base64")),
    })
    .setIssuer(reg.client)
    .setSubject(reg.client)
    .setAudience(endpoint)
    .setJti(randomUUID())
    .setIssuedAt()
    .setNotBefore("0s")
    .setExpirationTime("5m")
    .sign(createPrivateKey(reg.privateKey));
  return request(
    endpoint,
    {
      method: "POST",
      body: new URLSearchParams({
        ...fields,
        client_id: reg.client,
        client_assertion: assertion,
        client_assertion_type:
          "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
      }),
    },
    "Microsoft Entra ID",
  );
}
export function beginLogin(reg, callback, afterConsent = false) {
  const flow = {
    state: random(),
    nonce: random(),
    verifier: random(),
    until: Date.now() + 600000,
    client: reg.client,
  };
  const url =
    issuer(reg) +
    "/oauth2/v2.0/authorize?" +
    new URLSearchParams({
      client_id: reg.client,
      redirect_uri: callback,
      response_type: "code",
      response_mode: "query",
      scope: "openid profile",
      nonce: flow.nonce,
      state: flow.state,
      code_challenge: digest(flow.verifier),
      code_challenge_method: "S256",
      ...(afterConsent ? {} : { prompt: "select_account" }),
    });
  return { flow, url };
}
export async function verifyIdentity(idToken, reg, flow, key) {
  try {
    const { payload } = await jwtVerify(idToken, key, {
      algorithms: ["RS256"],
      issuer: issuer(reg) + "/v2.0",
      audience: reg.client,
      requiredClaims: ["exp", "iat", "sub", "oid", "nonce", "tid"],
    });
    if (
      !z.guid().safeParse(payload.oid).success ||
      payload.tid !== reg.tenant ||
      payload.nonce !== flow.nonce ||
      payload.aud !== reg.client
    )
      throw Error();
    if (flow.type === "verify-owner") {
      // Entra DirectoryRole claims. Setup requires the tenant-wide role that
      // can approve Microsoft Graph application permissions.
      const roles = [
        "62e90394-69f5-4237-9190-012177145e10",
        "e8611ab8-c189-46e8-94e1-60213ab1f814",
      ];
      if (
        !Array.isArray(payload.wids) ||
        !payload.wids.some((id) => roles.includes(id))
      )
        throw Error();
    } else if (
      !reg.admin &&
      (!Array.isArray(payload.roles) ||
        !payload.roles.includes("OpenContact.Admin"))
    ) {
      throw Error();
    }
    return payload.oid;
  } catch {
    throw new Problem(
      "Sign-in failed. Check your tenant and OpenContact administrator role.",
      403,
    );
  }
}
async function signIn(reg, flow, code, callback) {
  const tokens = await token(reg, {
    grant_type: "authorization_code",
    code,
    code_verifier: flow.verifier,
    redirect_uri: callback,
  });
  if (!keys.has(reg.tenant))
    keys.set(
      reg.tenant,
      createRemoteJWKSet(new URL(issuer(reg) + "/discovery/v2.0/keys")),
    );
  return verifyIdentity(tokens.id_token, reg, flow, keys.get(reg.tenant));
}
export async function pages(first, get) {
  const result = [],
    seen = new Set();
  let next = first;
  do {
    if (!next.startsWith(graph + "/") || seen.has(next))
      throw new Problem("Invalid Microsoft Graph page link.", 502);
    seen.add(next);
    const page = await get(next);
    if (
      !Array.isArray(page.value) ||
      (page["@odata.nextLink"] !== undefined &&
        (typeof page["@odata.nextLink"] !== "string" ||
          !page["@odata.nextLink"]))
    )
      throw new Problem("Incomplete directory response.", 502);
    if (seen.size > 500 || result.length + page.value.length > 100000)
      throw new Problem(
        "Graph result too large. Narrow the directory selection.",
        502,
      );
    for (const item of page.value) result.push(item);
    next = page["@odata.nextLink"];
  } while (next);
  return result;
}
const fields = [
  "id",
  "accountEnabled",
  "userType",
  "displayName",
  "givenName",
  "surname",
  "mail",
  "businessPhones",
  "mobilePhone",
  "companyName",
  "jobTitle",
  "department",
  "officeLocation",
];
const member = z.object({
  id: z.guid(),
  accountEnabled: z.boolean(),
  userType: z.enum(["Member", "Guest"]),
  displayName: z.string().min(1),
  businessPhones: z.array(z.string()),
  ...Object.fromEntries(
    fields
      .slice(4)
      .filter((k) => k !== "businessPhones")
      .map((k) => [k, z.string().nullable()]),
  ),
});
export function directory(get) {
  return {
    administrators: adminDirectory(get, pages),
    async check() {
      const groups = await get(graph + "/groups?$top=1&$select=id,displayName");
      if (!Array.isArray(groups.value))
        throw new Problem("Could not list Entra groups.", 502);
      const sample = await get(
        graph + "/users?$top=1&$select=" + fields.join(","),
      );
      if (!member.safeParse(sample.value?.[0]).success)
        throw new Problem(
          "Could not read a complete sample user. Check Graph consent.",
          502,
        );
    },
    async groups() {
      return z
        .array(z.object({ id: z.guid(), name: z.string() }))
        .parse(
          (
            await pages(graph + "/groups?$select=id,displayName&$top=999", get)
          ).map((g) => ({ id: g.id, name: g.displayName })),
        );
    },
    async roster(ids) {
      const people = new Map(),
        groups = [];
      for (const id of new Set(ids)) {
        z.guid().parse(id);
        const base = graph + "/groups/" + id;
        const group = await get(base + "?$select=id,displayName");
        if (group.id !== id || !group.displayName)
          throw new Problem(
            "Group unavailable. Check your source selection.",
            502,
          );
        groups.push({ id, name: group.displayName });
        const data = await pages(
          base +
            "/members/microsoft.graph.user?$count=true&$select=" +
            fields.join(",") +
            "&$top=999",
          get,
        );
        for (const raw of data) {
          if (
            raw["@odata.type"] &&
            raw["@odata.type"] !== "#microsoft.graph.user"
          )
            continue;
          const parsed = member.safeParse(raw);
          if (!parsed.success)
            throw new Problem(
              "Incomplete user data. Check Graph permissions before refreshing.",
              502,
            );
          const user = parsed.data;
          if (!user.accountEnabled || user.userType !== "Member") continue;
          if (!people.has(user.id))
            people.set(user.id, { ...user, sources: [] });
          people.get(user.id).sources.push(id);
        }
      }
      return {
        groups,
        contacts: [...people.values()].sort((a, b) =>
          a.displayName.localeCompare(b.displayName),
        ),
      };
    },
  };
}
async function graphToken(reg) {
  const result = await token(reg, {
    grant_type: "client_credentials",
    scope: "https://graph.microsoft.com/.default",
  });
  if (typeof result.access_token !== "string" || !result.access_token)
    throw new Problem(
      "Entra did not return a Microsoft Graph access token.",
      502,
    );
  return result.access_token;
}
async function graphClient(reg) {
  const accessToken = await graphToken(reg);
  return directory((url) =>
    request(
      url,
      {
        headers: {
          authorization: "Bearer " + accessToken,
          ConsistencyLevel: "eventual",
        },
      },
      "Microsoft Graph",
    ),
  );
}
export function jamfHost(input, allowed) {
  if (!URL.canParse(input)) throw new Problem("Enter a valid Jamf URL.");
  const u = new URL(input);
  if (allowed && u.origin !== new URL(allowed).origin)
    throw new Problem("Use the Jamf Pro URL configured on this server.", 409);
  if (
    u.protocol !== "https:" ||
    u.href !== u.origin + "/" ||
    (!allowed && !/^[a-z0-9-]+\.jamfcloud\.com$/.test(u.host))
  )
    throw new Problem(
      "Use your Jamf Cloud HTTPS origin or configure JAMF_ORIGIN on the host.",
    );
  return u.origin;
}
async function jamfClient(reg, config) {
  const origin = jamfHost(reg.origin, config.jamfOrigin);
  const { access_token } = await request(
    origin + "/api/oauth/token",
    {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: reg.client,
        client_secret: reg.secret,
      }),
    },
    "Jamf Pro",
  );
  if (typeof access_token !== "string" || !access_token.trim())
    throw new Problem("Jamf Pro did not issue a client token.", 502);
  const get = (path) =>
    request(
      origin + "/JSSResource/" + path,
      {
        headers: {
          authorization: "Bearer " + access_token,
          accept: "application/json",
        },
      },
      "Jamf Pro",
    );
  const group = z.object({
    id: z.coerce.number().int().positive().transform(String),
    name: z.string(),
  });
  return {
    profiles: profileClient(origin, access_token),
    async groups() {
      return z
        .array(group)
        .parse((await get("mobiledevicegroups")).mobile_device_groups);
    },
    async devices(id) {
      const data = (await get("mobiledevicegroups/id/" + id))
        .mobile_device_group;
      if (String(data?.id) !== id)
        throw new Problem(
          "Jamf group response did not match the selection.",
          502,
        );
      return {
        name: data.name,
        devices: z.array(group).parse(
          data.mobile_devices.map((d) => ({
            id: d.id,
            name: d.name || d.device_name || "Device " + d.id,
          })),
        ),
      };
    },
  };
}
async function certificateClient(reg) {
  return certificateGraph(reg, await graphToken(reg));
}
export const providers = { graphClient, signIn, jamfClient, certificateClient };
