import { version } from "../package.json";
import { connectSetup } from "./entra.js";
import { html, render, nothing } from "lit-html";

const assetQuery = document.currentScript?.src
  ? new URL(document.currentScript.src).search
  : "";
const root = document.getElementById("app");
root.replaceChildren();
let starting = true,
  session = {},
  data = {},
  view = "operations",
  busy = false,
  message = "",
  error = "",
  groups = [],
  targets = [],
  edit,
  preview,
  previous,
  deployment,
  assignment,
  filter = "";
let theme =
  localStorage.getItem("theme") ||
  (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
function toggle() {
  theme = theme === "dark" ? "light" : "dark";
  localStorage.setItem("theme", theme);
  draw();
}
async function api(path, body) {
  const r = await fetch(
    "/api/" + path,
    body === undefined
      ? {}
      : {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json",
          },
          body: JSON.stringify(body),
        },
  ).catch(() => {
    throw new Error(
      "Could not reach OpenContact. Check your network and the Cloudflare tunnel.",
    );
  });
  let payload;
  try {
    payload = await r.json();
    if (r.ok) return payload;
  } catch {
    // A proxy can return a non-JSON error or sign-in page.
  }

  if (r.status === 401) {
    clearSetup();
    session = { configured: session.configured };
    data = {};
  }
  const detail = payload?.error;
  const ray = r.headers?.get("cf-ray");
  throw new Error(
    detail ||
      "OpenContact did not return the expected API response (HTTP " +
        r.status +
        ")." +
        (ray ? " Cloudflare Ray ID " + ray + "." : "") +
        (path === "jamf/connect"
          ? " Check API Roles and Clients in Jamf before retrying."
          : ""),
  );
}
async function run(fn) {
  if (busy) return;
  busy = true;
  error = "";
  message = "";
  draw();
  try {
    await fn();
  } catch (e) {
    error = e.message;
    window.scrollTo(0, 0);
  } finally {
    busy = false;
    draw();
  }
}
const action = (fn) => (e) => {
  e.preventDefault();
  const form = e.currentTarget;
  run(() =>
    fn(
      form instanceof HTMLFormElement
        ? Object.fromEntries(new FormData(form))
        : undefined,
    ),
  );
};
async function load() {
  session = await api("session");
  if (session.kind === "admin") {
    data = await api("console");
    watchUpdate();
  }
  else data = {};
}
function go(page) {
  confirmVersion = undefined;
  jamfMode = jamfAccess = undefined;
  clearSetup();
  view = page;
  error = "";
  message = "";
  filter = "";
  edit = preview = assignment = deployment = previous = null;
  draw();
  window.scrollTo(0, 0);
}
const nav = [
  "Operations",
  "Address books",
  "Assignments",
  "Devices",
  "Activity",
  "Settings",
];
const link = (page) =>
  html`<a
    href="#${page}"
    class=${view === page ? "on" : ""}
    @click=${(e) => {
      e.preventDefault();
      go(page);
    }}
    >${page}</a
  >`;
const login = (test) =>
  action(async () => location.assign((await api("login", { test })).url));
function draw() {
  document.documentElement.dataset.theme = theme;
  if (starting) {
    render(html`<div class="startup">
      <span class="mark" aria-hidden="true">O</span>
      ${error ? html`<p role="alert" class="notice error">${error}</p>
        <button @click=${() => location.reload()}>Try again</button>`
        : html`<strong id="busy" role="status">Loading OpenContact…</strong>`}
    </div>`, root);
    return;
  }
  const admin = session.kind === "admin";
  render(
    html`<header>
        <div class="wrap">
          <div class="brand"><span class="mark">O</span>OpenContact</div>
          <button @click=${toggle} aria-label="Switch color theme">
            ${theme === "dark" ? "☀ Light" : "☾ Dark"}
          </button>
          ${
            session.kind
              ? html`<button
                  @click=${action(async () => {
                    await api("logout", {});
                    location.replace("/");
                  })}
                >
                  Sign out
                </button>`
              : nothing
          }
        </div>
      </header>
      ${admin ? html`<nav><div class="wrap">${nav.map(link)}</div></nav>` : nothing}
      <main
        class=${!admin || view === "Settings" ? "narrow" : ""}
        aria-busy=${busy}
      >
        ${busy ? html`<div id="busy" role="status" aria-label="Working"></div>` : nothing}
        ${error ? html`<div class="notice error" role="alert">${error}</div>` : nothing}
        ${message ? html`<div class="notice" role="status">${message}</div>` : nothing}
        ${admin ? (view === "Devices" ? devices() : view === "Activity" ? activity() : view === "Settings" ? settings() : view === "Address books" ? books() : view === "Assignments" ? assignments() : operations()) : session.kind === "setup" ? settings() : signIn()}
      </main>
      <footer>
        <span>OpenContact · ${version}</span
        ><a href="/source.tar.gz${assetQuery}">Source code · AGPLv3</a>
      </footer>`,
    root,
  );
}
function signIn() {
  return html`<section>
    <h1>
      ${session.configured ? "Administrator sign-in" : "Set up OpenContact"}
    </h1>
    ${
      session.configured
        ? html`<p>
              Sign in with a Microsoft account authorized to manage OpenContact.
            </p>
            <button class="primary" @click=${login(false)}>
              Sign in with Microsoft
            </button>`
        : html`<p>
              Run this command from the OpenContact directory on your Docker
              host. Open the private link within 15 minutes. Each link works
              once.
            </p>
            <pre>docker compose exec -T app node server/setup.js</pre>`
    }
  </section>`;
}
let setupAccount,
  manualSetup = false;
function clearSetup() {
  setupAccount?.close();
  setupAccount = undefined;
}
function guidedRegistration() {
  const pending = session.pending;
  const client = session.setupClient;
  const directory =
    session.registration?.tenant || pending?.tenant || session.setupTenant;
  if (pending?.proposed) {
    const assigned =
      "https://entra.microsoft.com/#view/Microsoft_AAD_IAM/ManagedAppMenuBlade/~/Users/objectId/" +
      pending.principal +
      "/appId/" +
      pending.proposed;
    return html`<section>
      <div class="line">
        <span class="pill">Registered</span>
        <h2>OpenContact</h2>
      </div>
      <p>
        Directory <code>${pending.tenant}</code><br />Application
        <code>${pending.proposed}</code>
      </p>
      ${
        pending.client
          ? html`
              <h3>Finish administrator sign-in</h3>
              <p>
                Directory access is verified. In Entra, choose
                <b>Add user/group</b> and assign your account the
                <b>OpenContact administrator</b> role. Then return here to
                activate the connection.
              </p>
              <div class="actions">
                <a
                  class="button"
                  href=${assigned}
                  target="_blank"
                  rel="noopener noreferrer"
                  >Assign administrator in Entra ↗</a
                >
                <button class="primary" ?disabled=${busy} @click=${login(true)}>
                  Sign in and activate
                </button>
              </div>
              <small
                >Activation signs out existing sessions. If the link opens the
                dashboard, find the application ID under Enterprise applications
                → Users and groups.</small
              >
            `
          : html`
              <h3>Approve read-only directory access</h3>
              <p>
                Review <code>User.Read.All</code> and
                <code>GroupMember.Read.All</code> on Microsoft’s consent screen.
                These allow OpenContact to read users and group memberships
                throughout this directory.
              </p>
              <div class="actions">
                <button
                  class="primary"
                  ?disabled=${busy}
                  @click=${action(async () => location.assign((await api("registration/consent", {})).url))}
                >
                  Review permissions with Microsoft
                </button>
                <button
                  ?disabled=${busy}
                  @click=${action(async () => {
                    await api("registration/check", {});
                    await load();
                  })}
                >
                  Check existing consent
                </button>
              </div>
            `
      }
    </section>`;
  }
  if (setupAccount) {
    return html`<section>
      <h2>Register OpenContact</h2>
      <p>
        Signed in as <b>${setupAccount.account}</b><br />Directory
        <code>${setupAccount.tenant}</code>
      </p>
      <p>
        Create a single-tenant application with a certificate, an administrator
        role and this web redirect URI.
      </p>
      <pre>${session.callback}</pre>
      <p>Microsoft will ask for directory read consent separately.</p>
      <div class="actions">
        <button
          class="primary"
          ?disabled=${busy}
          @click=${action(async () => {
            const account = setupAccount;
            try {
              const spec = await api("registration", {
                guided: true,
                tenant: account.tenant,
              });
              const result = await account.register(spec);
              await api("registration/finish", {
                binding: spec.binding,
                tenant: account.tenant,
                ...result,
              });
              await load();
            } finally {
              clearSetup();
            }
          })}
        >
          Register OpenContact
        </button>
        <button ?disabled=${busy} @click=${action(clearSetup)}>Cancel</button>
      </div>
    </section>`;
  }
  return html`<section>
    <div class="line">
      <span class="badge">1</span>
      <h2>
        ${session.registration ? "Replace registration" : "Connect Microsoft Entra ID"}
      </h2>
    </div>
    <p>
      Sign in with an administrator who can register applications. You’ll review
      the directory before creating the app.
    </p>
    ${browserRegistration(client, directory)}
    <details>
      <summary>Register without a setup app using local PowerShell</summary>
      <p>
        Download and review the helper. Run it in PowerShell 7.2 or later on
        your own computer. It opens Microsoft’s interactive sign-in and returns
        the application ID to this wizard.
      </p>
      <button
        ?disabled=${busy}
        @click=${action(async () => {
          await api("registration", { guided: true });
          await load();
          location.assign("/api/registration/script");
        })}
      >
        Download sign-in helper
      </button>
      <pre>./Register-OpenContact.ps1</pre>
      <small
        >Keep the file private. Use the same browser for the return link.</small
      >
    </details>
  </section>`;
}

function browserRegistration(client, directory) {
  const redirect = location.origin + "/auth/setup-bridge";
  const portal =
    "https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/CreateApplicationBlade";
  return html`
    <form
      @submit=${action(async (fields) => {
        setupAccount = await connectSetup(
          client || fields.setupClient.trim(),
          directory || fields.directory?.trim(),
        );
      })}
    >
      ${
        client
          ? nothing
          : html`
              <div class="setup-guide">
                <h3>One-time setup in Microsoft Entra</h3>
                <p>
                  Use an existing setup app you control, or create
                  <b>OpenContact Setup</b> for this directory only. OpenContact
                  will register the directory sync app separately.
                </p>
                <a
                  class="button"
                  href=${portal}
                  target="_blank"
                  rel="noopener noreferrer"
                  >New app registration in Entra ↗</a
                >
                <p>
                  For the redirect URI, select
                  <b>Single-page application (SPA)</b> and use this address.
                </p>
                <div class="setup-uri">
                  <code>${redirect}</code>
                  <button
                    type="button"
                    @click=${action(async () => {
                      try {
                        await navigator.clipboard.writeText(redirect);
                        message = "Redirect URI copied.";
                      } catch {
                        throw Error(
                          "Select the redirect URI and copy it manually.",
                        );
                      }
                    })}
                  >
                    Copy URI
                  </button>
                </div>
                <p>
                  Select <b>Register</b>, then copy the Application (client) ID
                  from Overview.
                </p>
              </div>
              <label
                >Setup app client ID<input
                  required
                  name="setupClient"
                  placeholder="Application (client) ID"
                  autocomplete="off"
              /></label>
            `
      }
      ${directory ? html`<p>Directory <code>${directory}</code></p>` : html`<label>Organization domain<input required name="directory" placeholder="example.org or directory ID" /></label>`}
      <button class="primary" ?disabled=${busy}>Sign in with Microsoft</button>
      <small class="setup-scope"
        >Microsoft will request delegated
        <code>Application.ReadWrite.All</code> to register the app. The setup
        token stays in this tab.</small
      >
    </form>
  `;
}

let adminMatches, selectedAdmin;
function connectWizard() {
  const { tenant, client, pinned, tenantPinned, choose } = session.connect;
  if (choose) return adminPicker();
  return html`<section class="onboard">
    <div class="line"><span class="pill">Step 1 of 2</span></div>
    <h1>Connect your Microsoft directory</h1>
    <p>
      Sign in as a Global Administrator or Privileged Role Administrator.
      Microsoft will ask for permission to read users and group memberships.
      Next, you’ll choose who can manage OpenContact.
    </p>
    <form
      @submit=${action(async (fields) => {
        const result = await api("connect", {
          tenant: fields.tenant?.trim() || tenant,
          client: pinned ? client : fields.client.trim(),
        });
        location.assign(result.url);
      })}
    >
      ${
        !pinned
          ? html`<details class="setup-guide" ?open=${!client}>
              <summary>Register this server once in Entra</summary>
              <p>
                Already registered? Enter the application ID below. Otherwise,
                follow these steps on a managed workstation.
              </p>
              <ol>
                <li>
                  Open
                  <a
                    href="https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/CreateApplicationBlade"
                    target="_blank"
                    rel="noopener noreferrer"
                    >New registration ↗</a
                  >. Name the app <b>OpenContact</b> and select this directory
                  only.
                </li>
                <li>
                  Choose <b>Web</b> for the redirect URI and use
                  <code>${session.callback}</code>.
                </li>
                <li>
                  Under <b>Certificates &amp; secrets → Certificates</b>, upload
                  <a download href="/api/connect/certificate"
                    >this server’s public certificate</a
                  >.
                </li>
                <li>
                  Add Microsoft Graph <b>Application</b> permissions
                  <code>User.Read.All</code> and
                  <code>GroupMember.Read.All</code>. Leave consent for the next
                  step.
                </li>
                <li>
                  In <b>Manifest</b>, edit the existing entry to read
                  <code>"groupMembershipClaims": "DirectoryRole"</code>. Keep
                  the quotes and the comma before the next property. Save, then
                  copy the application ID from <b>Overview</b>.
                </li>
              </ol>
              <details>
                <summary>Register with PowerShell instead</summary>
                <p>
                  <a download href="/api/connect/script"
                    >Download the registration helper</a
                  >. Review it and run it on your workstation in PowerShell 7.2
                  or later. This optional helper requests delegated
                  <code>Application.ReadWrite.All</code>
                  through Microsoft Graph PowerShell to create the app. It uses
                  browser sign-in. Paste the resulting application ID below.
                </p>
              </details>
            </details>`
          : nothing
      }
      ${tenantPinned ? html`<p class="directory-id">Directory <code>${tenant}</code></p>` : html`<label>Directory (tenant) ID<input required name="tenant" autocomplete="off" .value=${tenant || ""} /></label>`}
      ${pinned ? nothing : html`<label>Application (client) ID<input required name="client" autocomplete="off" .value=${client || ""} /></label>`}
      <button class="primary" ?disabled=${busy}>Connect with Microsoft</button>
    </form>
    <small class="setup-scope"
      >Setup does not grant access to the admin console. Only the account or
      group you choose can sign in.</small
    >
  </section>`;
}

function adminPicker() {
  return html`<section class="onboard">
    <div class="line">
      <span class="pill">Step 2 of 2 · Directory connected</span>
    </div>
    <h1>Choose an OpenContact administrator</h1>
    <p>
      Choose one enabled user or a security group. Only enabled, direct members
      of the group will have access. Guests are excluded. The Microsoft account
      that approved consent gets access only if selected.
    </p>
    <form
      @submit=${action(async (fields) => {
        selectedAdmin = adminMatches = undefined;
        adminMatches = (await api("connect/search", fields)).results;
      })}
    >
      <label
        >Administrator type<select
          name="type"
          @change=${() => {
            adminMatches = selectedAdmin = undefined;
            draw();
          }}
        >
          <option value="user">User</option>
          <option value="group">Security group</option>
        </select></label
      >
      <label
        >Name or sign-in address<input
          name="query"
          required
          minlength="2"
          maxlength="100"
          autocomplete="off"
          @input=${() => {
            if (adminMatches) {
              adminMatches = selectedAdmin = undefined;
              draw();
            }
          }}
      /></label>
      <button ?disabled=${busy}>Search directory</button>
    </form>
    ${
      adminMatches
        ? html`<div class="scroll" aria-live="polite">
            ${
              adminMatches.length
                ? adminMatches.map(
                    (entry) =>
                      html`<label class="admin-option">
                        <input
                          type="radio"
                          name="administrator"
                          .checked=${selectedAdmin === entry}
                          @change=${() => {
                            selectedAdmin = entry;
                            draw();
                          }}
                        />
                        <span
                          >${entry.name}<small
                            >${entry.login || entry.id}</small
                          ></span
                        >
                      </label>`,
                  )
                : html`<p>
                    No eligible matches. Try the first few letters of the name.
                  </p>`
            }
          </div>`
        : nothing
    }
    ${selectedAdmin ? html`<p class="inset">Give full OpenContact access to <b>${selectedAdmin.name}</b> (${selectedAdmin.login || selectedAdmin.id}). You’ll be signed out and will need to sign in as an authorized administrator.</p>` : nothing}
    <div class="actions">
      <button
        class="primary"
        ?disabled=${busy || !selectedAdmin}
        @click=${action(async () => {
          await api("connect/complete", {
            id: selectedAdmin.id,
            type: selectedAdmin.type,
          });
          adminMatches = selectedAdmin = undefined;
          session = { configured: true };
          data = {};
          view = "Operations";
          message =
            "Setup complete. Sign in as the selected administrator to connect Jamf Pro in Settings.";
        })}
      >
        Finish setup
      </button>
    </div>
  </section>`;
}

const phases = {
  verifying: "Verifying the latest release…",
  pulling: "Downloading and verifying both images…",
  restarting: "Restarting OpenContact. The database is backed up before migration.",
  reconnecting: "Waiting for OpenContact to reconnect…",
};
let updateTimer, watchUntil = 0, confirmVersion, checked = false;
function watchUpdate() {
  if (updateTimer || !phases[data.updater?.phase]) return;
  watchUntil ||= Date.now() + 15 * 60 * 1000;
  updateTimer = setTimeout(async () => {
    updateTimer = undefined;
    if (session.kind !== "admin") return;
    try {
      const status = await api("updates");
      if (status.version !== version && status.updater.phase === "complete") {
        sessionStorage.setItem("updatedTo", status.version);
        return location.reload();
      }
      data.updater = status.updater;
    } catch {
      if (session.kind !== "admin") return draw();
      data.updater = { ...data.updater, phase: "reconnecting" };
    }
    if (Date.now() >= watchUntil && phases[data.updater.phase])
      data.updater = { phase: "timeout" };
    if (!phases[data.updater.phase]) watchUntil = 0;
    draw();
    watchUpdate();
  }, 4000);
}
function updatePanel() {
  const { phase, target } = data.updater || { phase: "offline" };
  const working = phases[phase];
  const latest = data.update;
  return html`<section id="updates">
    <div class="line">
      <h2 class="grow">Software updates</h2>
      <span class="pill">Installed · ${version}</span>
    </div>
    ${working ? html`<p role="status">${working} This page will refresh when the update finishes.</p>` : html`
      ${phase === "failed" ? html`<p role="alert" class="notice error">Update to ${target} failed. Check the host update service log before retrying.</p>` : nothing}
      ${phase === "timeout" ? html`<p role="alert">Update status is unknown. Refresh and check the host before retrying.</p>` : nothing}
      ${phase === "complete" && target === version ? html`<p role="status">Successfully installed OpenContact ${target}.</p>` : nothing}
      ${phase === "disabled" ? html`<p>Update checks are disabled on this host.</p>` : html`
        ${phase === "offline" ? html`<p>Web installation requires the
          <a href="https://github.com/abobneil/OpenContact-Public/blob/main/docs/UPDATES.md#web-updates" target="_blank" rel="noopener noreferrer">host update service</a>. It is unavailable on this server.</p>` : nothing}
        ${latest ? html`<p><strong>OpenContact ${latest} is available.</strong>
          <a href="https://github.com/abobneil/OpenContact-Public/releases/latest" target="_blank" rel="noopener noreferrer">Release notes</a></p>`
          : checked ? html`<p role="status">You’re up to date.</p>` : nothing}
        ${latest && confirmVersion === latest ? html`
          <div class="inset">
            <strong>Install OpenContact ${latest} now?</strong>
            <p>This restarts the app and database for everyone. Contact sync will pause briefly. Confirm you have a recent off-host backup. OpenContact will also take a local encrypted database snapshot.</p>
            <div class="actions">
              <button ?disabled=${busy} @click=${() => { confirmVersion = undefined; draw(); }}>Cancel</button>
              <button class="primary" ?disabled=${busy} @click=${action(async () => {
                confirmVersion = undefined;
                const result = await api("updates/install", { version: latest });
                data.updater = result.updater;
                watchUpdate();
              })}>Confirm update</button>
            </div>
          </div>` : html`<div class="actions">
            <button ?disabled=${busy} @click=${action(async () => {
              checked = false;
              const result = await api("updates/check", {});
              Object.assign(data, result);
              checked = true;
              watchUpdate();
            })}>Check for updates</button>
            ${latest && ["idle", "failed", "complete"].includes(phase)
              ? html`<button class="primary" ?disabled=${busy} @click=${() => {
                confirmVersion = latest; draw();
              }}>Install ${latest}</button>` : nothing}
          </div>`}
      `}
    `}
  </section>`;
}

function certificatePanel(reg) {
  const r = reg.rotation;
  const portal = "https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationMenuBlade/~/Credentials/appId/" + reg.client + "/isMSAApp~/false";
  const link = html`<a href=${portal} target="_blank" rel="noopener noreferrer">Open Certificates &amp; secrets in Entra</a>`;
  const update = async (step, values = {}) => {
    try {
      return await api("certificate/" + step, { ...(r ? { id: r.id } : {}), ...values });
    } finally {
      session = await api("session");
    }
  };
  const add = action(async (fields) => {
    const result = await update("add", fields);
    message = result.needsId
      ? "Enter the Object ID from the app registration overview, or upload the certificate manually."
      : "Entra accepted the certificate. Verify it before switching.";
  });
  return html`<div class="cert">
    <h3>Signing certificate</h3>
    <p>Expires ${when(reg.expires)}<br />
    <small>Entra thumbprint</small><code>${reg.fingerprint}</code></p>
    ${!r ? html`
      <p>Prepare a replacement for the same app registration. The current certificate stays active until verification succeeds.</p>
      <button ?disabled=${busy} @click=${action(async () => {
        await update("start", { client: reg.client, fingerprint: reg.fingerprint });
      })}>Rotate certificate</button>` : r.next ? html`
      <div class="inset">
        <h3>Replacement certificate</h3>
        <p>Expires ${when(r.next.expires)}<br /><code>${r.next.fingerprint}</code></p>
        ${r.added ? html`<span class="pill">Added to Entra</span>` :
          r.attempted ? html`<p>Upload status is uncertain. Check the replacement thumbprint in Entra before uploading it manually.</p>` :
          r.needsId ? html`<form @submit=${add}>
            <label>Application object ID
              <input name="objectId" required autocomplete="off" pattern="[a-fA-F0-9-]{36}" />
            </label>
            <p>In Entra, open App registrations → OpenContact → Overview. Copy the Object ID for client <code>${reg.client}</code>.</p>
            <button class="primary" ?disabled=${busy}>Add to Entra</button>
          </form>` : html`<button class="primary" ?disabled=${busy} @click=${add}>Add to Entra</button>`}
        ${!r.added ? html`<details ?open=${r.attempted}>
          <summary>Upload manually in Entra</summary>
          <p>Download the public certificate. In the existing application, choose Certificates → Upload certificate and confirm the new thumbprint. Leave the active certificate in place.</p>
          <a download href="/api/certificate/download/${r.id}">Download public certificate (.cer)</a>
        </details>` : nothing}
        <p>${link}</p>
        <p>After Entra lists the new certificate, verify directory access and sign in with this same administrator account to activate it.</p>
        <div class="actions">
          <button class=${r.added || r.attempted ? "primary" : ""} ?disabled=${busy}
            @click=${action(async () => {
              const result = await api("certificate/verify", { id: r.id });
              location.assign(result.url);
            })}>Verify and sign in</button>
          <button ?disabled=${busy} @click=${action(async () => {
            if (!confirm("Discard the replacement private key? If the replacement was uploaded, remove only its thumbprint in Entra: " + r.next.fingerprint)) return;
            await update("cancel");
            message = "Active certificate unchanged. Remove any uploaded replacement from Entra by its thumbprint: " + r.next.fingerprint;
          })}>Cancel rotation</button>
        </div>
      </div>` : html`
      <div class="inset">
        <h3>Retire the previous certificate</h3>
        <p>The new certificate passed Graph and sign-in checks. Verify directory sync and make a fresh backup before removing the previous certificate.</p>
        <small>Previous thumbprint</small><code>${r.previous.fingerprint}</code>
        <p>${link}</p>
        ${r.previous.removable ? html`<button ?disabled=${busy} @click=${action(async () => {
          if (!confirm("Remove only the previous certificate from Entra? " + r.previous.fingerprint)) return;
          await update("retire", {manual:false});
          message = "Previous certificate removed from Entra.";
        })}>Remove previous certificate from Entra</button>` : nothing}
        <details ?open=${!r.previous.removable}>
          <summary>Finish manually</summary>
          <p>In Entra, delete only the previous thumbprint shown above. Confirm it is gone and the active certificate is still listed.</p>
          <button ?disabled=${busy} @click=${action(async () => {
            if (!confirm("I verified that the previous certificate has been removed from Entra.")) return;
            await update("retire", { manual:true });
            message = "Manual retirement recorded.";
          })}>Confirm manual removal</button>
        </details>
      </div>`}
  </div>`;
}

function settings() {
  if (session.connect) return connectWizard();
  const pending = session.pending,
    reg = session.registration;
  return html`<h1>
      ${session.kind === "setup" ? "Connect your organization" : "Settings"}
    </h1>
    <p>
      ${session.kind === "setup" ? "Start with Microsoft Entra ID. After sign-in you can connect Jamf Pro and create your first address book." : "Manage software updates, directory access, administrator sign-in and device inventory."}
    </p>
    ${session.kind === "admin" ? updatePanel() : nothing}
    ${
      reg
        ? html`<section>
            <div class="line">
              <h2>Microsoft Entra ID</h2>
              <span class="pill">Active</span>
            </div>
            Tenant <code>${reg.tenant}</code>
            ${session.kind === "admin" && reg.fingerprint ? certificatePanel(reg) : html`<p>Certificate expires ${reg.expires}</p>`}
            ${reg.admin ? html`<p>Administrator · ${reg.admin.name} <code>${reg.admin.login || reg.admin.id}</code></p>` : nothing}
          </section>`
        : nothing
    }
    ${
      reg && !pending && !setupAccount
        ? html`<details>
            <summary>Replace registration</summary>
            ${guidedRegistration()}
          </details>`
        : guidedRegistration()
    }
    ${
      !setupAccount && !pending?.proposed
        ? html`<details ?open=${manualSetup || !!pending?.client}>
            <summary>Manual registration with tenant and client IDs</summary>
            <section>
              <div class="line">
                <span class="badge">1</span>
                <h2 class="grow">
                  ${reg ? "Replace registration" : "Register OpenContact in Entra ID"}
                </h2>
              </div>
              <p>
                Use a known tenant ID to run the original registration script.
                The private key stays on this server.
              </p>
              <form
                @submit=${action(async (body) => {
                  await api("registration", body);
                  manualSetup = true;
                  await load();
                })}
              >
                <label
                  >Directory (tenant) ID<input
                    name="tenant"
                    required
                    placeholder="00000000-0000-0000-0000-000000000000"
                    .value=${pending?.tenant || reg?.tenant || ""}
                    ?readonly=${!!reg}
                /></label>
                <button ?disabled=${busy} class=${pending ? "" : "primary"}>
                  Prepare registration
                </button>
              </form>
              ${
                pending && !pending.guided
                  ? html`<div class="inset">
                        Redirect URI<br /><code>${session.callback}</code
                        ><br />Certificate SHA-256 (base64url)<br /><code
                          >${pending.thumbprint}</code
                        >
                      </div>
                      <p>
                        Run in PowerShell 7.2 or newer as an Entra
                        administrator. Review the script before approving the
                        temporary delegated permission
                        <code>Application.ReadWrite.All</code>.
                      </p>
                      <a
                        href="/api/registration/script"
                        download
                        class="button primary"
                        >Download registration script</a
                      >
                      <pre>
Install-Module Microsoft.Graph.Authentication -Scope CurrentUser
./Register-OpenContact.ps1</pre>
                      <small
                        >Keep this tab open. The setup session lasts 30
                        minutes.</small
                      >`
                  : nothing
              }
            </section>
            ${
              pending && !pending.guided
                ? html`<section>
                      <div class="line">
                        <span class="badge">2</span>
                        <h2 class="grow">Verify Microsoft Graph access</h2>
                      </div>
                      <p>
                        Grant admin consent in Entra for
                        <code>User.Read.All</code> and
                        <code>GroupMember.Read.All</code>. In Enterprise
                        applications, assign yourself the OpenContact
                        administrator role.
                      </p>
                      <form
                        @submit=${action(async (body) => {
                          await api("registration/check", body);
                          await load();
                          message =
                            "Directory access verified. Complete sign-in below.";
                        })}
                      >
                        <label
                          >Application (client) ID<input
                            required
                            name="client"
                            .value=${pending.client || ""}
                        /></label>
                        <button ?disabled=${busy}>Test directory access</button>
                      </form>
                    </section>
                    <section>
                      <div class="line">
                        <span class="badge">3</span>
                        <h2 class="grow">Confirm administrator sign-in</h2>
                      </div>
                      <p>
                        A successful sign-in activates the verified registration
                        and signs out previous sessions. Failed tests leave your
                        current registration in place.
                      </p>
                      <button
                        class="primary"
                        ?disabled=${busy || !pending.client}
                        @click=${login(true)}
                      >
                        Sign in and activate
                      </button>
                    </section>`
                : nothing
            }
          </details>`
        : nothing
    }
    ${
      session.kind === "admin"
        ? html`${jamfConnection()} ${connectionTests()}`
        : nothing
    }`;
}
const when = (date) => new Date(date).toLocaleString();
const details = (c) =>
  [
    c.mail,
    ...c.businessPhones,
    c.mobilePhone,
    c.jobTitle,
    c.department,
    c.companyName,
    c.officeLocation,
  ]
    .filter(Boolean)
    .join(" · ");
const people = (list) =>
  html`<div class="scroll">
    ${list.map(
      (c) =>
        html`<div class="row">
          <div><b>${c.displayName}</b><small>${details(c)}</small></div>
        </div>`,
    )}
  </div>`;
function operations() {
  const peopleById = new Map();
  for (const b of data.books)
    for (const c of b.contacts) peopleById.set(c.id, c);
  const pending = data.books.filter((b) => b.review || b.error);
  return html`<div class="line">
      <h1>Operations</h1>
      <button
        ?disabled=${busy || !data.books.length}
        @click=${action(async () => {
          await api("refresh", {});
          await load();
          message =
            "Refresh finished. Books awaiting review were left unchanged.";
        })}
      >
        Refresh directory
      </button>
    </div>
    ${phases[data.updater?.phase] ? html`<div class="notice" role="status">${phases[data.updater.phase]}</div>` : data.update ? html`<div class="notice" role="status">
      <strong>OpenContact ${data.update} is available.</strong>
      You’re running ${version}.
      <a href="https://github.com/abobneil/OpenContact-Public/releases/latest"
        target="_blank" rel="noopener noreferrer">View release notes and upgrade steps</a>
      <button @click=${() => {
        go("Settings");
        document.getElementById("updates")?.scrollIntoView?.();
      }}>Manage updates</button>
    </div>` : nothing}
    <div class="columns panel">
      ${[
        ["Address books", data.books.length],
        ["Unique contacts", peopleById.size],
        [
          "Needs attention",
          pending.length + (data.devices || []).filter((d) => d.error).length,
        ],
      ].map(
        ([label, n]) =>
          html`<div>
            <span class="muted">${label}</span><b class="metric">${n}</b>
          </div>`,
      )}
    </div>
    ${
      !data.books.length
        ? html`<section>
            <h2>Create your first address book</h2>
            <p>
              Select Entra groups to preview the people and work numbers in your
              directory.
            </p>
            <button class="primary" @click=${() => go("Address books")}>
              Open address books
            </button>
          </section>`
        : nothing
    }
    ${statusPanel()}
    ${pending.map(
      (b) =>
        html`<section>
          <h2>${b.name}</h2>
          ${b.error ? html`<p class="error">${b.error}</p>` : nothing}${b.review ? review(b) : nothing}
        </section>`,
    )}
    ${
      data.books.length
        ? html`<div class="line">
              <h2>Directory activity</h2>
              <small>Automatic refresh every 15 minutes</small>
            </div>
            <div class="panel">
              ${data.books.map(
                (b) =>
                  html`<div class="row">
                    <div>
                      <b>${b.name}</b
                      ><small>Last published ${when(b.refreshed)}</small>
                    </div>
                    <span>${b.contacts.length} people</span>
                  </div>`,
              )}
            </div>
            <label
              >Find a contact<input
                type="search"
                placeholder="Name, email, number or department"
                @input=${(e) => {
                  filter = e.target.value;
                  draw();
                }}
            /></label>
            ${
              filter
                ? html`<div class="panel">
                    ${[...peopleById.values()]
                      .filter((c) =>
                        (c.displayName + " " + details(c))
                          .toLowerCase()
                          .includes(filter.toLowerCase()),
                      )
                      .map(
                        (c) =>
                          html`<div class="row">
                            <div>
                              <b>${c.displayName}</b
                              ><small>${details(c)}</small>
                            </div>
                            ${data.books
                              .filter((b) =>
                                b.contacts.some((p) => p.id === c.id),
                              )
                              .map((b) => {
                                const contact = b.contacts.find(
                                  (p) => p.id === c.id,
                                );
                                const devices = data.assignments
                                  .filter((a) => a.live && a.book === b.id)
                                  .map(
                                    (a) =>
                                      a.name +
                                      (a.pilot
                                        ? " (pilot #" + a.pilot + ")"
                                        : ""),
                                  );
                                return html`<small
                                  >${b.groups
                                    .filter((g) =>
                                      contact.sources?.includes(g.id),
                                    )
                                    .map((g) => g.name)
                                    .join(", ")}
                                  → ${b.name} →
                                  ${devices.join(", ") || "Unassigned"}</small
                                >`;
                              })}
                          </div>`,
                      )}<small class="row">End of results</small>
                  </div>`
                : nothing
            }`
        : nothing
    }`;
}
function review(b) {
  const r = b.review,
    ids = new Set(r.contacts.map((c) => c.id)),
    removed = b.contacts.filter((c) => !ids.has(c.id));
  const decide = (approve) =>
    action(async () => {
      const outcome = await api("review", {
        id: b.id,
        proposal: r.id,
        approve,
      });
      if (outcome.changed)
        message =
          "The directory changed since review. Recalculated against the latest roster.";
      await load();
    });
  return html`<p>
      Review ${removed.length} removals before publishing ${r.name} with
      ${r.contacts.length} contacts.
    </p>
    ${people(removed)}
    <details>
      <summary>Proposed directory</summary>
      ${people(r.contacts)}
    </details>
    <div class="actions">
      <button @click=${decide(false)}>Reject changes</button
      ><button class="primary" @click=${decide(true)}>
        Approve and publish
      </button>
    </div>`;
}
const startBook = (book) =>
  action(async () => {
    groups = await api("groups");
    edit = {
      id: book?.id,
      name: book?.name || "",
      version: book?.version,
      ids: book?.groups.map((g) => g.id) || [],
    };
    filter = "";
  });
function books() {
  if (edit)
    return html`<h1>${edit.id ? "Edit" : "Create"} address book</h1>
      <p>
        Combine direct, enabled members of selected Entra groups. Each person
        appears once.
      </p>
      ${
        preview
          ? html`<section>
              <h2>${preview.name} · ${preview.contacts.length} people</h2>
              <p>${preview.groups.map((g) => g.name).join(", ")}</p>
              ${preview.removed.length ? html`<p class="error">${preview.removed.length} people would be removed. Large changes require review.</p>` : nothing}
              ${people(preview.contacts)}
              <div class="actions">
                <button
                  @click=${() => {
                    preview = null;
                    draw();
                  }}
                >
                  Back</button
                ><button
                  class="primary"
                  @click=${action(async () => {
                    const result = await api("books", {
                      ...edit,
                      preview: preview.preview,
                    });
                    await load();
                    go("Address books");
                    message = result.pending
                      ? "Changes held for review in Operations."
                      : "Address book saved.";
                  })}
                >
                  Save address book
                </button>
              </div>
            </section>`
          : html` <section>
              <form
                @submit=${action(async () => {
                  preview = await api("books", edit);
                })}
              >
                <label
                  >Book name<input
                    required
                    maxlength="128"
                    .value=${edit.name}
                    @input=${(e) => (edit.name = e.target.value)}
                /></label>
                <label
                  >Entra source groups<input
                    type="search"
                    placeholder="Find a group"
                    .value=${filter}
                    @input=${(e) => {
                      filter = e.target.value;
                      draw();
                    }}
                /></label>
                <div class="panel scroll">
                  ${groups
                    .filter((g) =>
                      g.name.toLowerCase().includes(filter.toLowerCase()),
                    )
                    .map(
                      (g) =>
                        html`<label
                          ><input
                            type="checkbox"
                            .checked=${edit.ids.includes(g.id)}
                            @change=${(e) => {
                              edit.ids = e.target.checked
                                ? [...edit.ids, g.id]
                                : edit.ids.filter((id) => id !== g.id);
                              draw();
                            }}
                          />
                          ${g.name}<small>${g.id}</small></label
                        >`,
                    )}
                </div>
                <small>${edit.ids.length} groups selected</small>
                <div class="actions">
                  <button type="button" @click=${() => go("Address books")}>
                    Cancel</button
                  ><button
                    class="primary"
                    ?disabled=${!edit.ids.length || busy}
                  >
                    Preview members
                  </button>
                </div>
              </form>
            </section>`
      }`;
  return html`<div class="line">
      <h1>Address books</h1>
      <button class="primary" @click=${startBook()}>Create address book</button>
    </div>
    <p>
      Each book combines one or more Entra groups. New books start unassigned.
    </p>
    ${data.books.map(
      (b) =>
        html`<section>
          <div class="line">
            <div>
              <h2>${b.name}</h2>
              <small>${b.groups.map((g) => g.name).join(", ")}</small>
            </div>
            <button ?disabled=${!!b.review} @click=${startBook(b)}>
              Edit sources
            </button>
            <button
              class="danger"
              ?disabled=${data.assignments.some((a) => a.book === b.id)}
              @click=${action(async () => {
                if (
                  !window.confirm(
                    "Delete " +
                      b.name +
                      " and its saved directory? Entra records will remain unchanged.",
                  )
                )
                  return;
                await api("books/delete", { id: b.id, version: b.version });
                await load();
              })}
            >
              Delete
            </button>
          </div>
          <details>
            <summary>${b.contacts.length} contacts</summary>
            ${people(b.contacts)}
          </details>
        </section>`,
    )}`;
}
const previewAssignment = (body) =>
  action(async (fields) => {
    assignment = body || (previous ? { ...fields, previous } : fields);
    preview = await api("assignments", assignment);
  });
function assignments() {
  if (deployment) return deploymentPanel();
  const find = (id) => data.books.find((b) => b.id === id);
  const source = (b) => b.name + " · " + b.groups.map((g) => g.name).join(", ");
  return html`<div class="line">
      <h1>Assignments</h1>
      ${
        !assignment && data.jamf && data.books.length
          ? html`<button
              class="primary"
              @click=${action(async () => {
                targets = await api("targets");
                assignment = {};
              })}
            >
              Add assignment
            </button>`
          : nothing
      }
    </div>
    <div class="notice">
      Preview Jamf devices before saving a draft. Saving a draft does not change
      any devices. Use Deploy to choose one pilot device or enable group
      delivery. Live assignments refresh every five minutes.
    </div>
    ${!data.jamf ? html`<button @click=${() => go("Settings")}>Connect Jamf Pro</button>` : !data.books.length ? html`<button @click=${() => go("Address books")}>Create an address book first</button>` : nothing}
    ${
      assignment
        ? preview
          ? html`<section>
              <h2>
                ${assignment.remove ? "Remove" : "Add"} draft · ${preview.name}
              </h2>
              <p>${source(find(assignment.book))}</p>
              <p>
                ${preview.impact.length} of ${preview.devices.length} devices
                have no other draft for this book.
              </p>
              <div class="scroll">
                ${preview.impact.map((d) => html`<div class="row">${d.name}</div>`)}
              </div>
              <div class="actions">
                <button @click=${() => go("Assignments")}>Cancel</button>
                <button
                  class="primary"
                  @click=${action(async () => {
                    await api("assignments", {
                      ...assignment,
                      preview: preview.preview,
                    });
                    await load();
                    go("Assignments");
                  })}
                >
                  Confirm ${assignment.remove ? "removal" : "draft"}
                </button>
              </div>
            </section>`
          : html` <section>
              <form @submit=${previewAssignment()}>
                <label
                  >Address book and Entra sources<select required name="book">
                    ${data.books.map((b) => html`<option value=${b.id} ?selected=${previous?.book === b.id}>${source(b)}</option>`)}
                  </select></label
                >
                <label
                  >Jamf device group<select required name="target">
                    ${targets.map((t) => html`<option value=${t.id} ?selected=${previous?.target === t.id}>${t.name}</option>`)}
                  </select></label
                >
                <div class="actions">
                  <button type="button" @click=${() => go("Assignments")}>
                    Cancel</button
                  ><button class="primary">Preview devices</button>
                </div>
              </form>
            </section>`
        : nothing
    }
    ${data.assignments.map(
      (a) =>
        html`<section class="line">
          <div>
            <b>${find(a.book).name} → ${a.name}</b
            ><small
              >Entra ·
              ${find(a.book)
                .groups.map((g) => g.name)
                .join(", ")}</small
            ><small>${a.devices.length} devices · ${when(a.checked)}</small>
          </div>
          <span class="pill"
            >${a.live ? (a.pilot ? "Pilot #" + a.pilot : "Live group") : "Draft"}</span
          >
          ${a.failure ? html`<span class="error">${a.failure}</span>` : nothing}
          ${
            !a.live
              ? html`<button
                  ?disabled=${!!assignment}
                  @click=${action(async () => {
                    targets = await api("targets");
                    previous = {
                      book: a.book,
                      target: a.target,
                      revision: a.revision,
                    };
                    assignment = {};
                    window.scrollTo(0, 0);
                  })}
                >
                  Edit draft
                </button>`
              : nothing
          }
          <button
            ?disabled=${!!assignment}
            @click=${() => {
              deployment = { rule: a };
              draw();
              window.scrollTo(0, 0);
            }}
          >
            ${a.live ? "Change or pause" : "Deploy"}
          </button>
          <button
            ?disabled=${!!assignment || a.live}
            @click=${previewAssignment({ book: a.book, target: a.target, remove: true })}
          >
            Remove
          </button>
        </section>`,
    )}`;
}
function deviceRules(d) {
  return data.assignments.filter(
    (a) =>
      a.live &&
      (!a.pilot || a.pilot === d.id) &&
      a.devices.some((p) => p.id === d.id),
  );
}
function deviceLabel(d) {
  if (d.blocked) return "Revoked";
  if (d.state === "removing") return "Removing";
  if (!d.eligible && d.state !== "inactive") return "Suspended";
  return {
    requested: "Sent to Jamf",
    queued: "Queued",
    installed: "Installed",
    inactive: "Inactive",
  }[d.state];
}
function deviceAction(d, verb, title, body) {
  return html`<button
    class=${verb === "revoke" ? "danger" : ""}
    @click=${action(async () => {
      if (
        body &&
        !window.confirm(title + " · " + d.name + " (#" + d.id + ")\n\n" + body)
      )
        return;
      await api("device", { id: d.id, action: verb });
      await load();
      message =
        title +
        " · " +
        d.name +
        ". Updated access and queued any required Jamf changes.";
    })}
  >
    ${title}
  </button>`;
}
function devices() {
  const list = (data.devices || []).filter((d) =>
    (d.name + " " + d.id + " " + deviceLabel(d))
      .toLowerCase()
      .includes(filter.toLowerCase()),
  );
  return html`<div class="line">
      <h1>Devices</h1>
      <div class="actions">
        <button @click=${action(load)}>Reload status</button>
        <button
          class="primary"
          ?disabled=${!data.jamf}
          @click=${action(async () => {
            await api("fleet/check", {});
            await load();
            message = "Jamf reconciliation requested.";
          })}
        >
          Check Jamf now
        </button>
      </div>
    </div>
    <p>
      Each phone or tablet gets one managed address book. Jamf inventory and the
      last CardDAV request are tracked separately.
    </p>
    <label
      >Search by device, ID or status<input
        type="search"
        .value=${filter}
        placeholder="Find a managed device"
        @input=${(e) => {
          filter = e.target.value;
          draw();
        }}
    /></label>
    ${
      list.length
        ? html`<div class="panel">
            ${list.map((d) => {
              const grants = deviceRules(d);
              const label = deviceLabel(d);
              return html`<details class="device">
                <summary>
                  <span class="device-name"
                    >${d.name} <small>Jamf #${d.id}</small></span
                  ><span
                    class="pill ${d.error || d.blocked || label === "Suspended" ? "issue" : ""}"
                    >${label}</span
                  ><span class="muted"
                    >Last read ·
                    ${d.last_read ? when(d.last_read) : "Never"}</span
                  >
                </summary>
                ${d.error ? html`<p class="error">${d.error} · Retry ${when(d.retry_at)}</p>` : nothing}
                <p>
                  Profile ${d.profile ? "#" + d.profile : "pending or absent"} ·
                  Inventory
                  ${d.observed ? when(d.observed) : "not yet confirmed"}
                </p>
                <h3>Assignment paths</h3>
                ${
                  grants.length
                    ? grants.map((a) => {
                        const b = data.books.find((book) => book.id === a.book);
                        return html`<div class="inset">
                          ${b.groups.map((g) => g.name).join(", ")} → ${b.name}
                          → ${a.name}<small
                            >Membership checked
                            ${when(a.checked)}${d.blocked ? " · blocked" : ""}</small
                          >
                        </div>`;
                      })
                    : html`<p>No current assignments.</p>`
                }
                <div class="actions">
                  ${d.state !== "inactive" ? deviceAction(d, "retry", "Retry now") : nothing}
                  ${
                    d.blocked
                      ? d.state === "inactive"
                        ? deviceAction(
                            d,
                            "authorize",
                            "Reauthorize",
                            "Allow current and future assignments to provision this device with a new credential.",
                          )
                        : html`<small
                            >Reauthorization is available after profile
                            cleanup.</small
                          >`
                      : html` ${["installed", "requested"].includes(d.state) ? deviceAction(d, "rotate", "Rotate credential", "Block the current credential and replace the profile on this device.") : nothing}
                        ${deviceAction(d, "revoke", "Revoke access", "Stop all future reads immediately and request profile removal. Offline copies may remain. The block persists across group updates.")}`
                  }
                </div>
              </details>`;
            })}
          </div>`
        : html`<section>
            <h2>
              ${filter ? "No matching devices" : "No deployed devices yet"}
            </h2>
            <p>
              Start by assigning a book to a Jamf group and selecting a pilot.
            </p>
            <button @click=${() => go("Assignments")}>Open assignments</button>
          </section>`
    }`;
}
function statusPanel() {
  const items = data.devices || [],
    issues = items.filter(
      (d) =>
        d.error ||
        d.state === "removing" ||
        (!d.eligible && !d.blocked && d.state !== "inactive"),
    );
  return html`${data.incidents?.map((i) => html`<div class="notice"><b>${i.kind} · ${i.count}</b><small>Since ${when(i.opened)} · ${i.error ? "Email failed, retry scheduled" : i.sent ? "Email sent" : "No email delivered yet"}</small></div>`)}
  ${
    data.tasks?.length
      ? html`<div class="line">
            <h2>System health</h2>
            <button @click=${action(load)}>Reload status</button>
          </div>
          <div class="health-grid">
            ${data.tasks
              .filter((t) => t.name !== "Maintenance")
              .map(
                (t) =>
                  html`<div class="panel">
                    <h3>
                      <i class="dot ${t.error ? "bad" : ""}"></i>${t.name}
                    </h3>
                    <small
                      >${t.success ? "Last run · " + when(t.success) : "Awaiting first success"}</small
                    >
                    <small
                      >Next check ·
                      ${when(new Date(t.attempted).getTime() + { Alerts: 60, Directory: 900, Jamf: 300, Profiles: 10 }[t.name] * 1000)}</small
                    >
                    ${t.error ? html`<small class="error">${t.error}</small>` : nothing}
                  </div>`,
              )}
          </div>`
      : nothing
  }
  ${
    items.length
      ? html`<div class="panel row">
          <div>
            <b
              >${items.filter((d) => d.state === "installed" && d.eligible).length}
              installed · ${items.filter((d) => d.state === "requested").length}
              awaiting inventory</b
            ><small
              >${issues.length} pending removal, stale or failed ·
              ${items.filter((d) => d.blocked).length} blocked</small
            >
          </div>
          <button @click=${() => go("Devices")}>View devices</button>
        </div>`
      : nothing
  }`;
}
function activity() {
  return html`<div class="line">
      <h1>Activity</h1>
      <button @click=${action(load)}>Reload activity</button>
    </div>
    <p>
      Most recent changes and checks. Administrator actions use the Entra object
      ID.
    </p>
    <div class="panel">
      ${(data.audit || []).map(
        (row) =>
          html`<div class="row">
            <div>
              <b>${row.action}</b><small>${row.target} · ${row.actor}</small>
            </div>
            <small>${when(row.at)}</small>
          </div>`,
      )}
    </div>`;
}
let jamfMode,
  jamfAccess,
  checkingAccess = false;
function showJamfMode(mode) {
  jamfMode = mode;
  jamfAccess = undefined;
  error = message = "";
  draw();
}

function testJamfAccess(event) {
  const form = event.currentTarget.form;
  if (!form.reportValidity()) return;
  const fields = Object.fromEntries(new FormData(form));
  form.elements.password.value = "";
  checkingAccess = true;
  jamfAccess = undefined;
  run(async () => {
    try {
      const { missing, siteLimited, warning } = await api(
        "jamf/access",
        fields,
      );
      const detail = siteLimited
        ? "This account has site access only. Check its access level."
        : missing === null
          ? "Jamf did not confirm both privileges. Review the user or group in Jamf Pro."
          : missing.length
            ? "Missing " +
              missing.join(" and ") +
              ". Check Settings → System → User accounts & groups in Jamf Pro."
            : "Both setup privileges are present. Re-enter your password to create the client.";
      jamfAccess =
        "Jamf API sign-in succeeded. " +
        detail +
        (warning ? " " + warning : "");
    } finally {
      checkingAccess = false;
    }
  });
}
async function submitJamf(path, fields) {
  jamfAccess = undefined;
  const sensitive = document.querySelector(
    "#jamf-connection input[type=password]",
  );
  if (sensitive) sensitive.value = "";
  try {
    const result = await api(path, fields);
    jamfMode = undefined;
    await load();
    message =
      "Jamf Pro connected. Found " +
      result.count +
      " mobile device group" +
      (result.count === 1 ? "" : "s") +
      "." +
      (path === "jamf" ? "" : " Profile inventory verified.") +
      (result.warning ? " " + result.warning : "");
  } catch (e) {
    // A test can fail after the generated client has been saved for retry.
    if (session.kind === "admin" && path === "jamf/connect") {
      data = await api("console").catch(() => data);
      if (data.jamfSetup?.pending) jamfMode = undefined;
    }
    throw e;
  }
}
function jamfConnection() {
  const current = data.jamf;
  const setup = data.jamfSetup || {};
  const automatic = jamfMode === "login" && !current && !setup.pending;
  const manual = jamfMode === "manual";
  const origin = current?.origin || setup.origin || "";
  return html`<section id="jamf-connection">
    <div class="line">
      <h2>Jamf Pro</h2>
      ${current ? html`<span class="pill">Connected</span>` : setup.pending ? html`<span class="pill">Test pending</span>` : nothing}
    </div>
    ${
      current
        ? html`<p>
            <b>${current.origin}</b><br />${current.label || "API client"} ·
            <code>${current.client}</code>
          </p>`
        : setup.pending
          ? html`<p>
              The client <b>${setup.label}</b> is saved for ${origin}. Verify
              inventory access to finish connecting. Retrying uses the same
              client.
            </p>`
          : html`<p>
              Connect Jamf Pro to find mobile device groups and deliver address
              books to managed iPhones and iPads.
            </p>`
    }
    ${
      !manual && !automatic
        ? html`<div class="actions">
            ${
              current
                ? nothing
                : setup.pending
                  ? html`<button
                      class="primary"
                      ?disabled=${busy}
                      @click=${action(() => submitJamf("jamf/retry", {}))}
                    >
                      Retry connection test
                    </button>`
                  : html`<button
                      class="primary"
                      ?disabled=${busy}
                      @click=${() => showJamfMode("login")}
                    >
                      Connect to Jamf Pro
                    </button>`
            }
            <button ?disabled=${busy} @click=${() => showJamfMode("manual")}>
              ${current ? "Replace API credentials" : "Use an existing API client"}
            </button>
          </div>`
        : html` ${
              automatic
                ? html`
                    <h3>One-time Jamf Pro sign-in</h3>
                    <p>
                      Use a temporary Jamf Pro account with
                      <b>Create API Roles</b> and
                      <b>Create API Integrations</b>. The OpenContact server
                      uses your password once to request a temporary Jamf token.
                      It saves only the new API client credentials.
                    </p>
                    <p>
                      Jamf’s API cannot use SSO. Keep Microsoft credentials out
                      of this form.
                      <button
                        class="link"
                        type="button"
                        ?disabled=${busy}
                        @click=${() => showJamfMode("manual")}
                      >
                        Use an existing API client
                      </button>
                    </p>
                  `
                : html`<p>
                    Enter the credentials from API Roles and Clients in Jamf
                    Pro. OpenContact tests group access before saving them.
                  </p>`
            }
            <form
              method="post"
              @input=${(e) => {
                if (jamfAccess && e.target.name !== "password") {
                  jamfAccess = undefined;
                  draw();
                }
              }}
              autocomplete="off"
              @submit=${action((fields) => (automatic ? submitJamf("jamf/connect", { ...fields, confirm: true }) : submitJamf("jamf", fields)))}
            >
              <label
                >Jamf Pro URL<input
                  type="url"
                  name="origin"
                  required
                  placeholder="https://example.jamfcloud.com"
                  .value=${origin}
                  ?readonly=${busy || !!current || !!setup.pending}
              /></label>
              ${
                automatic
                  ? html` <label
                        >Jamf username<input
                          name="username"
                          ?readonly=${busy}
                          required
                          autocomplete="off"
                          autocapitalize="none"
                          spellcheck="false"
                      /></label>
                      <label
                        >Jamf password<input
                          type="password"
                          name="password"
                          required
                          autocomplete="off"
                      /></label>
                      <button
                        type="button"
                        ?disabled=${busy}
                        @click=${testJamfAccess}
                      >
                        Check API access
                      </button>
                      <small
                        >Tests sign-in and checks privileges without creating a
                        role or client.</small
                      >
                      ${jamfAccess ? html`<p class="inset" role="status">${jamfAccess}</p>` : nothing}
                      <div class="inset">
                        <b>Automatic setup · ${setup.label}</b>
                        <p>
                          OpenContact creates the Jamf role and API client for
                          you. If it finds a role with this name and the exact
                          permissions below, it reuses it.
                        </p>
                        <p>
                          The client can read devices and groups and read,
                          create and delete iOS configuration profiles. The
                          connection test only reads inventory.
                        </p>
                        <details>
                          <summary>View exact permissions</summary>
                          <ul>
                            ${setup.privileges?.map((p) => html`<li>${p}</li>`)}
                          </ul>
                        </details>
                      </div>`
                  : html`<label
                        >Client ID<input
                          name="client"
                          required
                          .value=${current?.client || ""}
                      /></label>
                      <label
                        >Client secret<input
                          type="password"
                          name="secret"
                          required
                          autocomplete="new-password"
                      /></label>`
              }
              <div class="actions">
                <button class="primary" ?disabled=${busy}>
                  ${automatic ? "Sign in, create client and test" : "Test and save connection"}
                </button>
                <button
                  type="button"
                  ?disabled=${busy}
                  @click=${() => showJamfMode(undefined)}
                >
                  Cancel
                </button>
              </div>
              ${busy ? html`<p role="status">${checkingAccess ? "Checking Jamf API access…" : automatic ? "Setting up Jamf Pro and checking inventory…" : "Checking group access…"}</p>` : nothing}
            </form>`
    }
  </section>`;
}

function connectionTests() {
  return html`<section>
      <h2>Connection checks</h2>
      <p>
        Test directory reads and Jamf inventory without deploying profiles.
        Profile creation and removal are verified during the pilot.
      </p>
      <div class="actions">
        <button
          @click=${action(async () => {
            await api("entra/check", {});
            message = "Entra directory reads succeeded.";
          })}
        >
          Check Graph
        </button>
        <button
          ?disabled=${!data.jamf}
          @click=${action(async () => {
            const r = await api("jamf/check", {});
            message =
              "Jamf profile inventory accessible. Found " +
              r.groups +
              " groups.";
          })}
        >
          Check Jamf permissions
        </button>
      </div>
      <div class="inset">
        CardDAV endpoint<br /><code>${location.origin}/dav/</code><br /><small
          >Before deploying, run
          <code>docker compose exec -T app node scripts/check-tunnel.js</code>
          on the host.</small
        >
      </div>
    </section>
    <section>
      <div class="line">
        <h2>Alert delivery</h2>
        <span class="pill"
          >${data.mail ? "SMTP configured" : "Console only"}</span
        >
      </div>
      <p>
        Configure the SMTP relay and recipients in the server environment.
        Incident emails omit contact details and link to this console.
      </p>
      <button
        ?disabled=${!data.mail}
        @click=${action(async () => {
          await api("alerts/test", {});
          message = "Test email accepted by the relay.";
        })}
      >
        Send test email
      </button>
    </section>`;
}
function chooseDeployment(a) {
  return html`<section>
    <h2>${data.books.find((b) => b.id === a.book).name} → ${a.name}</h2>
    <p>
      Choose a supervised iPhone or iPad for the first test. A group rollout
      automatically includes future members. Pausing withdraws this grant
      without deleting the assignment.
    </p>
    <form
      @submit=${action(async ({ scope }) => {
        const option = {
          book: a.book,
          target: a.target,
          ...(scope.startsWith("device-")
            ? { mode: "pilot", pilot: scope.slice(7) }
            : { mode: scope }),
        };
        const result = await api("deploy", option);
        deployment = { ...deployment, option, result };
      })}
    >
      <label
        >Deployment scope<select name="scope" required>
          <option value="">Choose a pilot device</option>
          ${a.devices.map((d) => html`<option value=${"device-" + d.id}>${d.name} · Jamf #${d.id}</option>`)}
          <option value="group">Entire group, including future members</option>
          ${a.live ? html`<option value="pause">Pause deployment</option>` : nothing}
        </select></label
      >
      <div class="actions">
        <button type="button" @click=${() => go("Assignments")}>Cancel</button
        ><button class="primary">Review deployment</button>
      </div>
    </form>
  </section>`;
}
function deploymentPanel() {
  const { rule, option, result } = deployment;
  if (!result) return chooseDeployment(rule);
  const pause = option.mode === "pause";
  return html`<section>
    <h2>
      ${pause ? "Pause deployment" : option.mode === "pilot" ? "Deploy to one device" : "Deploy to the entire group"}
    </h2>
    <p>
      ${data.books.find((b) => b.id === rule.book).name} → ${rule.name} ·
      ${result.total} targeted
    </p>
    ${option.mode === "group" ? html`<div class="notice">New members of this Jamf group will also receive the directory automatically.</div>` : nothing}
    ${[
      ["Gain this book", result.add],
      ["Lose this book", result.remove],
      ["Blocked", result.blocked],
    ].map(
      ([label, devices]) =>
        html`<h3>${label} · ${devices.length}</h3>
          <div class="scroll">
            ${devices.map((d) => html`<div class="row">${d.name} · #${d.id}</div>`)}
          </div>`,
    )}
    <p>
      Other assignments can preserve access. Devices losing their last
      assignment have their credentials disabled and profiles withdrawn.
    </p>
    <form
      @submit=${action(async (fields) => {
        await api("deploy", {
          ...option,
          confirm: result.confirm,
          encrypted: fields.encrypted === "yes",
        });
        await load();
        go("Devices");
        message =
          "Assignment updated. Profile work runs every ten seconds. Reload to check Jamf status.";
      })}
    >
      ${pause ? nothing : html`<label><input type="checkbox" required name="encrypted" value="yes" /> I verified the target scope and encrypted profile delivery. Each managed profile includes a private CardDAV password.</label>`}
      <div class="actions">
        <button type="button" @click=${() => go("Assignments")}>Cancel</button
        ><button class="primary" ?disabled=${busy}>
          ${pause ? "Confirm pause" : "Confirm deployment"}
        </button>
      </div>
    </form>
  </section>`;
}

const fragment = new URLSearchParams(location.hash.slice(1));
const token = fragment.get("setup");
const registration = new URLSearchParams(location.search).get("registration");
const rotation = new URLSearchParams(location.search).get("rotation");
const failed = location.search.includes("signin=failed");
history.replaceState(null, "", "/");
view = "Operations";
run(async () => {
  if (token) await api("setup", { token });
  await load();
  starting = false;
  if (session.kind === "admin" && sessionStorage.getItem("updatedTo") === version) {
    sessionStorage.removeItem("updatedTo");
    message = "OpenContact " + version + " was installed successfully.";
  }
  if (fragment.has("registered")) {
    view = "Settings";
    await api("registration/finish", {
      binding: fragment.get("registered"),
      tenant: fragment.get("tenant"),
      client: fragment.get("client"),
      principal: fragment.get("principal"),
    });
    await load();
  }
  if (registration) {
    view = "Settings";
    if (registration === "owner")
      error =
        'Could not verify the Microsoft administrator. Check the server certificate, active administrator role and manifest entry \'"groupMembershipClaims": "DirectoryRole"\', then connect again.';
    if (registration === "permissions")
      error =
        "Microsoft Graph could not read the directory. Check application permissions, allow time for consent to apply, then connect again.";
    if (registration === "declined")
      error =
        "Consent was cancelled or the directory did not match. Review permissions again.";
    if (registration === "retry")
      error =
        "Directory reads are not available yet. Allow a few minutes for Microsoft to apply consent, then check again.";
  }
  if (rotation && session.kind === "admin") {
    view = "Settings";
    if (rotation === "complete" && session.registration?.rotation?.previous)
      message = "New certificate active. Verify directory sync before retiring the previous certificate.";
    if (rotation === "failed")
      error = "Could not switch certificates. Check the replacement in Entra and sign in again as the same administrator.";
  }
  if (failed) {
    view = "Settings";
    error =
      "Sign-in failed. Check that your account has administrator access and retry.";
  }
});
