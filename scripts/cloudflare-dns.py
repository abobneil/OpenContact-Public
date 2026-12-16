"""Check the selected zone before provisioning. Only create an unused, exact name."""
import base64
import json
from pathlib import Path
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
import uuid


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def cloudflare(cert):
    block = re.search(
        r"-----BEGIN ARGO TUNNEL TOKEN-----([^-]+)-----END ARGO TUNNEL TOKEN-----",
        Path(cert).read_text(),
    )
    if not block:
        raise SystemExit("Unsupported Cloudflare login certificate.")
    auth = json.loads(base64.b64decode(block[1]))
    zone = auth["zoneID"]
    if not re.fullmatch("[0-9a-f]{32}", zone):
        raise SystemExit("Invalid Cloudflare zone ID.")

    opener = urllib.request.build_opener(NoRedirect)

    def request(path, body=None):
        req = urllib.request.Request(
            "https://api.cloudflare.com/client/v4/zones/" + zone + path,
            data=json.dumps(body).encode() if body else None,
            headers={
                "Authorization": "Bearer " + auth["apiToken"],
                "Content-Type": "application/json",
            },
        )
        try:
            with opener.open(req, timeout=20) as response:
                data = response.read(1024 * 1024 + 1)
                if len(data) > 1024 * 1024:
                    raise SystemExit("Cloudflare response exceeds the size limit.")
                result = json.loads(data)
        except urllib.error.HTTPError as error:
            raise SystemExit(f"Cloudflare DNS request failed (HTTP {error.code}). Check zone access and existing records.") from None
        if not result.get("success"):
            raise SystemExit("Cloudflare DNS request failed.")
        return result["result"]

    return request, auth["accountID"]


def route(request, account, host, credential, publish):
    zone = request("")["name"]
    if not host.endswith("." + zone):
        raise SystemExit(f"Selected zone {zone} does not contain {host}. Choose the matching zone.")
    target = None
    if credential.exists():
        tunnel = json.loads(credential.read_text())
        if tunnel["AccountTag"] != account:
            raise SystemExit("This tunnel belongs to another Cloudflare account.")
        tunnel_id = str(uuid.UUID(tunnel["TunnelID"]))
        target = tunnel_id + ".cfargotunnel.com"

    def matches(record):
        return (record.get("name") == host and record.get("type") == "CNAME"
                and record.get("content") == target and record.get("proxied") is True)

    records = request("/dns_records?" + urllib.parse.urlencode({"name": host}))
    if records and not (target and len(records) == 1 and matches(records[0])):
        raise SystemExit(f"DNS already exists at {host}. No records were changed.")
    if publish:
        if not target:
            raise SystemExit("Missing tunnel credentials.")
        if not records:
            record = request("/dns_records", {
                "name": host, "type": "CNAME", "content": target, "proxied": True, "ttl": 1,
            })
            if not matches(record):
                raise SystemExit("Cloudflare returned a different route. Check DNS before continuing.")
        return tunnel_id


if __name__ == "__main__":
    mode, cert, host, path = sys.argv[1:]
    if mode not in ("check", "publish"):
        raise SystemExit("Expected check or publish.")
    result = route(*cloudflare(cert), host, Path(path), mode == "publish")
    if result:
        print(result)
