#!/bin/sh
# Run from an extracted, verified release on a fresh production host.
set -eu
umask 077
cd "$(dirname "$0")"
[ -f SHA256SUMS ] && [ -d images ] || { echo 'Run install.sh from the extracted offline bundle. For a source checkout, follow README.md.' >&2; exit 1; }
[ "$(uname -sm)" = "Linux x86_64" ] || { echo 'This release requires Linux x86-64.' >&2; exit 1; }
sha256sum -c SHA256SUMS
docker compose version >/dev/null
if [ ! -f .env ]; then
  printf 'Public hostname (e.g. contacts.example.org): '
  read -r hostname
  printf 'Microsoft Entra tenant ID (directory GUID): '
  read -r tenant
  printf 'Jamf Cloud URL (e.g. https://school.jamfcloud.com): '
  read -r jamf
  jamf=$(printf %s "${jamf%/}" | tr '[:upper:]' '[:lower:]')
  printf '%s\n' "$tenant" | grep -Eiq '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' || { echo 'Invalid directory ID.' >&2; exit 1; }
  printf '%s\n' "$jamf" | grep -Eq '^https://[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.jamfcloud\.com$' || { echo 'Use the direct https://tenant.jamfcloud.com origin.' >&2; exit 1; }
  printf '%s\n' "$hostname" | sh scripts/init.sh
  printf 'ENTRA_TENANT_ID=%s\nJAMF_ORIGIN=%s\n' "$tenant" "$jamf" >>.env
else
  echo 'Keeping existing .env settings.'
fi
docker compose config -q
for archive in images/*.tar.gz; do docker image load -i "$archive"; done
docker compose up -d --wait --wait-timeout 120
docker compose exec -T -e PUBLIC_URL=http://127.0.0.1:3000 app node scripts/check-tunnel.js
echo 'Local checks passed. Complete HTTPS routing and private setup using docs/DEPLOY.md.'
