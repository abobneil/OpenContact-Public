OpenContact 0.6.0 adds [certificate rotation](https://github.com/abobneil/OpenContact-Public/blob/v0.6.0/docs/operations.md#rotate-the-entra-signing-certificate) under **Settings → Microsoft Entra ID**.

- Add a new certificate to your existing registration while the current key still works. Manual upload is available for restricted tenants.
- Verify directory access and sign in as the same administrator before switching. Check sync and take a new backup before retiring the previous certificate.
- Installing this update leaves the current certificate in place.

If web updates are enabled, use **Settings → Software updates → Check for updates** and install 0.6.0. Otherwise, [enable web updates](https://github.com/abobneil/OpenContact-Public/blob/v0.6.0/docs/UPDATES.md#web-updates) or [upgrade manually](https://github.com/abobneil/OpenContact-Public/blob/v0.6.0/docs/UPDATES.md). Keep a tested off-host backup and allow a brief interruption for the containers to restart.
