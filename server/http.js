import { Problem } from "./config.js";

// Fetch exposes decoded bytes. Do not trust Content-Length (compressed or absent).
export async function readText(response, limit = 16 * 1024 * 1024) {
  if (!response.body) return "";
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > limit)
      throw new Problem("Integration response exceeded the size limit.", 502);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size).toString("utf8");
}
export async function readJson(response, limit) {
  return JSON.parse(await readText(response, limit));
}
