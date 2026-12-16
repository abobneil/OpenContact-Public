import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { X509Certificate, randomUUID } from "node:crypto";

export async function newRegistration(tenant) {
  const dir = await mkdtemp(join(tmpdir(), "opencontact-"));
  try {
    const file = join(dir, "signing.pem");
    const { stdout } = await promisify(execFile)("openssl", [
      "req",
      "-x509",
      "-newkey",
      "rsa:3072",
      "-nodes",
      "-days",
      "365",
      "-subj",
      "/CN=OpenContact",
      "-keyout",
      file,
      "-outform",
      "PEM",
    ]);
    const cert = new X509Certificate(stdout);
    return {
      tenant,
      privateKey: await readFile(file, "utf8"),
      certificate: cert.raw.toString("base64"),
      expires: cert.validTo,
      role: randomUUID(),
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function script(reg, callback, binding) {
  const source = await readFile(
    new URL("Register-OpenContact.ps1", import.meta.url),
    "utf8",
  );
  // Only the public certificate and registration metadata cross the host boundary.
  const values = {
    tenant: reg.tenant,
    binding,
    direct: !!reg.direct,
    certificate: reg.certificate,
    callback,
    role: reg.role,
  };
  return source.replace(
    "PARAMETERS_BASE64",
    Buffer.from(JSON.stringify(values)).toString("base64"),
  );
}
