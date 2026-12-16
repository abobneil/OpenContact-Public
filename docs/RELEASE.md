OpenContact 0.5.0 keeps the loading screen visible while sign-in and dashboard data are being checked. It also adds **Settings → Software updates** for administrators.

- [Enable web updates](https://github.com/abobneil/OpenContact-Public/blob/v0.5.0/docs/UPDATES.md#web-updates) with a one-time host installation on Linux x86-64 using systemd and Docker Compose. Existing registry deployments can upgrade from 0.4.0 this way. The app never receives the Docker socket.
- [Install manually](https://github.com/abobneil/OpenContact-Public/blob/v0.5.0/README.md#install) or use the production archive with both Docker images.
- [Back up and recover](https://github.com/abobneil/OpenContact-Public/blob/v0.5.0/docs/UPDATES.md#recover-the-prior-release). Allow brief downtime for both containers to restart and keep an independent backup.

A host-side installer is optional. Automatic background installation is off. Pinned deployments must update their version pins for manual upgrades.
