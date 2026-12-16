OpenContact 0.6.1 makes the admin console fit the available window width and keeps the footer visible as you scroll.

- Operations now ends with directory activity. The contact search has been removed. Device and group filters are unchanged.
- The navigation and system health cards adapt to small screens.
- [Certificate rotation](https://github.com/abobneil/OpenContact-Public/blob/v0.6.1/docs/operations.md#rotate-the-entra-signing-certificate) now distinguishes Entra authentication failures from directory read failures. OpenContact retries verification twice if Entra rejects the replacement credentials. The update leaves your active certificate in place.

If web updates are enabled, use **Settings → Software updates → Check for updates** and install 0.6.1. Otherwise, [enable web updates](https://github.com/abobneil/OpenContact-Public/blob/v0.6.1/docs/UPDATES.md#web-updates) or [upgrade manually](https://github.com/abobneil/OpenContact-Public/blob/v0.6.1/docs/UPDATES.md). Keep a tested off-host backup and allow a brief interruption for the containers to restart.
