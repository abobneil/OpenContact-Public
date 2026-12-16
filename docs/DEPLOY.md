# OpenContact 0.6.1 production installation

Use a fresh Linux x86-64 host with Docker Engine 28 or newer, Compose v2 with `--wait`, OpenSSL, tar and sha256sum. The package contains both OpenContact and PostgreSQL 17.12. No registry account or source build is needed. Use one app replica. Choose a new hostname and a dedicated production registration. Use a small pilot group to verify your deployment.

## 1. Verify and start

Compare the SHA-256 digest of the downloaded bundle against the digest supplied by its builder through a trusted channel. Checksums inside a bundle detect damage and do not authenticate the publisher.

```sh
sha256sum -c opencontact-0.6.1-production-linux-amd64.tar.gz.sha256
tar -xzf opencontact-0.6.1-production-linux-amd64.tar.gz
cd opencontact-0.6.1
sh install.sh
```

The installer asks for the public hostname, Entra **directory (tenant) ID** and exact Jamf Cloud URL. It generates an application key and two independent database passwords in a private `.env`, loads both local images, starts the stack and checks local discovery and authentication. Run it in a private administrator directory. Keep the resulting `.env` backed up separately in a secret manager. Avoid sharing Compose configuration output, Docker inspection output or logs containing credentials. Do not regenerate the key for an existing database.

The Compose project is named `opencontact-production`. Avoid an existing project or volume with that name. To change the default port, set `HOST_PORT` in `.env` and rerun the installer. It preserves existing settings. For manual deployment use `docker image load -i` on each file in `images/`, then `docker compose up -d --wait` with the same configuration.

### Enable registry updates

The offline installer uses local images. Follow the [one-time switch](UPDATES.md#first-switch-from-the-offline-installer) to enable pulls from GitHub Container Registry. Keep the original private configuration and volume.

## 2. Route HTTPS

Use your organization's maintained Cloudflare Tunnel or reverse proxy on the same host. Publish the entire selected HTTPS hostname to `http://127.0.0.1:3000`. Inside another container, loopback refers to that container. For an existing containerized connector, attach only to `opencontact-production_default` and route to `http://app:3000`. Keep the database network private. Never open port 5432 or the HTTP origin to the internet. See [Docker port publishing](https://docs.docker.com/engine/network/port-publishing/).

The ingress must preserve Authorization, Depth, XML bodies and DAV methods. Set the rightmost forwarded IP from a trusted connection. Bypass caching, exclude query strings, cookies and authorization headers from logs and require HTTPS. Browser-only challenges cannot protect `/.well-known/carddav`, `/dav` or `/dav/*` because iOS needs the device authentication challenge. Keep the console protected by Entra. A separate access policy must permit the Microsoft callback and account for the public health check. See the [pilot routing guidance](pilot.md#2-route-the-tunnel). Use the commands here for this bundle.

```sh
docker compose exec -T app node scripts/check-tunnel.js
docker compose exec -T app node server/setup.js
```

The second command prints a private single-use link valid for 15 minutes. Open it only on a trusted administrator workstation. The setup session lasts 30 minutes.

## 3. Connect and validate

Use the wizard and [Entra registration instructions](pilot.md#3-connect-microsoft-entra-id) to create a dedicated single-tenant Web application with this server's certificate and exact HTTPS callback. Use interactive Microsoft sign-in, approve the directory reads and select an admin user or security group. Sign in again, then connect Jamf in Settings. Review the temporary setup account's permissions and remove them when finished. Confirm a non-admin is refused. Validate a single supervised test device, refresh a contact, revoke it, check profile withdrawal and inspect unrelated profiles before deploying a group. Keep test and production assignments separate.

## 4. Operate and recover

- Apply host updates and monitor disk, tunnel, health, sync failures and certificate expiry. Configure SMTP if needed using [operations](operations.md). [Rotate the Entra certificate](operations.md#rotate-the-entra-signing-certificate) before the one-year expiry. A recovery link from `docker compose exec -T app node server/setup.js --recover` is privileged and invalidates existing sessions on redemption.
- Encrypt the host volume and backups. The database contains contact records and device inventory. Use a host backup agent to encrypt and store the output of `docker compose exec -T db pg_dump -U opencontact -d opencontact --no-owner --no-acl -Fc` off-host. Check both the dump process and backup job exit statuses. Test a restore before rollout. Backup and Cloudflare sidecars are external to the offline package.
- For a restore drill use a separate isolated Docker host with no tunnel or integration egress. Retain the original application key and use a fresh database volume. Start only `docker compose up -d --wait db`, restore with `docker compose exec -T db pg_restore --exit-on-error -xO -U opencontact -d opencontact < trusted.dump`, then run `docker compose exec -T db psql -v ON_ERROR_STOP=1 -U opencontact -d opencontact < scripts/quarantine.sql` before starting the application. This clears sessions and device credentials and pauses assignments. Reconcile profiles and revocations against Jamf separately.
- For upgrades preserve the project name, volume and secrets. Take a tested backup first. Stop with `docker compose down` and retain the volume. Never add `-v` on production. Roll back with the prior images, matching configuration and a compatible backup.
- Read [the security guidance](../SECURITY.md) before rollout. The corresponding AGPL source is available at `/source.tar.gz` on the running server.
