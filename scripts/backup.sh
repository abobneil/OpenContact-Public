#!/bin/sh
set -eu
umask 077
: "${RESTIC_PASSWORD:?Set the restic password}"
: "${RESTIC_REPOSITORY:?Set the off-host repository}"
# Run the dump as a subprocess so a failed dump never looks like a complete snapshot.
snapshot() {
  restic backup --tag opencontact --stdin-filename opencontact.dump --stdin-from-command -- pg_dump --no-owner --no-acl -Fc &&
  restic check --read-data-subset=1% &&
  touch /tmp/last-success
}
case "${1:-daily}" in
  init) exec restic init ;;
  once) snapshot ;;
  snapshots) exec restic snapshots --tag opencontact ;;
  export) exec restic dump "${2:?Supply a snapshot ID}" /opencontact.dump ;;
  daily)
    while true; do
      if snapshot; then sleep 86400
      else echo 'Backup failed. Retrying in one hour.' >&2; sleep 3600
      fi
    done ;;
  *) exit 2 ;;
esac
