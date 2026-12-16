#!/usr/bin/env bash
# Run in CI with freshly built images and an isolated Compose project.
set -euo pipefail
: "${VERSION:?Set the version being tested}"
export OPENCONTACT_VERSION="$VERSION" OPENCONTACT_DB_TAG="postgres-17-$VERSION"
export APP_KEY="$(openssl rand -base64 32)" POSTGRES_PASSWORD="$(openssl rand -hex 32)" POSTGRES_ADMIN_PASSWORD="$(openssl rand -hex 32)"
export PUBLIC_URL=https://contacts.example.org JAMF_ORIGIN=https://example.jamfcloud.com
export ENTRA_TENANT_ID=00000000-0000-4000-8000-000000000001 HOST_PORT=0 OC_UPDATE_CHECK=0
project="oc-check-$(openssl rand -hex 8)"
dc() { docker compose --env-file /dev/null -f compose.registry.yaml -p "$project" "$@"; }
query() { dc exec -T db psql -X -v ON_ERROR_STOP=1 -U opencontact -d opencontact -At "$@"; }
trap 'dc down --volumes' EXIT
dc up --pull never -d --wait db
query < server/schema.sql
query -c "INSERT INTO audit(actor,action,target) VALUES ('example','upgrade','retained')"
dc up --pull never -d --wait
dc exec -T -e PUBLIC_URL=http://127.0.0.1:3000 app node scripts/check-tunnel.js
test "$(query -c 'SELECT version FROM oc_releases')" = "$VERSION"
snapshot=$(dc exec -T app node server/backup.js list)
test -n "$snapshot"
dc exec -T db createdb -U postgres -O opencontact recovery
dc exec -T app node server/backup.js export "$snapshot" |
  dc exec -T db pg_restore -U opencontact -d recovery --exit-on-error -xO
test "$(query -d recovery -c 'SELECT target FROM audit')" = retained
test "$(query -d recovery -c "SELECT to_regclass('public.oc_releases') IS NULL")" = t
dc up --pull never --no-deps --force-recreate -d --wait app
test "$(dc exec -T app node server/backup.js list)" = "$snapshot"
test "$(query -c "SELECT target FROM audit WHERE actor='example'")" = retained
