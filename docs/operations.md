# Running OpenContact

Run one app replica per installation. Keep the PostgreSQL volume and a separate secure copy of the application key. Integration credentials are encrypted using that key. Directory contents, device names, assignments and audit events are readable to database administrators. Restrict access to the Docker host and backup repository. Rebuild the application after source changes.

## Sync and withdrawal

The app refreshes Entra every 15 minutes and on demand. It keeps the last published data on incomplete reads. A proposed removal of 20% or more, 50 people or the entire nonempty book pauses publication. Held books skip background refresh until review. Approving a proposal rechecks the roster. If it changed, the app evaluates the newer data against the guard again. Rejecting does not modify Entra, so a later refresh can propose the same change.

Live Jamf assignments refresh every five minutes. Pilot rules follow the chosen device only while it belongs to the target group. A confirmed exit withdraws that path, and losing the final grant disables credentials and queues profile removal. During an outage, existing grants remain valid for up to 24 hours from their last confirmation. Stale grants stop serving data even if the scheduler stalls. A fresh confirmation can restore them. Explicit revocation persists across future group membership. Leave the server available until Jamf cleanup has completed.

The worker checks profile scope before enabling reads. It reconciles ambiguous requests before retrying and polls installation inventory separately. Use **Devices** to retry a failed operation, rotate a device credential or revoke a phone. Use **Activity** to see the last 80 recorded actions. Inspect the profile directly in Jamf if there is an ownership or scope warning. Never paste a profile, credential, registration link or raw directory response into a bug report.

## Check connections in Settings

- **Microsoft Entra ID → Check Graph** tests directory reads. Expand **App registration** to inspect the application and administrator IDs. Use **Guided setup** or **Enter IDs manually** only when replacing the registration. For routine certificate renewal, use **Rotate certificate**.
- **Jamf Pro → Check Jamf permissions** tests inventory access. These checks do not deploy profiles. Verify creation and removal during a pilot.
- **CardDAV endpoint → Copy URL** copies the public address. Expand **Test from the Docker host** for the endpoint check command.
- **Alert delivery** shows whether email is configured. When SMTP is available, choose **Send test email** to test relay acceptance.

## Rotate the Entra signing certificate

Rotate while the current certificate still works. The signing certificate authenticates OpenContact to Microsoft. It is separate from the HTTPS certificate and Jamf device profiles. Use the existing app registration so the client ID, consent, administrator assignment and directory sources stay in place.

1. Open **Settings → Microsoft Entra ID** as an OpenContact administrator. Compare the active thumbprint with **App registrations → OpenContact → Certificates & secrets → Certificates** in Entra. Choose **Rotate certificate**. OpenContact generates a one-year replacement and stores its private key encrypted in the database. Normal operations still use the active key.
2. Choose **Add to Entra**. If prompted, copy **Object ID** from the app registration's **Overview**. Check the application (client) ID matches the one shown in OpenContact. The enterprise application has a different object ID.
3. Confirm the new thumbprint appears alongside the old one. Choose **Verify and sign in** using the same OpenContact administrator. The server tests directory access and completes a new Microsoft sign-in with the replacement before activating it. If Entra rejects the replacement credentials, OpenContact retries verification twice. If verification still fails, leave both certificates in place, check the message and retry **Verify and sign in** after a few minutes. Verification never uploads or removes certificates.
4. Check a directory refresh and take a fresh encrypted backup. Earlier backups may rely on the old key. Choose **Remove previous certificate from Entra** and confirm the previous thumbprint. If OpenContact cannot identify the old certificate ID or removal fails, delete only the previous thumbprint in Entra, verify the active one remains, then choose **Finish manually → Confirm manual removal**.

Microsoft Graph supports [adding](https://learn.microsoft.com/en-us/graph/api/application-addkey?view=graph-rest-1.0) and [removing](https://learn.microsoft.com/en-us/graph/api/application-removekey?view=graph-rest-1.0) an app's own keys using a valid signing certificate. No additional Graph permissions are needed for these actions. If the tenant limits registration access, use **Upload manually in Entra**. Download the public `.cer` and ask an authorized app owner or administrator to upload it to the same registration. If an upload times out, compare thumbprints before uploading again.

You can resume from Settings after a restart. **Cancel rotation** discards the staged private key. If the replacement is already in Entra, remove that unused replacement by thumbprint. If the active key has expired or been deleted and sign-in is blocked, use the [host recovery procedure](pilot.md#3-connect-microsoft-entra-id). Redeeming a recovery link invalidates existing sessions.

## Alerts

Set `SMTP_HOST`, `SMTP_PORT`, `SMTP_FROM` and `SMTP_TO` in the private environment file. Use comma-separated recipient addresses. Provide `SMTP_USER` and `SMTP_PASSWORD` for an authenticated relay. Port 465 uses implicit TLS. Other ports require STARTTLS. Recreate the application with `docker compose up -d`, then select **Settings → Send test email**. Relay acceptance does not guarantee inbox delivery.

Checks run every minute. The console shows held imports, integration failures, expiring Entra registration, failed profile jobs and suspended grants. The app sends one email per incident category until it clears and retries failed delivery after 15 minutes. Without a relay, incidents remain visible in the console. Monitor the host, tunnel, storage, backup health and SMTP independently.

## Encrypted off-host backups

The following profile is available when building from source. For the two-image offline package, follow the host backup instructions in [the production guide](DEPLOY.md).

The optional backup service runs a PostgreSQL custom-format dump into an encrypted restic repository at startup and every 24 hours. Each run verifies repository metadata and a sample of stored data. Errors retry in one hour. Use a dedicated off-host S3-compatible repository. Choose your retention and object-protection policy at the storage provider. The service does not prune snapshots automatically.

1. Add `RESTIC_REPOSITORY`, `RESTIC_PASSWORD`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` and, if required, `AWS_DEFAULT_REGION` to the private environment. See the environment example. Store recovery material separately from the backup. Losing either the restic password or the matching application key affects recovery.
2. Set `COMPOSE_PROFILES=tunnel,backup` for the bundled tunnel or `COMPOSE_PROFILES=backup` for an external connector. Initialize only an empty repository. Skip that command when connecting to an existing repository.

   ```sh
   docker compose build backup
   docker compose run --rm backup init
   docker compose up -d
   docker compose run --rm backup snapshots
   ```

3. Check `docker compose logs backup` for the first snapshot and integrity check. Run `docker compose run --rm backup once` before upgrades. The backup contains the database, including encrypted integration records. Keep the application key, private settings and matching release independently.

## Restore drill

Use a separate, isolated checkout and an empty database volume with a unique Compose project name. Keep the app, scheduler and tunnel stopped. Use the same application key. Ensure the live installation cannot be reached from this drill. Choose an explicit snapshot ID. The following commands assume a Bash shell in the new checkout with the backup profile enabled.

```sh
set -euo pipefail
export COMPOSE_PROJECT_NAME=opencontact-drill
docker compose up -d --wait db
docker compose run --rm -T backup export SNAPSHOT_ID |
  docker compose exec -T db pg_restore --exit-on-error -xO -U opencontact -d opencontact
docker compose exec -T db psql -v ON_ERROR_STOP=1 -U opencontact -d opencontact < scripts/quarantine.sql
```

Quarantine invalidates sessions and device credentials, blocks restored devices and returns assignments to draft state. It never contacts Jamf. Compare access with current Jamf membership, changes since the snapshot and all revocations. Manually reconcile obsolete managed profiles in Jamf before reconnecting a recovered instance. Validate both integrations and authorize one test device before any broader restoration. Never run the quarantine script on a live database.
