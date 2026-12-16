// Public-path preflight. No device password, session or tenant credential is sent.
const origin = new URL(process.env.PUBLIC_URL || "http://localhost:3000")
  .origin;
const checks = [
  [
    "GET",
    "/health",
    200,
    (r) => r.headers.get("content-type")?.includes("application/json"),
  ],
  [
    "GET",
    "/.well-known/carddav",
    301,
    (r) => new URL(r.headers.get("location"), origin).pathname === "/dav/",
  ],
  [
    "OPTIONS",
    "/dav/",
    204,
    (r) => r.headers.get("dav")?.includes("addressbook"),
  ],
  [
    "PROPFIND",
    "/dav/",
    401,
    (r) => r.headers.get("www-authenticate")?.startsWith("Basic"),
  ],
  [
    "REPORT",
    "/dav/",
    401,
    (r) => r.headers.get("www-authenticate")?.startsWith("Basic"),
  ],
  ["PUT", "/dav/", 405, () => true],
];
for (const [method, path, status, valid] of checks) {
  try {
    const response = await fetch(origin + path, {
      method,
      redirect: "manual",
      signal: AbortSignal.timeout(12000),
      headers: { Depth: "0" },
    });
    const ok = response.status === status && valid(response);
    console.log(
      ok ? "PASS" : "FAIL",
      method,
      path,
      response.status,
      "expected",
      status,
    );
    if (!ok) process.exitCode = 1;
  } catch {
    console.error("FAIL", method, path, "Check DNS, TLS and the tunnel route.");
    process.exitCode = 1;
  }
}
