OpenContact 0.4.0 adds versioned database migrations, encrypted pre-upgrade snapshots and an update notice in Operations. The automated release test restores a snapshot and checks data retention after container replacement.

- [Install or upgrade](https://github.com/abobneil/OpenContact-Public/blob/v0.4.0/README.md#install) on Linux x86-64. The production archive includes both Docker images and works without a registry account.
- [Switch from the 0.3.0 offline installer](https://github.com/abobneil/OpenContact-Public/blob/v0.4.0/docs/UPDATES.md#first-switch-from-the-offline-installer) once before using registry updates. Preserve the original .env and database volume.
- [Backup and rollback](https://github.com/abobneil/OpenContact-Public/blob/v0.4.0/docs/UPDATES.md#recover-the-prior-release). Keep an independent off-host copy and allow space for a complete local database dump.

For installations already using the registry Compose file, run `docker compose pull` followed by `docker compose up -d --wait`. If you pinned versions, update both tags first.
