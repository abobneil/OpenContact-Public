#!/bin/sh
# Generate local-only deployment settings without requiring Node on the host.
set -eu
umask 077
case "${1:-}" in
  "") ;;
  --cloudflare) [ -f "$(dirname "$0")/cloudflare.sh" ] || { echo "Use an external connector for this package." >&2; exit 2; } ;;
  *) echo 'Usage: sh scripts/init.sh [--cloudflare]' >&2; exit 2 ;;
esac
if [ -e .env ]; then
  if [ "${1:-}" != --cloudflare ]; then echo "Existing .env left untouched." >&2; exit 1; fi
  host=$(sed -n 's|^PUBLIC_URL=https://||p' .env)
  if grep -Eq '^(COMPOSE_FILE|TUNNEL_TOKEN|OC_CONNECTOR_UID|OC_TUNNEL_DIR)=|^COMPOSE_PROFILES=.*tunnel' .env; then
    echo 'Connector settings already exist. Check .env before changing tunnel management.' >&2
    exit 1
  fi
else
  printf 'Public hostname (e.g. contacts.example.org): '
  read -r host
  host=$(printf %s "$host" | tr '[:upper:]' '[:lower:]')
  if [ "${#host}" -gt 253 ] || ! printf '%s\n' "$host" | grep -Eq '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.){2,}[a-z]{2,63}$'; then
    echo "Enter a subdomain without a scheme, port or path." >&2
    exit 1
  fi
  key=$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=')
  password=$(openssl rand -hex 32)
  admin=$(openssl rand -hex 32)
  [ "${#key}" -eq 43 ] && [ "${#password}" -eq 64 ] && [ "${#admin}" -eq 64 ] || exit 1
  set -C
  {
    printf 'PUBLIC_URL=https://%s\nAPP_KEY=%s\nPOSTGRES_PASSWORD=%s\n' "$host" "$key" "$password"
    printf 'POSTGRES_ADMIN_PASSWORD=%s\n' "$admin"
    if [ -f "$(dirname "$0")/cloudflare.sh" ]; then
      printf '# For a dashboard-managed connector only, uncomment both lines and set the tunnel token.\n# COMPOSE_PROFILES=tunnel\n# TUNNEL_TOKEN=\n'
    fi
  } > .env
  echo "Wrote private settings to .env. Keep a separate secure backup of APP_KEY."
fi
if [ "${1:-}" = --cloudflare ]; then
  state="${XDG_STATE_HOME:-$HOME/.local/state}/opencontact/compose/$host"
  bash "$(dirname "$0")/cloudflare.sh" "$host" "$state"
  printf '\nCOMPOSE_FILE=compose.yaml:compose.cloudflared.yaml\nOC_CONNECTOR_UID=%s\nOC_TUNNEL_DIR=%s\n' "$(id -u)" "$(realpath "$state")" >> .env
  echo 'Ready to start the app and connector with docker compose up -d --build.'
fi
