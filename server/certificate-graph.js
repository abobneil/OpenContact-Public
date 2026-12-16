import { createHash, createPrivateKey, randomUUID } from "node:crypto";
import { SignJWT } from "jose";
import { z } from "zod";
import { Problem } from "./config.js";
import { readJson } from "./http.js";

// The Entra portal and Graph's proof header identify certificates by SHA-1.
// Verification and signatures use SHA-256.
const thumb = (reg) =>
  createHash("sha1").update(Buffer.from(reg.certificate, "base64")).digest();
export const fingerprint = (reg) => thumb(reg).toString("hex").toUpperCase();

async function proof(reg, objectId) {
  const now = Math.floor(Date.now() / 1000) - 30;
  return new SignJWT({})
    .setProtectedHeader({
      typ: "JWT",
      alg: "RS256",
      x5t: thumb(reg).toString("base64url"),
    })
    .setIssuer(z.guid().parse(objectId))
    .setAudience("00000002-0000-0000-c000-000000000000")
    .setJti(randomUUID())
    .setNotBefore(now)
    .setExpirationTime(now + 600)
    .sign(createPrivateKey(reg.privateKey));
}

export function certificateGraph(reg, token, send = fetch) {
  // Always target this installation's existing application by client ID.
  const client = z.guid().parse(reg.client).toLowerCase();
  const url =
    "https://graph.microsoft.com/v1.0/applications(appId='" + client + "')";
  async function call(path, body) {
    try {
      // Never automatically replay a credential mutation after an ambiguous result.
      const result = await send(url + path, {
        method: body ? "POST" : "GET",
        headers: {
          authorization: "Bearer " + token,
          "content-type": "application/json",
        },
        body: body && JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(12000),
      });
      if (!result.ok) {
        await result.body?.cancel();
        if (!body && result.status === 403) return null;
        throw new Problem(
          "Microsoft Graph returned HTTP " +
            result.status +
            ". Check Certificates & secrets in Entra before continuing.",
          502,
        );
      }
      if (path === "/removeKey") {
        if (result.status !== 204)
          throw new Problem(
            "Check the previous certificate in Entra before continuing.",
            502,
          );
        return;
      }
      return await readJson(result, 1024 * 1024);
    } catch (e) {
      if (e instanceof Problem) throw e;
      throw new Problem(
        "Could not confirm the response from Microsoft Graph. Check Certificates & secrets in Entra.",
        502,
      );
    }
  }
  return {
    async lookup() {
      const app = await call("?$select=id,appId,keyCredentials");
      if (app === null) return null;
      if (
        app.appId?.toLowerCase() !== client ||
        !z.guid().safeParse(app.id).success
      )
        throw new Problem("Could not match the active Entra application.", 502);
      const matches = (app.keyCredentials || []).filter(
        (k) =>
          k.type === "AsymmetricX509Cert" &&
          k.usage === "Verify" &&
          k.key === reg.certificate &&
          z.guid().safeParse(k.keyId).success,
      );
      return {
        objectId: app.id,
        keyId: matches.length === 1 ? matches[0].keyId : undefined,
      };
    },
    async add(objectId, certificate) {
      const result = await call("/addKey", {
        keyCredential: {
          type: "AsymmetricX509Cert",
          usage: "Verify",
          key: certificate,
          displayName: "OpenContact server",
        },
        passwordCredential: null,
        proof: await proof(reg, objectId),
      });
      if (
        !z.guid().safeParse(result?.keyId).success ||
        (result.key && result.key !== certificate)
      )
        throw new Problem(
          "Check Entra for the replacement certificate before continuing.",
          502,
        );
      return result.keyId;
    },
    async remove(objectId, keyId) {
      await call("/removeKey", {
        keyId: z.guid().parse(keyId),
        proof: await proof(reg, objectId),
      });
    },
  };
}
