import pkg from "../package.json" with { type: "json" };
export const version = pkg.version;

export function compareVersions(a, b) {
  const parts = (v) => {
    if (!/^(0|[1-9]\d{0,8})(\.(0|[1-9]\d{0,8})){2}$/.test(v))
      throw Error("Invalid stable release version");
    return v.split(".").map(Number);
  };
  const x = parts(a),
    y = parts(b);
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

// The console never waits for GitHub. Do not send instance or tenant details.
export function updateCheck(request = fetch) {
  let next = 0,
    latest;
  async function check() {
    try {
      const res = await request(
        "https://api.github.com/repos/abobneil/OpenContact-Public/releases/latest",
        { redirect: "error", signal: AbortSignal.timeout(5000) },
      );
      if (!res.ok) return;
      const { tag_name, draft, prerelease } = await res.json();
      if (draft || prerelease || !tag_name.startsWith("v")) return;
      const candidate = tag_name.slice(1);
      latest = compareVersions(candidate, version) > 0 ? candidate : undefined;
    } catch {
      // Keep the last valid result when GitHub is unavailable.
    }
  }
  return () => {
    if (Date.now() >= next) {
      next = Date.now() + 86400000;
      void check();
    }
    return latest;
  };
}
