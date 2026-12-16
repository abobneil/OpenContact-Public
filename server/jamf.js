import { randomUUID } from "node:crypto";
import { readText } from "./http.js";
import { xml, parse } from "./xml.js";
import { Problem } from "./config.js";

export class InvalidProfile extends Problem {}
const failure = (message) => new Problem(message, 502);
const ident = (id) => {
  if (!/^[1-9]\d*$/.test(String(id))) throw failure("Invalid Jamf identifier.");
  return String(id);
};
const tag = (node, name) =>
  Array.from(node?.childNodes || []).filter((n) => n.tagName === name);
const first = (node, name) => tag(node, name)[0];
const value = (node, name) => first(node, name)?.textContent.trim();
const title = (device) => "OpenContact " + device.account;
export function profileBody(device, origin, password) {
  const url = new URL(origin);
  if (url.protocol !== "https:")
    throw failure("An HTTPS origin is required for deployment.");
  const key = (name, val) =>
    "<key>" + name + "</key><string>" + xml(val) + "</string>";
  const common = (type, id, uuid) =>
    key("PayloadType", type) +
    key("PayloadIdentifier", id) +
    key("PayloadUUID", uuid) +
    key("PayloadDisplayName", "OpenContact") +
    "<key>PayloadVersion</key><integer>1</integer>";
  const prefix = "org.opencontact." + device.account;
  const plist =
    '<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>' +
    common("Configuration", prefix, device.account) +
    "<key>PayloadContent</key><array><dict>" +
    common("com.apple.carddav.account", prefix + ".contacts", randomUUID()) +
    key("CardDAVAccountDescription", "OpenContact") +
    key("CardDAVHostName", url.hostname) +
    "<key>CardDAVPort</key><integer>" +
    (url.port || 443) +
    "</integer><key>CardDAVUseSSL</key><true/>" +
    key(
      "CardDAVPrincipalURL",
      url.origin + "/dav/principals/" + device.account + "/",
    ) +
    key("CardDAVUsername", device.account) +
    key("CardDAVPassword", password) +
    "</dict></array></dict></plist>";
  return (
    "<configuration_profile><general><name>" +
    xml(title(device)) +
    "</name><description>" +
    xml(prefix) +
    "</description><uuid>" +
    xml(device.account) +
    "</uuid><level>Device Level</level><deployment_method>Install Automatically</deployment_method><payloads>" +
    xml(plist) +
    "</payloads></general>" +
    "<scope><all_mobile_devices>false</all_mobile_devices><all_jss_users>false</all_jss_users><mobile_devices><mobile_device><id>" +
    ident(device.id) +
    "</id></mobile_device></mobile_devices></scope></configuration_profile>"
  );
}

export function profileClient(origin, token) {
  const base = "mobiledeviceconfigurationprofiles";
  async function call(path, method = "GET", body) {
    let res;
    try {
      res = await fetch(origin + "/JSSResource/" + path, {
        method,
        headers: {
          authorization: "Bearer " + token,
          accept: "application/xml",
          "content-type": "application/xml",
        },
        redirect: "error",
        signal: AbortSignal.timeout(20000),
        body,
      });
    } catch {
      throw failure(
        "Jamf request did not finish. Will verify profile ownership before retrying.",
      );
    }
    if (res.status === 404 && method === "GET" && path.includes("/id/"))
      return null;
    if (!res.ok)
      throw failure(
        "Jamf profile API returned HTTP " +
          res.status +
          ". Check the API role and tenant.",
      );
    if (method === "DELETE") return true;
    return parse(await readText(res));
  }
  async function list() {
    const result = await call(base);
    if (result.tagName !== "configuration_profiles")
      throw failure("Unexpected Jamf profile inventory.");
    return tag(result, "configuration_profile").map((p) => ({
      id: ident(value(p, "id")),
      name: value(p, "name"),
    }));
  }
  async function inspect(device, remove = false) {
    let id = device.profile;
    if (!id) {
      const matches = (await list()).filter(
        (item) => item.name === title(device),
      );
      if (matches.length > 1)
        throw failure(
          "Multiple matching profiles. Check Jamf before retrying.",
        );
      if (!matches.length) return null;
      id = matches[0].id;
    }
    const root = await call(
      base + "/id/" + ident(id) + "/subset/General&Scope",
    );
    if (!root) {
      if (
        (await list()).some(
          (item) => item.id === id || item.name === title(device),
        )
      )
        throw failure(
          "Jamf profile details are unavailable. Retrying without changing scope.",
        );
      return null;
    }
    const general = first(root, "general"),
      scope = first(root, "scope");
    if (
      root.tagName !== "configuration_profile" ||
      tag(root, "general").length !== 1 ||
      value(general, "id") !== id ||
      value(general, "name") !== title(device) ||
      value(general, "description") !== "org.opencontact." + device.account
    )
      throw new InvalidProfile(
        "Jamf profile ownership mismatch. No profile changed.",
        502,
      );
    const targets = tag(first(scope, "mobile_devices"), "mobile_device");
    if (
      tag(root, "scope").length !== 1 ||
      tag(scope, "mobile_devices").length !== 1 ||
      tag(scope, "all_mobile_devices").length !== 1 ||
      value(scope, "all_mobile_devices") !== "false" ||
      tag(scope, "all_jss_users").some(
        (n) => n.textContent.trim() !== "false",
      ) ||
      targets.length !== 1 ||
      value(targets[0], "id") !== device.id ||
      [
        "mobile_device_groups",
        "users",
        "user_groups",
        "jss_users",
        "jss_user_groups",
        "buildings",
        "departments",
      ].some((k) =>
        tag(scope, k).some((group) =>
          Array.from(group.childNodes).some(
            (n) =>
              n.nodeType === 1 &&
              (n.tagName !== "size" || n.textContent.trim() !== "0"),
          ),
        ),
      )
    )
      throw new InvalidProfile(
        "Unsafe Jamf scope. Credential disabled. Verify scope and revoke this profile.",
        502,
      );
    if (remove) await call(base + "/id/" + id, "DELETE");
    return id;
  }
  return {
    list,
    inspect,
    async create(device, publicURL, secret) {
      const response = await call(
        base + "/id/0",
        "POST",
        profileBody(device, publicURL, secret),
      );
      return ident(value(response, "id"));
    },
    async installed(device) {
      const root = await call(
        "mobiledevices/id/" +
          ident(device.id) +
          "/subset/ConfigurationProfiles",
      );
      if (!root)
        throw new InvalidProfile(
          "Device no longer present in Jamf inventory.",
          502,
        );
      const items = tag(
        first(root, "configuration_profiles"),
        "configuration_profile",
      );
      return items.some(
        (p) =>
          value(p, "uuid")?.toLowerCase() === device.account ||
          value(p, "identifier") === "org.opencontact." + device.account ||
          value(p, "name") === title(device),
      );
    },
  };
}
