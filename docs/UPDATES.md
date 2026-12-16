# Updating OpenContact

Run these commands on the Docker host in the directory containing the active deployment's private `.env` and `compose.yaml`. Use one application replica. Keep the same Compose project name, database volume, hostname, application key and database passwords. **Never run `docker compose down -v` or remove the database volume.** Store the complete `.env` in a secret manager and keep a tested off-host database backup.

## Web updates

On a Linux x86-64 host with systemd, Docker Engine, Compose v2, Python 3 and sudo, you can enable **Settings → Software updates**. Use one registry-based deployment per host. Existing 0.4.0 deployments with a Compose-managed Cloudflare connector and production image override are supported. The connector stays in place. Source builds, offline-only installations and rootless Docker should use the manual instructions below.

### Enable once on the host

Use the account that manages Docker, in the directory from which you normally run `docker compose ps`. Check both containers are healthy. Keep a tested off-host backup of the database, deployment files, original application key and connector credentials. Allow disk space for the new images and a complete database snapshot. Schedule a short maintenance window.

If web updates are already enabled, skip to [Install a release](#install-a-release). Otherwise, the installer upgrades **0.4.0, 0.5.0, 0.6.0 or 0.6.1 to 0.6.2** or enables the service on **0.6.2**. Run each command only if the previous one succeeds. The installer invokes sudo to install and enable a systemd unit. Run Python as your normal Docker user.

```sh
curl -fsSL 'https://github.com/abobneil/OpenContact-Public/releases/download/v0.6.2/web-updates.py?download=1' -o web-updates.py
echo 'e473de1b779ffa65946073711dce9b28fb0012bb14632a4cb3bff0ae40d5dfa2  web-updates.py' | sha256sum -c -
python3 -I web-updates.py install
docker compose ps
docker compose exec -T app node scripts/check-tunnel.js
```

The installer preserves the active Compose project, checks credentials and volume names against the running containers, saves a private copy of the original environment under `~/.local/state/opencontact-updater/` and appends `compose.web-updates.yaml` to the Compose files in `.env`. It replaces only the app and database images. Keep that directory and the managed override private. Keep the deployment at its current path. A fresh installation using the offline bundle must first switch to the registry Compose file.

### Install a release

1. Sign in as an administrator and open **Settings → Software updates → Check for updates**. Check release notes and your off-host backup.
2. Choose **Install** for the displayed version and **Confirm update**. All admins with access to the console can initiate updates once this feature is enabled.
3. Leave the page open. The service checks the latest stable release again, pulls the published images by digest and verifies the image metadata. Application and database restarts briefly interrupt the console and contact sync. OpenContact creates an encrypted backup before migration. The host service continues if you close the tab.
4. Verify the running version in Settings, integrations and a pilot device. Future web updates replace the managed image pins. They do not run git pull, change the proxy or download new host programs. Follow the release notes for changes that require a newer host service or a manual migration.

### Security and recovery

The web container has a read-only mount of a directory containing a Unix socket. The host service runs as the Docker operator, which has extensive host privileges. It accepts only status and install requests from the app UID. It accepts no commands, URLs or Compose settings from the browser. GitHub release metadata is the trust source for both image digests. Protect release publishing access. Requests are recorded in Activity and outcomes in the system journal. There is no automatic unattended installation.

If a check fails, keep the volumes and inspect the current state before retrying.

```sh
systemctl status opencontact-updater
sudo journalctl -u opencontact-updater -n 40 --no-pager
docker compose ps -a
docker compose logs --tail=50 app
```

A failed download leaves the existing containers running. If startup or migration fails, host intervention may be required. The service retains the prior override in `~/.local/state/opencontact-updater/previous.yaml`. Never point an older release at an upgraded database. Follow [recovery](#recover-the-prior-release) using a matching backup and configuration. If initial setup fails before cutover, verify the original stack and `.env` are intact before archiving the installer state and removing the inactive unit. Keep logs and environment files private.

To disable web installation once an update has completed, run `sudo systemctl disable --now opencontact-updater`. The installed images remain pinned. Re-enable with `sudo systemctl enable --now opencontact-updater`. Set `OC_UPDATE_CHECK=0` in `.env` and recreate the app to disable the GitHub checks as well.

## First switch from the offline installer

This is for the standard Linux x86-64 production bundle with an existing reverse proxy or tunnel. An offline installation loads local images and disables pulls. For the standard 0.3.0 installer, run the following once in the original installation directory. For a later offline bundle, use the included `compose.registry.yaml` in place of downloading it.

```sh
docker compose ps
docker volume inspect opencontact-production_db --format '{{.Name}}'
curl -fL https://github.com/abobneil/OpenContact-Public/releases/latest/download/compose.registry.yaml -o compose.registry.yaml
docker compose -f compose.registry.yaml config -q
docker compose -f compose.registry.yaml pull
```

If any check or pull fails, stop here. The current stack is unchanged. Verify the running project is `opencontact-production` and the named volume is the one mounted by its database. If you overrode the project name, keep using the original `-p` value throughout and check its volume instead. Merge any local Compose customizations before continuing. Then switch the file once.

```sh
cp -n compose.yaml compose.offline.yaml
cp compose.registry.yaml compose.yaml
docker compose up -d --wait --wait-timeout 300
```

Keep the old installer and images for recovery. There is no need to run the installer again, generate a setup link or reconnect the integrations.

## Routine registry updates

Read the [release notes](https://github.com/abobneil/OpenContact-Public/releases/latest), schedule brief downtime, confirm free space for a complete database dump and verify your off-host backup. Record the currently running version. Run each command only after the previous one succeeds.

```sh
docker compose pull
docker compose up -d --wait --wait-timeout 300
docker compose ps
docker compose exec -T app node scripts/check-tunnel.js
```

Check **Operations** for the expected books and devices. The default tags follow stable releases (`latest` and `postgres-17`). Compose can also refresh `latest` on `up`. To control precisely when versions change, put both `OPENCONTACT_VERSION=0.6.2` and `OPENCONTACT_DB_TAG=postgres-17-0.6.2` in `.env` and change them together for the next release. Plain stop/start reuses the installed containers.

The server checks GitHub's public releases API at startup and, when the admin console is used, at most daily per process. GitHub sees the server's network address. The check sends no configuration, contacts or tenant identifiers. A newer stable release appears in **Operations**. Checks never install software or block startup. Set `OC_UPDATE_CHECK=0` in `.env` and recreate the app to disable them.

### Source builds and offline hosts

For source builds, keep the original checkout, Compose overrides, connector state and project name. Fetch the signed-off release from the public repository with `git fetch --tags origin`, check out the desired tag, review local changes and run `docker compose up -d --build --wait`. Keep local backup and tunnel services configured. The standalone registry file covers only the app and database.

For an offline update, verify and extract the new production archive separately. Copy the existing private `.env` securely into the new directory with mode 600. Confirm the same project name, stop the old app, then run `sh install.sh` from the new directory. Do not run two deployments against one database.

## What the upgrade does

On a populated PostgreSQL database the app takes an encrypted, compressed snapshot before applying a new release, including the first update from 0.3.0. A fresh database and ordinary restarts skip this step. Migration checksums and release versions are recorded in PostgreSQL. Changes run in one transaction under an advisory lock. A failed backup or migration blocks startup. Review `docker compose logs --tail=60 app` privately before retrying. A slow backup can exceed Compose's wait timeout. Inspect the running container before restarting it.

Snapshots live in the separate `upgrade_backups` volume, encrypted with a key derived from `APP_KEY`. They remain until you remove them. Monitor disk usage and archive or retire older copies according to your retention policy. These local snapshots do not protect against loss of the host. Keep scheduled off-host backups and the original key separately.

## Recover the prior release

1. Stop the app with `docker compose stop app`. Keep the original volumes and a backup of current data. Restoration discards changes since the snapshot. Record any device changes that need reconciliation.
2. Use the **upgrading image** to list snapshots, then export the matching file in a private directory on encrypted storage. A filename beginning with `before-0.6.2-` contains the database from **before** 0.6.2. Select the correct timestamp if there were repeated attempts. Use the original key. Check every exit status and discard any partial output.

```sh
docker compose run --pull never --rm --no-deps -T app node server/backup.js list
umask 077
snapshot='REPLACE_WITH_EXACT_FILENAME.ocb'
docker compose run --pull never --rm --no-deps -T app node server/backup.js export "$snapshot" > recovery.partial &&
  docker compose exec -T db pg_restore --list < recovery.partial >/dev/null &&
  mv recovery.partial recovery.dump
```

3. Use a separate isolated Docker host with the **previous** Compose file, images and matching private `.env`. Keep ingress and integration traffic blocked. For 0.3.0, load both original images with `docker image load -i` for each archive and use the saved offline Compose file as `compose.yaml`. For registry releases, pin both previous tags. Verify the destination database volume is new and empty. Start only PostgreSQL and restore the verified dump.

```sh
docker compose up -d --wait db
docker compose exec -T db pg_restore --exit-on-error -xO -U opencontact -d opencontact < recovery.dump
docker compose exec -T db psql -U opencontact -d opencontact -c 'SELECT count(*) FROM books'
```

4. Validate restored records. For a drill, run the quarantine procedure in the [deployment guide](DEPLOY.md) before starting the app. For production recovery, invalidate restored sessions, reconcile device access and credential revocations with Jamf, then start only the recovered stack and restore routing. Never let two instances manage the same devices. Securely remove plaintext exports when finished. Avoid pointing an older image at a migrated database.
