# Set up OpenContact and verify your first device

This procedure is for one public-cloud Entra tenant and one standard Jamf Cloud tenant without Sites. Use a supervised company iPhone first, then a supervised iPad. Shared phones receive the same list for everyone using the phone. Multiuser Shared iPad sessions and personal enrollment are outside this test.

Use a dedicated Entra group with a few consenting test contacts, a Jamf test group with one enrolled device and another device outside the group. Avoid confidential data during the first test. Use a separate administrator account to verify access restrictions. Keep tenant credentials out of support requests and source control.

## 1. Prepare the host

These build and provisioning commands apply to a source checkout. For an offline production bundle, use [the production installer](DEPLOY.md) and resume here at step 3.

For Docker Compose v2 on an x86-64 or ARM64 Linux host, install Bash, OpenSSL, curl, Python 3 and flock. Run the following from the project directory.

```sh
sh scripts/init.sh --cloudflare
```

Enter an unused public hostname. Follow the [Cloudflare login](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/local-management/create-local-tunnel/) link printed in the terminal and choose the matching zone. The helper verifies the cloudflared download, checks zone ownership and DNS conflicts, creates a dedicated locally managed tunnel and adds a proxied CNAME. The temporary account certificate is removed after use. The connector mounts only the tunnel JSON and ingress configuration. Keep the private state directory named by `OC_TUNNEL_DIR` in your secure backup. If login expires, rerun the command with the same hostname and keys.

For an existing connector, run `sh scripts/init.sh` without the flag and choose a route below instead.

If you already have a local installation, keep the existing keys and change `PUBLIC_URL` in `.env` to the final HTTPS origin. Keep the hostname stable. Entra redirects and managed profiles depend on it. Keep a separate backup of your database and application key.

## 2. Route the tunnel

With automatic setup, the route already points to `http://app:3000`. Skip the table and review the edge settings below. For manual setup, choose one connector.

| Existing environment | Cloudflare published application route |
|---|---|
| cloudflared runs on this host as a service | Use HTTP and `127.0.0.1:3000`. For a different loopback port set `HOST_PORT` in `.env`. |
| OpenContact runs its own connector on the Compose network | Use HTTP and `app:3000`. Create a dedicated remotely managed tunnel, enable `COMPOSE_PROFILES=tunnel` and set `TUNNEL_TOKEN` in `.env`. |
| A connector already runs in another container | Attach the connector to the OpenContact Compose network and use HTTP and `app:3000`. Loopback inside that container points to the connector itself. |

In [Cloudflare Tunnel settings](https://developers.cloudflare.com/tunnel/get-started/), route the whole hostname, including the root and discovery paths. Use the default public HTTPS port. The tunnel and Cloudflare edge handle sensitive traffic. Restrict access to their administration and logs. Bypass edge caching for this hostname. Do not log authorization headers, query strings or profile contents. Preserve the original host, HTTP methods, Authorization and Depth headers and XML bodies.

The native Contacts app cannot complete browser challenges. Review Cloudflare Access, WAF and bot settings for `/.well-known/carddav`, `/dav` and `/dav/*`. These paths need to reach the application’s device authentication without an interactive sign-in. Keep the admin console protected by Entra. An additional Access policy for the console must allow your administrator and the browser redirect to `/auth/callback`. If Access covers `/health`, the unauthenticated health probe will also require a narrowly scoped exception. Keep protection for unrelated routes.

```sh
docker compose up -d --build
docker compose ps
docker compose exec app node scripts/check-tunnel.js
```

Wait for the application and connector to become healthy. The public preflight expects a JSON health response, a discovery redirect, DAV capability headers, HTTP 401 challenges for anonymous PROPFIND and REPORT and a rejected PUT. A Cloudflare HTML page, login redirect or 403 on those reads indicates that the request did not reach the intended handler. The preflight does not authenticate or change any device.

After these checks pass, run `docker compose exec -T app node server/setup.js`. Open the single-use link privately within 15 minutes. The setup session lasts 30 minutes.

## 3. Connect Microsoft Entra ID

### Prepare the server once

Microsoft needs a registered client ID and a matching Web callback before it can present [tenant consent](https://learn.microsoft.com/en-us/entra/identity-platform/v2-admin-consent). Hosted services commonly reuse a publisher’s [multitenant registration](https://learn.microsoft.com/en-us/entra/identity-platform/app-objects-and-service-principals). Each independent OpenContact installation uses its own single-tenant app and private key. The key stays on the server. No shared identity service or client secret is needed.

Prepare the registration before issuing a link, or use the same instructions and downloads inside the private wizard. Choose one method.

**Entra admin center**

1. Download the public certificate from the wizard. To export it in advance, run `docker compose exec -T app node server/prepare-entra.js > OpenContact.cer`. Exporting it again before setup returns the same certificate until it expires.
2. Under **App registrations → New registration**, name the application OpenContact and select accounts in this directory only. Use **Web** and the exact public origin followed by `/auth/callback`. For example, use `https://contacts.example.org/auth/callback`. Leave implicit grants disabled.
3. In **Certificates & secrets → Certificates**, upload the public certificate. Under **API permissions**, request Microsoft Graph **Application** permissions `User.Read.All` and `GroupMember.Read.All`. These allow tenant-wide reads. Remove unrelated permissions on this new dedicated app. Leave consent for the wizard.
4. In **Manifest → Microsoft Graph App Manifest**, edit the existing property to read `"groupMembershipClaims": "DirectoryRole"`. Keep the quotes and the comma before the next property, then save. This lets OpenContact [verify the administrator’s directory role](https://learn.microsoft.com/en-us/entra/identity/hybrid/connect/how-to-connect-fed-group-claims). Record **Directory (tenant) ID** and **Application (client) ID** from Overview. If your tenant requires assignment to the enterprise app, ensure both the setup administrator and intended console administrators can sign in under that policy.

**Optional interactive PowerShell helper**

Run `docker compose exec -T app node server/prepare-entra.js --script > Prepare-OpenContact.ps1`. Review the generated file on an administrator’s workstation with PowerShell 7.2 or later and run `./Prepare-OpenContact.ps1`. It uses [interactive Microsoft Graph PowerShell sign-in](https://learn.microsoft.com/en-us/powershell/microsoftgraph/authentication-commands) and requests broad delegated `Application.ReadWrite.All` to create the application and service principal. Use the portal if this grant is inappropriate. Check the tenant, callback and certificate before typing `REGISTER`. The helper prints the IDs. Review any delegated grants in Entra afterward. OpenContact itself only needs the two directory reads.

### Connect with Microsoft

To show only the connection button, put the two GUIDs in the host’s private environment as `ENTRA_TENANT_ID` and `ENTRA_CLIENT_ID`. Recreate the app with `docker compose up -d --wait app`. Alternatively, enter the IDs once in the wizard. The signing key and tenant survive a fresh setup link.

1. If you have not opened the wizard yet, generate a link with `docker compose exec -T app node server/setup.js`. Open it privately within 15 minutes. Opening it consumes the link. The setup session lasts 30 minutes, and a new redemption replaces any existing setup session.
2. Choose **Connect with Microsoft**. Use an active [Privileged Role Administrator or Global Administrator](https://learn.microsoft.com/en-us/entra/identity/enterprise-apps/grant-admin-consent) in the selected tenant. Complete your normal interactive sign-in and approve the two application permissions. Keep Conditional Access and MFA in place. Microsoft may prompt again while OpenContact verifies the signed identity and tests Graph reads.
3. Within 15 minutes of verification, search by name or sign-in address. Choose one enabled member user or one security group with at least one enabled direct member. Guests, disabled accounts and nested group memberships do not grant access. OpenContact stores the selected object ID locally. Consent alone grants no console access.
4. Choose **Finish setup**. This ends setup, invalidates all sessions and blocks every first-run link. Sign in separately as an authorized administrator. Check that another account is denied. OpenContact checks access at sign-in and on the first API request after each five-minute interval. Directory changes may take time to propagate.
5. Open **Settings → Jamf Pro** to continue. To prepare a test book, choose **Address books → Create address book**, select your dedicated source group, preview contacts and save. Correct source data in Entra.

If verification expires or consent is still propagating, reconnect. If the setup session expires, redeem a fresh link. The older role-based registration flow remains available for existing registrations, deployments with `ENTRA_SETUP_CLIENT_ID` and host recovery. After activation, `docker compose exec app node server/setup.js --recover` issues a separate repair link that invalidates sessions when redeemed. Recovery requires verified Microsoft sign-in and does not open the console. Plan to replace the one-year signing credential before expiry.

## 4. Connect Jamf Pro

Sign in as an OpenContact administrator, then open **Settings → Jamf Pro**. A first-run setup session cannot connect Jamf. Choose one of the following methods.

### Automatic setup

1. Select **Connect to Jamf Pro**. Enter the full tenant URL, for example `https://example.jamfcloud.com`. Check the hostname carefully. If the host specifies `JAMF_ORIGIN`, automatic setup requires that origin.
2. Use a temporary Jamf Pro account allowed to authenticate to the API with **Create API Roles** and **Create API Integrations**. The [Jamf Pro API does not support SSO](https://developer.jamf.com/jamf-pro/docs/jamf-pro-api-overview). Use the Jamf account’s own password. The OpenContact server receives the account credentials over HTTPS, exchanges them for a short-lived token and requests token invalidation after provisioning. It does not persist the setup password or token. Use manual setup if policy prevents sending account credentials through the proxy or application.
3. To diagnose a login before creating anything, select **Check API access**. OpenContact requests a token, reads [the current authorization details](https://developer.jamf.com/jamf-pro/reference/get_v1-auth) and requests token invalidation. The check creates no Jamf roles or clients. Sign-in alone does not prove that the user can create either object. In **Settings → System → User accounts & groups**, check the standard account or its group. For a dedicated setup user without Sites, choose **Full Access** for the access level and **Custom** for the privilege set. In **Privileges**, verify **Create** for **API Roles** and **API Integrations**. See [Jamf’s privilege requirements](https://developer.jamf.com/jamf-pro/docs/privileges-and-deprecations). Re-enter the password after testing.
4. Review **View exact permissions** and select **Sign in, create client and test**. OpenContact creates a dedicated [API role and enabled client](https://developer.jamf.com/jamf-pro/docs/client-credentials) with the name shown. You do not have to create either object manually. When the setup account has **Read API Roles**, OpenContact checks the [tenant’s privilege names](https://developer.jamf.com/jamf-pro/reference/get_v1-api-role-privileges) and reuses an existing role only if the name and exact permissions match. With **Read API Integrations**, it also detects an existing client and stops before changing anything. These read privileges are optional. The client gets five-minute access tokens and the privileges below. The server encrypts the generated credentials, then uses the new client to read mobile device groups, the first group's membership if available, and the profile inventory. These checks make no device changes.
5. After **Connected**, disable the temporary account if it was created for this task. If the test fails after credentials are stored, fix the permissions in Jamf and use **Retry connection test**. The saved client remains inactive in OpenContact until those checks pass. If provisioning stops earlier, inspect **API Roles and Clients** in Jamf for the displayed name. A role or client might already exist. The wizard never automatically deletes existing Jamf objects or rotates their secrets.

### Existing client or SSO-only setup

Sign in to Jamf Pro and open **Settings → System → API Roles and Clients**. Use a dedicated role and enabled API client. In OpenContact, select **Use an existing API client** and supply the tenant URL, client ID and client secret. This path skips account login and provisioning.

### Runtime privileges

[Jamf’s privilege mapping](https://developer.jamf.com/jamf-pro/docs/classic-api-minimum-required-privileges-and-endpoint-mapping) lists the corresponding endpoints.

| Object | Privileges |
|---|---|
| Smart Mobile Device Groups and Static Mobile Device Groups | Read |
| Mobile Devices | Read |
| iOS Configuration Profiles | Read, Create and Delete |

Profile creation and deletion are tenant-level privileges. OpenContact does not request profile updates, device wipes or API client administration for the runtime role. Verify writes only with an explicitly confirmed pilot deployment.

For an existing client, **Test and save connection** checks group reads and a sample membership when available. Choose **Check Jamf permissions** to also test profile inventory. Use **Replace API credentials** to rotate a client for the same tenant. The previous connection survives a failed replacement test. If you replace a client, retire the old client in Jamf after verifying the switch.

## 5. Deploy and verify one device

1. In **Assignments**, create a draft for the Pilot book and Jamf test group. Verify the group and Jamf ID of the one device. Saving a draft makes no profile changes.
2. Review how this tenant handles managed profile encryption. The app sends a unique account password to Jamf over HTTPS inside the configuration payload. It cannot verify or enforce Jamf’s subsequent encryption of the installed payload. [Apple specifies encrypted profiles for this field](https://developer.apple.com/documentation/devicemanagement/carddav). Confirm the delivery policy with your MDM administrator before continuing. Treat exported profiles as secrets.
3. Choose **Deploy**, select the specific phone by name and Jamf ID and review the impact. Confirm the pilot only. The separate entire-group option also enrolls future group members. The worker runs every ten seconds. Reload **Devices** to check the request. If an error appears, check the exact profile name and scope in Jamf before retrying.
4. Verify that Jamf has one new automatically installed profile scoped only to the selected device. Confirm the control device received nothing. Verify that Apple Contacts shows one OpenContact list, including work and mobile numbers. Check **Last read** separately from reported installation. Inventory can lag. A successful request alone cannot establish what is displayed on the phone.
5. Change one test number in Entra. Use **Refresh directory** and wait for the phone’s next fetch. Confirm that the existing card changes without duplication. Add a second source group containing the same person and inspect the preview. Test a held removal using a one-person loss from a five-person book. Verify the review under **Operations** before approving it.
6. Test **Devices → Revoke access**. New server reads must stop immediately. Check profile removal in Jamf and on the device. Disconnecting the phone first demonstrates why cached or copied contacts can remain. After cleanup, explicit reauthorization issues a fresh credential if an assignment still applies. Disabling an employee in Entra alone does not revoke their device.
7. Repeat on the iPad and a shared phone. Verify that removing one of two overlapping assignments preserves contacts that the remaining assignment grants.

## Roll back

Use **Change or pause → Pause deployment** for each live assignment. Verify cleanup in Jamf before deleting drafts or disabling the API client. Revoke a lost phone separately to preserve its block. If Jamf is unavailable, leave the worker running to retry. Inspect any profile flagged for ownership mismatch manually. OpenContact will not delete a profile that fails ownership checks. After removing all managed profiles you may stop the stack with `docker compose down`. Keep the database volume and keys. Disable the Jamf client and remove the Entra application only if retiring the installation.
