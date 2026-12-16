import { spawn } from "node:child_process";
import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import { mkdir, open, readdir, rename, rm } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { join } from "node:path";
import { Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { once } from "node:events";

const directory = process.env.OC_BACKUP_DIR || ".data/upgrade-backups";
const pattern = /^before-\d+\.\d+\.\d+-\d+-[a-f0-9]{24}\.ocb$/;
function key() {
  const master = Buffer.from(process.env.APP_KEY || "", "base64url");
  if (master.length !== 32) throw Error("APP_KEY required for upgrade backup");
  return hkdfSync("sha256", master, "", "OpenContact upgrade backup v1", 32);
}

export async function backup(url, version) {
  const nonce = randomBytes(12);
  const name = `before-${version}-${Date.now()}-${nonce.toString("hex")}.ocb`;
  const target = join(directory, name),
    part = target + ".partial";
  const cipher = createCipheriv("aes-256-gcm", key(), nonce);
  await mkdir(directory, { recursive: true, mode: 0o700 });

  let child;
  try {
    // Pass credentials only through the child environment, never argv.
    const uri = new URL(url);
    if ([...uri.searchParams.keys()].some((k) => k !== "sslmode"))
      throw Error("Unsupported database URL options for pg_dump");
    child = spawn("pg_dump", ["-Fc", "-xO", "--lock-wait-timeout=30s"], {
      env: {
        PATH: process.env.PATH,
        PGHOST: uri.hostname.replace(/^\[|\]$/g, ""),
        PGPORT: uri.port || "5432",
        PGUSER: decodeURIComponent(uri.username),
        PGPASSWORD: decodeURIComponent(uri.password),
        PGDATABASE: decodeURIComponent(uri.pathname.slice(1)),
        PGSSLMODE: uri.searchParams.get("sslmode") || "prefer",
        PGCONNECT_TIMEOUT: "10",
      },
      stdio: ["ignore", "pipe", "ignore"],
    });
    const [[code]] = await Promise.all([
      once(child, "close"),
      pipeline(
        child.stdout,
        cipher,
        createWriteStream(part, { flags: "wx", mode: 0o600 }),
      ),
    ]);
    if (code !== 0) throw Error("pg_dump failed");
    const file = await open(part, "a");
    try {
      if ((await file.stat()).size < 5) throw Error("Empty backup");
      await file.writeFile(cipher.getAuthTag());
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(part, target);
    const dir = await open(directory, "r");
    try {
      await dir.sync();
    } finally {
      await dir.close();
    }
    console.log("Created encrypted upgrade backup " + name);
  } catch (error) {
    child?.kill();
    await rm(part, { force: true });
    throw error;
  }
}

async function exportBackup(name) {
  if (!pattern.test(name)) throw Error("Choose a backup from list");
  const file = await open(join(directory, name), "r");
  try {
    const end = (await file.stat()).size - 16;
    const tag = Buffer.alloc(16);
    if (end < 5 || (await file.read(tag, 0, 16, end)).bytesRead !== 16)
      throw Error("Incomplete backup");
    const nonce = Buffer.from(name.slice(-28, -4), "hex");
    // Authenticate the whole file before releasing any plaintext.
    const secret = key();
    for (const destination of [
      new Writable({
        write(_chunk, _encoding, done) {
          done();
        },
      }),
      process.stdout,
    ]) {
      const decipher = createDecipheriv("aes-256-gcm", secret, nonce);
      decipher.setAuthTag(tag);
      const stream = file.createReadStream({
        start: 0,
        end: end - 1,
        autoClose: false,
      });
      await pipeline(stream, decipher, destination);
    }
  } finally {
    await file.close();
  }
}

if (import.meta.main) {
  const [, , action, name] = process.argv;
  if (action === "list")
    for (const f of (await readdir(directory))
      .filter((f) => pattern.test(f))
      .sort())
      console.log(f);
  else if (action === "export" && !process.stdout.isTTY)
    await exportBackup(name);
  else throw Error("Use list or export NAME > private.dump");
}
