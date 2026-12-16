import { createStandardPublicClientApplication } from "@azure/msal-browser";

const graph = "https://graph.microsoft.com/v1.0";
const resourceAppId = "00000003-0000-0000-c000-000000000000";
const reads = ["GroupMember.Read.All", "User.Read.All"];
const guid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

export async function connectSetup(clientId, tenant) {
  if (!guid.test(clientId))
    throw Error("Enter the client ID of your setup app.");
  if (
    tenant &&
    !guid.test(tenant) &&
    !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(tenant)
  )
    throw Error("Use a verified Entra domain or directory ID.");
  const msal = await createStandardPublicClientApplication({
    auth: {
      clientId,
      authority:
        "https://login.microsoftonline.com/" + (tenant || "organizations"),
      redirectUri: location.origin + "/auth/setup-bridge",
    },
    cache: { cacheLocation: "memoryStorage" },
  });
  let result;
  try {
    result = await msal.loginPopup({
      scopes: ["https://graph.microsoft.com/Application.ReadWrite.All"],
      prompt: "select_account",
    });
  } catch (error) {
    if (error.errorCode === "user_cancelled")
      throw Error("Microsoft sign-in was cancelled. Sign in again when ready.");
    if (["popup_window_error", "empty_window_error"].includes(error.errorCode))
      throw Error("Allow pop-ups for this site, then sign in again.");
    // Do not expose raw Microsoft responses in the console.
    const reference = error.message?.match(/AADSTS\d+/)?.[0];
    throw Error(
      "Microsoft sign-in did not finish. Check the directory, SPA redirect and your organization’s sign-in requirements." +
        (reference ? " Microsoft error " + reference + "." : ""),
    );
  } finally {
    await msal.clearCache();
  }
  const tid = result.tenantId.toLowerCase();
  if (
    !guid.test(tid) ||
    (guid.test(tenant) && tenant.toLowerCase() !== tid) ||
    !result.accessToken
  )
    throw Error("Sign in to the directory that owns this installation.");
  // The delegated token stays in the setup tab and is only sent to Graph.
  let access = result.accessToken;
  const clear = () => {
    access = null;
  };
  const timer = setTimeout(clear, 5 * 60_000);
  return {
    tenant: tid,
    account: result.account.username,
    close() {
      clearTimeout(timer);
      clear();
    },
    async register(spec) {
      if (!access) throw Error("Registration timed out. Sign in again.");
      try {
        return await registerApp(spec, async (path, body) => {
          if (!access) throw Error("Registration timed out. Sign in again.");
          const response = await fetch(graph + path, {
            method: body ? "POST" : "GET",
            redirect: "error",
            credentials: "omit",
            headers: {
              Authorization: "Bearer " + access,
              "Content-Type": "application/json",
            },
            body: body ? JSON.stringify(body) : undefined,
            signal: AbortSignal.timeout(20000),
          });
          if (!response.ok)
            throw Error(
              "Microsoft Graph returned " +
                response.status +
                ". Check application registration rights and consent, then retry after directory replication.",
            );
          return response.json();
        });
      } finally {
        this.close();
      }
    },
  };
}

export async function registerApp(spec, request) {
  const { role, callback, certificate } = spec;
  if (!guid.test(role)) throw Error("Invalid registration.");
  const displayName = "OpenContact " + role;
  const find = async (collection, filter, fields) => {
    const page = await request(
      "/" +
        collection +
        "?$filter=" +
        encodeURIComponent(filter) +
        "&$select=" +
        fields,
    );
    if (page.value.length > 1 || page["@odata.nextLink"])
      throw Error("Multiple registrations match. Review them in Entra.");
    return page.value[0];
  };
  const service = await request(
    "/servicePrincipals(appId='" + resourceAppId + "')?$select=appRoles",
  );
  const resourceAccess = reads.map((name) => {
    const matches = service.appRoles.filter(
      (r) =>
        r.value === name &&
        r.isEnabled &&
        r.allowedMemberTypes.includes("Application"),
    );
    if (matches.length !== 1)
      throw Error("Graph permission missing. Check " + name + ".");
    return { id: matches[0].id, type: "Role" };
  });
  let app = await find(
    "applications",
    "displayName eq '" + displayName + "'",
    "appId,web,appRoles,keyCredentials,signInAudience,requiredResourceAccess",
  );
  if (app) {
    const keyHash = await crypto.subtle.digest(
      "SHA-1",
      Uint8Array.from(atob(certificate), (c) => c.charCodeAt(0)),
    );
    const keyId = btoa(String.fromCharCode(...new Uint8Array(keyHash)));
    const grants = app.requiredResourceAccess;
    if (
      app.signInAudience !== "AzureADMyOrg" ||
      app.web.redirectUris.length !== 1 ||
      app.web.redirectUris[0] !== callback ||
      !app.appRoles.some(
        (r) => r.id === role && r.value === "OpenContact.Admin" && r.isEnabled,
      ) ||
      app.keyCredentials.length !== 1 ||
      app.keyCredentials[0].customKeyIdentifier !== keyId ||
      grants.length !== 1 ||
      grants[0].resourceAppId !== resourceAppId ||
      grants[0].resourceAccess.length !== 2 ||
      !resourceAccess.every((p) =>
        grants[0].resourceAccess.some(
          (q) => q.type === "Role" && q.id === p.id,
        ),
      )
    )
      throw Error(
        "Existing app does not match this installation. Review it in Entra.",
      );
  } else {
    app = await request("/applications", {
      displayName,
      signInAudience: "AzureADMyOrg",
      web: { redirectUris: [callback] },
      keyCredentials: [
        {
          type: "AsymmetricX509Cert",
          usage: "Verify",
          key: certificate,
          displayName: "OpenContact server",
        },
      ],
      appRoles: [
        {
          id: role,
          value: "OpenContact.Admin",
          displayName: "OpenContact administrator",
          allowedMemberTypes: ["User"],
          description: "Administer this OpenContact installation",
          isEnabled: true,
        },
      ],
      requiredResourceAccess: [{ resourceAppId, resourceAccess }],
    });
  }
  if (!guid.test(app.appId))
    throw Error("Microsoft did not return an application ID.");
  const principal =
    (await find(
      "servicePrincipals",
      "appId eq '" + app.appId + "'",
      "id,appRoleAssignmentRequired",
    )) ||
    (await request("/servicePrincipals", {
      appId: app.appId,
      appRoleAssignmentRequired: true,
    }));
  if (!principal.appRoleAssignmentRequired || !guid.test(principal.id))
    throw Error(
      "Review the enterprise application’s assignment requirement in Entra.",
    );
  return { client: app.appId, principal: principal.id };
}
