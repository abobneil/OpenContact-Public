# Security

## Report a vulnerability

Use [GitHub private vulnerability reporting](https://github.com/abobneil/OpenContact-Public/security/advisories/new). Include the affected version, deployment method, impact and a minimal example with synthetic data. Keep security reports out of public issues. Remove identity tokens, setup links, device identifiers, configuration profiles, credentials and directory records from attachments.

## Protect your installation

- **Host access.** Restrict Docker access and protect `.env`. Anyone with the application key and database can recover integration credentials. The host can generate privileged setup and recovery links.
- **Data storage.** The server stores directory snapshots, group membership, device details and audit events in PostgreSQL. Encrypt the host volume and backups. Store recovery keys separately and test restores on an isolated host.
- **Network.** Keep PostgreSQL private and expose only the HTTPS endpoint through a trusted proxy. Set the rightmost forwarded address from the actual connection. Disable caching and redact query strings, authorization headers and cookies in logs. Native CardDAV clients need to reach device authentication without an interactive challenge.
- **Identity.** The selected Entra administrator or security group controls the console. Access is rechecked on admin API use at five-minute intervals. Rotate the server signing credential before its one-year expiration. Treat registration helpers as privileged scripts and review them before running.
- **Jamf.** The temporary setup user can create roles and clients. Disable it after connecting, or use an existing dedicated client. Jamf profile creation and deletion apply across a tenant without Sites. OpenContact verifies ownership and single-device scope before removing a profile. Inspect any mismatch manually.
- **Shared devices.** Each installed profile contains a device-specific credential. Verify profile encryption and restrict profile exports. Revoke lost devices immediately and confirm removal in Jamf. Server revocation cannot erase contacts already copied elsewhere.
- **Outages.** During a directory outage or removal review, devices can continue to see the last published contacts. Existing device grants expire 24 hours after the last successful Jamf membership check. Monitor failures and respond to revocations promptly.

## Release checks

Verify release checksums against a trusted copy before loading images. Inspect the included software inventories and scan results against your deployment policy. The release is unsigned. Recheck image dependencies before deployment and after upgrades.

The PostgreSQL 17.12 image uses Alpine Linux. The release scan flags [CVE-2025-60876](https://security.alpinelinux.org/vuln/CVE-2025-60876) in BusyBox. The database workflow does not invoke the affected wget utility. Keep the database on its internal network. If your policy excludes this finding, defer deployment until an approved database image is available.
