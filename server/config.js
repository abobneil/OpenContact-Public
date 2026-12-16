import {
  randomBytes,
  createHash,
  createHmac,
  timingSafeEqual,
  createCipheriv,
  createDecipheriv,
} from "node:crypto";

export const random = () => randomBytes(32).toString("base64url");
export const digest = (value) =>
  createHash("sha256").update(value).digest("base64url");
export class Problem extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}
export function settings(env) {
  const url = new URL(env.PUBLIC_URL || "http://localhost:3000");
  const local = url.origin === "http://localhost:3000";
  if ((!local && url.protocol !== "https:") || url.href !== url.origin + "/")
    throw Error("Set PUBLIC_URL to an HTTPS origin or http://localhost:3000");
  if (env.NODE_ENV === "production" && local)
    throw Error("Set PUBLIC_URL to an HTTPS origin for production.");
  for (const name of ["ENTRA_TENANT_ID", "ENTRA_CLIENT_ID"]) {
    if (
      env[name] &&
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(env[name])
    )
      throw Error(name + " must be a Microsoft Entra GUID.");
  }
  if (env.JAMF_ORIGIN) {
    const jamf = new URL(env.JAMF_ORIGIN);
    if (jamf.protocol !== "https:" || jamf.href !== jamf.origin + "/")
      throw Error("JAMF_ORIGIN must be a direct HTTPS origin.");
  }
  const key = Buffer.from(env.APP_KEY || "", "base64url");
  if (
    key.length !== 32 ||
    ![key.toString("base64url"), key.toString("base64")].includes(env.APP_KEY)
  )
    throw Error("Missing or invalid APP_KEY. Check the host configuration.");
  return {
    origin: url.origin,
    local,
    key,
    callback: url.origin + "/auth/callback",
    tenant: env.ENTRA_TENANT_ID?.toLowerCase() || undefined,
    client: env.ENTRA_CLIENT_ID?.toLowerCase() || undefined,
    setupTenant: env.ENTRA_SETUP_TENANT || undefined,
    setupClient: env.ENTRA_SETUP_CLIENT_ID || undefined,
    jamfOrigin: env.JAMF_ORIGIN,
  };
}
function signature(config, body) {
  return createHmac("sha256", config.key)
    .update(config.origin + "|setup|" + body)
    .digest("base64url");
}
export function setupToken(config, recovery = false) {
  const body = [
    Date.now() + 15 * 60_000,
    recovery ? "recover" : "start",
    random(),
  ].join(".");
  return body + "." + signature(config, body);
}
export function readToken(config, token) {
  const [expiry, mode, salt, mac, ...rest] = token.split(".");
  const expected = signature(config, [expiry, mode, salt].join("."));
  if (
    rest.length ||
    !mac ||
    Buffer.byteLength(mac) !== expected.length ||
    !timingSafeEqual(Buffer.from(mac), Buffer.from(expected)) ||
    !(Number(expiry) > Date.now())
  )
    throw new Problem(
      "Invalid or expired setup link. Generate a new link on the host.",
      403,
    );
  return mode;
}
export function seal(config, value, scope) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", config.key, iv);
  cipher.setAAD(Buffer.from(scope));
  const data = Buffer.concat([
    cipher.update(JSON.stringify(value)),
    cipher.final(),
  ]);
  return Buffer.concat([iv, cipher.getAuthTag(), data]).toString("base64url");
}
export function open(config, value, scope) {
  const bytes = Buffer.from(value, "base64url");
  const decipher = createDecipheriv(
    "aes-256-gcm",
    config.key,
    bytes.subarray(0, 12),
  );
  decipher.setAAD(Buffer.from(scope));
  decipher.setAuthTag(bytes.subarray(12, 28));
  return JSON.parse(
    Buffer.concat([
      decipher.update(bytes.subarray(28)),
      decipher.final(),
    ]).toString(),
  );
}
