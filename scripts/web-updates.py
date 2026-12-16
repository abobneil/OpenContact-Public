#!/usr/bin/env python3
"""Opt-in OpenContact updater for a single Linux Docker Compose deployment."""
import argparse
import json
import os
from pathlib import Path
import re
import shutil
import socket
import socketserver
import struct
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request

BOOTSTRAP = "0.6.0"
REPO = "abobneil/OpenContact-Public"
IMAGE = "ghcr.io/abobneil/opencontact"
OVERRIDE = Path("compose.web-updates.yaml")
STATE = Path.home() / ".local/state/opencontact-updater"
RUN = STATE / "run"
SOCKET = RUN / "update.sock"
SERVICE = "opencontact-updater.service"
PHASES = {"verifying", "pulling", "restarting"}
STATUS = STATE / "status.json"
LOCK = threading.Lock()
VERSION = re.compile(r"(?:0|[1-9][0-9]{0,8})(?:\.(?:0|[1-9][0-9]{0,8})){2}")


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def number(value):
    require(isinstance(value, str) and VERSION.fullmatch(value), "Invalid stable version")
    return tuple(map(int, value.split(".")))


def release(target, bootstrap=False):
    number(target)
    endpoint = "tags/v" + target if bootstrap else "latest"
    url = f"https://api.github.com/repos/{REPO}/releases/{endpoint}"
    req = urllib.request.Request(url, headers={"User-Agent": "OpenContact-Updater"})
    with urllib.request.urlopen(req, timeout=12) as res:
        require(res.url == url, "Release endpoint changed")
        item = json.loads(res.read(512 * 1024))
    require(item["draft"] is False and item["prerelease"] is False and
            item["tag_name"] == "v" + target, "Release changed. Check for updates again.")
    matches = re.findall(r"<!-- opencontact-v1 app=(sha256:[a-f0-9]{64}) db=(sha256:[a-f0-9]{64}) -->",
                         item["body"] or "")
    require(len(matches) == 1, "Release does not support this updater")
    app, db = matches[0]
    return {"app": f"{IMAGE}:{target}@{app}", "db": f"{IMAGE}:postgres-17-{target}@{db}"}


def write(path, data):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as file:
        file.write(data.encode())
        file.flush()
        os.fsync(file.fileno())
    os.replace(file.name, path)


def status():
    return json.loads(STATUS.read_text()) if STATUS.exists() else {"phase": "idle"}


def report(phase, target):
    print(phase, target, flush=True)
    write(STATUS, json.dumps({"phase": phase, "target": target}))


def docker(*args, timeout=45):
    result = subprocess.run(["docker", *args], capture_output=True, text=True, timeout=timeout)
    require(result.returncode == 0, "Docker operation failed: " + " ".join(args[:2]))
    return result.stdout.strip()


def running(service):
    cid = docker("compose", "ps", "-q", service)
    require(re.fullmatch("[0-9a-f]{12,64}", cid), f"Expected one running {service}")
    return json.loads(docker("inspect", cid))[0]


def preflight(target, bootstrap):
    cfg = json.loads(docker("compose", "config", "--format", "json"))
    for service in ("app", "db"):
        c = running(service)
        spec = cfg["services"][service]
        require(c["State"]["Health"]["Status"] == "healthy", f"Unhealthy {service}")
        require(c["Config"]["Labels"]["com.docker.compose.project"] == cfg["name"],
                "Compose project mismatch")
        require(c["Config"]["Image"].startswith(IMAGE + ":") and
                spec.get("image", "").startswith(IMAGE + ":"), "Expected registry images")
        env = dict(v.split("=", 1) for v in c["Config"]["Env"] if "=" in v)
        for key, val in spec["environment"].items():
            require(env.get(key, "") == str(val or ""), "Environment mismatch for " + key)
        dest = "/var/lib/postgresql/data" if service == "db" else "/var/lib/opencontact/backups"
        spec_mount = next(v for v in spec["volumes"] if v["target"] == dest)
        volume = cfg["volumes"][spec_mount["source"]]["name"]
        require(any(m.get("Name") == volume and m["Destination"] == dest for m in c["Mounts"]),
                "Volume mismatch")
        if service == "app":
            require(env.get("OC_UPDATE_CHECK") != "0", "Update checks are disabled")
            current = docker("compose", "exec", "-T", "app", "node", "-p", 'require("./package.json").version')
            require(number(current) < number(target) or (bootstrap and current == target),
                    "Only newer versions may be installed")
    return cfg["name"]


def override(images):
    return f"""# Managed by the OpenContact host update service.
services:
  db:
    build: !reset null
    image: {images['db']}
    pull_policy: missing
  app:
    build: !reset null
    image: {images['app']}
    pull_policy: missing
    volumes:
      - {RUN}:/run/opencontact:ro
"""


def upgrade(target, bootstrap=False):
    report("verifying", target)
    project = preflight(target, bootstrap)
    images = release(target, bootstrap)
    report("pulling", target)
    for image in images.values():
        docker("pull", image, timeout=300)
        info = json.loads(docker("image", "inspect", image))[0]
        labels = info["Config"]["Labels"]
        require(info["Architecture"] == "amd64" and info["Os"] == "linux" and
                labels.get("org.opencontainers.image.version") == target and
                labels.get("org.opencontainers.image.source", "").lower() == ("https://github.com/" + REPO).lower(),
                "Image metadata mismatch")
    require(project == preflight(target, bootstrap), "Project changed")
    old = OVERRIDE.read_text() if OVERRIDE.exists() else "services: {}\n"
    write(STATE / "previous.yaml", old)
    write(OVERRIDE, override(images))
    try:
        cfg = json.loads(docker("compose", "config", "--format", "json"))
        require(cfg["name"] == project and all(cfg["services"][key]["image"] == image and
                not cfg["services"][key].get("build") for key, image in images.items()),
                "Compose override not applied")
    except Exception:
        write(OVERRIDE, old)
        raise
    # Once migration may have begun, never automatically downgrade the database.
    report("restarting", target)
    docker("compose", "up", "-d", "--no-build", "--pull", "never", "--wait",
           "--wait-timeout", "600", "db", "app", timeout=660)
    require(docker("compose", "exec", "-T", "app", "node", "-p", 'require("./package.json").version')
            == target, "Unexpected app version")
    docker("compose", "exec", "-T", "-e", "PUBLIC_URL=http://127.0.0.1:3000",
           "app", "node", "scripts/check-tunnel.js")
    report("complete", target)


def worker(target):
    try:
        upgrade(target)
    except Exception as exc:
        print("Update failed:", type(exc).__name__, str(exc) if isinstance(exc, RuntimeError) else "", flush=True)
        report("failed", target)


def dispatch(request):
    if request == {"action": "status"}:
        return status()
    require(isinstance(request, dict) and set(request) == {"action", "version"} and
            request["action"] == "install", "Unknown action")
    target = request["version"]
    number(target)
    with LOCK:
        if status()["phase"] in PHASES:
            return {"accepted": False}
        report("verifying", target)
        threading.Thread(target=worker, args=(target,), daemon=False).start()
        return {"accepted": True, "phase": "verifying", "target": target}


class Handler(socketserver.StreamRequestHandler):
    def handle(self):
        self.request.settimeout(3)
        try:
            _, uid, _ = struct.unpack("3i", self.request.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
            require(uid == 10001, "Unexpected user")
            line = self.rfile.readline(256)
            require(line.endswith(b"\n"), "Invalid message")
            response = dispatch(json.loads(line))
        except Exception:
            response = {"accepted": False}
        self.wfile.write(json.dumps(response).encode() + b"\n")


def serve():
    previous = status()
    if previous["phase"] in PHASES:
        report("failed", previous["target"])
    SOCKET.unlink(missing_ok=True)
    with socketserver.UnixStreamServer(str(SOCKET), Handler) as server:
        # The parent is private on the host. Only the app gets a read-only bind.
        SOCKET.chmod(0o666)
        server.serve_forever()


def install():
    require(os.getuid() != 0, "Run as the account that manages Docker, without sudo.")
    require(docker("version", "--format", "{{.Server.Os}}/{{.Server.Arch}}") == "linux/amd64",
            "Requires a Linux amd64 Docker host")
    require(Path("/run/systemd/system").exists(), "Requires systemd")
    for path in (STATE, Path.cwd()):
        require(re.fullmatch(r"/[a-zA-Z0-9_./-]+", str(path)), "Use a simple deployment path")
    require(not any(os.environ.get(k) for k in ["COMPOSE_PROJECT_NAME", "COMPOSE_FILE", "DOCKER_HOST", "COMPOSE_PROFILES"]),
            "Use the deployment's .env and local Docker context")
    require(not OVERRIDE.exists() and not STATE.exists() and not Path("/etc/systemd/system", SERVICE).exists(),
            "Updater already installed or partially configured. See the recovery instructions.")
    env_file = Path(".env")
    original = env_file.read_text()
    files = re.findall(r"^COMPOSE_FILE=(.*)$", original, re.M)
    require(len(files) <= 1 and (not files or re.fullmatch(r"[a-zA-Z0-9._:-]+", files[0])),
            "Review custom COMPOSE_FILE first")
    base = files[0] if files else "compose.yaml"
    require(len(re.findall(r"^(?:export\s+)?COMPOSE_FILE\s*=", original, re.M)) == len(files),
            "Use a plain COMPOSE_FILE= line")
    require(files or not any(Path(f).exists() for f in ["compose.override.yaml","compose.override.yml","docker-compose.override.yml","docker-compose.override.yaml"]),
            "Add your override files to COMPOSE_FILE first")
    preflight(BOOTSTRAP, True)
    release(BOOTSTRAP, True)
    subprocess.run(["sudo", "-v"], check=True)
    STATE.mkdir(parents=True, mode=0o700)
    RUN.mkdir()
    RUN.chmod(0o711)
    shutil.copyfile(__file__, STATE / "updater.py")
    write(STATE / "original.env", original)
    unit = STATE / SERVICE
    write(unit, f"""[Unit]
Description=OpenContact release updater
After=docker.service
Requires=docker.service
[Service]
User={os.getuid()}
SupplementaryGroups=docker
WorkingDirectory={Path.cwd()}
ExecStart=/usr/bin/python3 -I {STATE}/updater.py serve
Restart=on-failure
UMask=0077
NoNewPrivileges=yes
PrivateTmp=yes
[Install]
WantedBy=multi-user.target
""")
    new = f"COMPOSE_FILE={base}:{OVERRIDE}"
    write(OVERRIDE, "services: {}\n")
    write(env_file, original.replace("COMPOSE_FILE=" + base, new) if files else original.rstrip() + "\n" + new + "\n")
    try:
        subprocess.run(["sudo", "install", "-m", "0644", str(unit), "/etc/systemd/system/" + SERVICE], check=True)
        subprocess.run(["sudo", "systemctl", "daemon-reload"], check=True)
        upgrade(BOOTSTRAP, True)
    except Exception:
        phase = status()["phase"]
        if phase not in ("restarting", "complete"):
            write(env_file, original)
            OVERRIDE.unlink(missing_ok=True)
        report("failed", BOOTSTRAP)
        raise
    subprocess.run(["sudo", "systemctl", "enable", "--now", SERVICE], check=True)
    for _ in range(30):
        if SOCKET.is_socket():
            break
        time.sleep(0.2)
    require(SOCKET.is_socket(), "Check the systemd service log")
    docker("compose", "exec", "-T", "app", "node", "--input-type=module", "-e",
           'import {hostUpdate} from "./server/updater.js"; if ((await hostUpdate({action:"status"})).phase !== "complete") process.exit(1)')
    print("Ready. Open Settings → Software updates.")


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["install", "serve"])
    args = parser.parse_args()
    (install if args.command == "install" else serve)()
