<p align="center"><img src="assets/icon.svg" alt="" width="72" height="72"></p>

# OpenContact

Give supervised iPhones and iPads a shared company directory in **Apple Contacts**. OpenContact reads selected Microsoft Entra groups and uses Jamf Pro to deliver a read-only CardDAV account to each assigned device. Users can search the directory without installing another app or signing in on a shared phone.

**[Download OpenContact](https://github.com/abobneil/OpenContact-Public/releases/latest)** · [Installation guide](docs/DEPLOY.md) · [First device walkthrough](docs/pilot.md) · [Operations](docs/operations.md) · [Security](SECURITY.md)

## How it works

1. **Choose the contacts.** Build an address book from one or more Entra groups. Preview the directory before publishing. OpenContact includes enabled, direct member accounts and combines duplicate entries by identity.
2. **Choose the devices.** Match the book to a Jamf mobile device group. Save a draft, preview membership and deploy to one device before enabling delivery to the entire group.
3. **Verify delivery.** The Devices page shows Jamf installation status and the last CardDAV read separately. Revoke a device or rotate its credential without changing other devices.

OpenContact refreshes Entra every 15 minutes and checks live Jamf group membership every five minutes. Large removals wait for administrator review. Edit contact details in Entra. Each device sees one combined list for its assigned books.

## Before you start

- A Linux host with Docker Engine and Docker Compose v2, persistent storage and a stable HTTPS hostname. Use an existing reverse proxy or Cloudflare Tunnel.
- Microsoft Entra public cloud, permission to register a single-tenant Web application and an administrator who can approve Microsoft Graph application permissions.
- Jamf Cloud, a supervised organization-owned iPhone or iPad, and a dedicated test group. The setup guide covers standard tenants without Jamf Sites.

OpenContact is free and self-hosted. You supply the infrastructure and Microsoft and Jamf subscriptions. Anyone using a shared device can see its assigned contacts.

## Install

| Deployment | Start here |
| --- | --- |
| Linux x86-64 with registry access | Use [Docker Compose with prebuilt images](#docker-compose-with-prebuilt-images) for routine updates. |
| Linux x86-64 with an existing HTTPS route | Download the production archive and its checksum from [Releases](https://github.com/abobneil/OpenContact-Public/releases/latest). Follow the [offline installer guide](docs/DEPLOY.md). Both Docker images are included. |
| Linux x86-64 or ARM64 building from source | Use the commands below. This option also supports creating a Cloudflare Tunnel and running scheduled encrypted backups. |

### Docker Compose with prebuilt images

Already running OpenContact? **[Switch the offline installer once](docs/UPDATES.md#first-switch-from-the-offline-installer)** in the original installation directory. Keep your private `.env` and database volume.

For a **fresh install**, download the [production archive and checksum](https://github.com/abobneil/OpenContact-Public/releases/latest). [Verify and install](docs/DEPLOY.md#1-verify-and-start) the bundle, then enable registry updates in the extracted directory. The installer includes both images so initial setup also works offline. To install directly from the registry instead, run the following in a new, private directory with Git, Docker Compose v2 and OpenSSL.

```sh
git clone --branch v0.6.3 --depth 1 https://github.com/abobneil/OpenContact-Public.git opencontact
cd opencontact
sh scripts/init.sh
cp compose.registry.yaml compose.yaml
```

Set `ENTRA_TENANT_ID` to your directory GUID and `JAMF_ORIGIN` to your exact Jamf HTTPS origin in `.env`. Use an existing HTTPS route to `http://127.0.0.1:3000`. Run the commands below, then [connect Microsoft Entra](#connect-microsoft-entra).

## Update from the admin console

Enable the [host update service](docs/UPDATES.md#web-updates) once on your Linux x86-64 Docker host. Then open **Settings → Software updates** to check for a stable release, review it and confirm installation. The app and database briefly restart. Keep a current off-host backup.

### Update with Docker Compose

With the registry Compose file in place, back up your settings and database, read the release notes, then run these commands in order.

```sh
docker compose pull
docker compose up -d --wait
```

The app image is `ghcr.io/abobneil/opencontact:latest`. **Operations** announces newer stable releases. Updates keep your named volumes and take an encrypted snapshot before migrating an existing PostgreSQL database. Back up `APP_KEY` separately. See [version pinning, upgrade checks and rollback](docs/UPDATES.md).

### Build with Docker Compose

Install Git, Bash, OpenSSL, curl, Python 3 and flock. Clone the release and choose an unused hostname.

```sh
git clone --branch v0.6.3 --depth 1 https://github.com/abobneil/OpenContact-Public.git opencontact
cd opencontact
sh scripts/init.sh
docker compose up -d --build --wait
```

For automatic Cloudflare setup, use `sh scripts/init.sh --cloudflare` in place of the initialization command above. Sign in and select the zone containing your hostname. For an existing proxy on the host, route the full hostname to `http://127.0.0.1:3000`. Review [HTTPS and CardDAV routing](docs/pilot.md#2-route-the-tunnel) before continuing.

Keep the generated `.env` private. Back up the application key separately from your database. To restrict the installation to a specific tenant and Jamf URL, set `ENTRA_TENANT_ID` and `JAMF_ORIGIN` in `.env` before starting the stack.

### Connect Microsoft Entra

Once HTTPS is available, check the public route and generate a one-time setup link on the host.

```sh
docker compose exec -T app node scripts/check-tunnel.js
docker compose exec -T app node server/setup.js
```

Open the link privately within 15 minutes. Follow the [Entra registration guide](docs/pilot.md#3-connect-microsoft-entra-id) to register this server’s callback and public certificate. Request the Microsoft Graph **application** permissions `User.Read.All` and `GroupMember.Read.All`. These permissions allow tenant-wide reads.

In the Microsoft Graph app manifest, edit the existing property to read `"groupMembershipClaims": "DirectoryRole"`. Keep the quotation marks and the comma before the next property.

Choose **Connect with Microsoft**, approve consent and select an enabled administrator or security group. Completing setup signs you out. Sign back in as an authorized administrator to connect Jamf Pro.

## Rotate the Microsoft Entra certificate

Before the current certificate expires, open **Settings → Microsoft Entra ID → Rotate certificate**. Follow the [rotation guide](docs/operations.md#rotate-the-entra-signing-certificate) to add the new certificate to the existing app registration, test sign-in and retire the old certificate safely.

## Connect Jamf Pro with least privilege

Open **Settings → Jamf Pro** in OpenContact. Choose automatic setup to let OpenContact create a dedicated API client, or [use an existing client](#use-an-existing-api-client) to keep Jamf user credentials out of OpenContact.

### Automatic setup

1. In Jamf Pro, go to **Settings → System → User accounts and groups → New → Create Standard Account**. Give the temporary account a unique password. [Jamf API sign-in](https://developer.jamf.com/jamf-pro/docs/jamf-pro-api-overview) requires a Jamf password. Keep SSO credentials out of this form.
2. For a tenant without Sites, set **Access Level** to **Full Access** and **Privilege Set** to **Custom**. Under **Privileges**, check only the **Create** column for these two rows. Leave all other boxes unchecked.

   | Jamf Pro object | [Required privilege](https://developer.jamf.com/jamf-pro/docs/privileges-and-deprecations) |
   | --- | --- |
   | API Roles | Create API Roles |
   | API Integrations | Create API Integrations |

3. In OpenContact, select **Connect to Jamf Pro** and enter your direct Jamf Cloud URL and temporary credentials. **Check API access** tests sign-in and privileges without creating anything. Re-enter the password after this check.
4. Review **View exact permissions**, then select **Sign in, create client and test**. When the status shows **Connected**, **disable the temporary Jamf account**. Keep the new API client enabled. OpenContact encrypts the client credentials and does not save the setup password.

### Ongoing API client privileges

Automatic setup assigns these six privileges to the dedicated client. Use the same permissions for a manually created role.

| Jamf Pro object | Grant only |
| --- | --- |
| Smart Mobile Device Groups | Read |
| Static Mobile Device Groups | Read |
| Mobile Devices | Read |
| iOS Configuration Profiles (also called Mobile Device Configuration Profiles) | Read, Create, Delete |

In a tenant without Sites, profile creation and deletion apply tenant-wide. OpenContact checks profile ownership and device scope before removal. Leave profile **Update**, device wipe commands and API role or client administration disabled. See [Jamf’s device and profile privilege mapping](https://developer.jamf.com/jamf-pro/docs/classic-api-minimum-required-privileges-and-endpoint-mapping).

### Use an existing API client

To skip the temporary user entirely, create a dedicated role with the six privileges above in **Jamf Pro → Settings → System → API Roles and Clients**. Assign only that role to an enabled client and generate its secret. In OpenContact, select **Use an existing API client**, enter the tenant URL, client ID and secret, then select **Test and save connection**. Run **Check Jamf permissions** to verify profile inventory access too.

Connection tests only read inventory. Follow the [pilot checklist](docs/pilot.md#5-deploy-and-verify-one-device) to verify profile deployment and withdrawal on one supervised device before expanding to a group. For setup retries, see the [Jamf connection guide](docs/pilot.md#4-connect-jamf-pro).

## Run and maintain OpenContact

- [Deployment and rollback](docs/pilot.md#5-deploy-and-verify-one-device) covers profile encryption, pilot assignments, verification and revocation.
- [Operations and recovery](docs/operations.md) covers monitoring, email alerts, publication holds, backups and restore drills.
- [Security](SECURITY.md) describes the access model, data storage and how to report a vulnerability.

For support, [open an issue](https://github.com/abobneil/OpenContact-Public/issues) with the version, expected behavior and steps to reproduce using sample data. Remove credentials, tenant identifiers and contact details before posting.

## License

OpenContact is distributed under the [GNU Affero General Public License v3.0](LICENSE). Each installation includes a **Source code** link for the version it runs.
