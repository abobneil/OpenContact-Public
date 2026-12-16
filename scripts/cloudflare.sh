#!/usr/bin/env bash
# Run on the operator host. Only the tunnel JSON is needed by the connector.
set -euo pipefail
umask 077
host=${1:?Usage: scripts/cloudflare.sh public.hostname [private-directory]}
[[ ${#host} -le 253 && "$host" =~ ^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.){2,}[a-z]{2,63}$ ]] || { echo "Use a DNS hostname such as contacts.example.org" >&2; exit 2; }
state=${2:-"${XDG_STATE_HOME:-$HOME/.local/state}/opencontact/$host"}
mkdir -p "$state"
state=$(realpath "$state")
chmod 700 "$state"
exec 8>"$state/cloudflare.lock"
flock -n 8 || { echo "Another Cloudflare setup is running." >&2; exit 1; }
if [[ -f "$state/hostname" && $(cat "$state/hostname") != "$host" ]]; then
  echo "This directory belongs to another hostname." >&2; exit 1
fi
printf '%s\n' "$host" > "$state/hostname"
work=$(mktemp -d)
trap 'rm -rf -- "$work"' EXIT
trap 'exit 130' INT TERM
version=2026.12.0
case $(uname -m) in
  x86_64) arch=amd64; sha=55a73f40dfac9bee4a3bde83d8e8ff9364ba35816c4921adca949dc4fb9ba3ef ;;
  aarch64) arch=arm64; sha=113022beb797eb4bb1fa4a32f451aac7ea013dbfad1a55ee22b59c424bf2d373 ;;
  *) echo "Use an x86-64 or ARM64 Linux host." >&2; exit 1 ;;
esac
cf="$state/cloudflared"
if [[ ! -f "$cf" || $(sha256sum "$cf" | cut -d' ' -f1) != "$sha" ]]; then
  curl -fsSL --retry 3 "https://github.com/cloudflare/cloudflared/releases/download/$version/cloudflared-linux-$arch" -o "$work/cloudflared"
  echo "$sha  $work/cloudflared" | sha256sum -c -
  install -m 700 "$work/cloudflared" "$cf"
fi
# The account certificate can manage other tunnels. Keep it in a fresh HOME
# for this process only. Never read the operator's normal cloudflared config.
cloudflare() {
  env -i PATH="$PATH" HOME="$work" BROWSER=/bin/false "$cf" tunnel "$@"
}
credential="$state/tunnel.json"
if [[ ! -s "$credential" || ! -f "$state/routed" ]]; then
  echo "Open the Cloudflare link and authorize the zone containing $host."
  cloudflare login
  cert="$work/.cloudflared/cert.pem"
  [[ -s "$cert" ]] || { echo "Cloudflare did not return an account certificate." >&2; exit 1; }
  dns="$(dirname "$0")/cloudflare-dns.py"
  python3 "$dns" check "$cert" "$host" "$credential"
  if [[ ! -s "$credential" ]]; then
    name="opencontact-$(printf %s "$host" | sha256sum | cut -c1-12)-$(openssl rand -hex 3)"
    cloudflare create --credentials-file "$credential" "$name"
  fi
  uuid=$(python3 "$dns" publish "$cert" "$host" "$credential")
  rm -f -- "$cert"
  printf '%s\n' "$uuid" > "$state/routed"
fi
python3 - "$host" "$credential" "$state/routed" > "$work/config" <<'PY'
import json,sys,uuid
host,path,marker=sys.argv[1:]
record=json.load(open(path))
tunnel=str(uuid.UUID(record["TunnelID"]))
if not record.get('TunnelSecret') or not record.get('AccountTag') or open(marker).read().strip()!=tunnel:
    raise SystemExit('Tunnel credentials do not match the saved route')
print(f"""tunnel: {tunnel}
credentials-file: /etc/cloudflared/tunnel.json
ingress:
  - hostname: {host}
    service: http://app:3000
  - service: http_status:404""")
PY
cloudflare --config "$work/config" ingress validate
install -m 600 "$work/config" "$state/config.yml"
echo "Cloudflare route prepared for https://$host"
