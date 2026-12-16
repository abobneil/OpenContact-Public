import { readFileSync, lstatSync } from "node:fs";
import { build } from "esbuild";
import { execFileSync } from "node:child_process";
await build({
  entryPoints: ["ui/app.js", "ui/bridge.js"],
  bundle: true,
  minify: true,
  outdir: "public",
});
// Share one exact allowlist with Docker. No directory recursion or symlinks.
const files = readFileSync(".dockerignore", "utf8")
  .split(/\r?\n/)
  .filter((line) => line.startsWith("!"))
  .map((line) => line.slice(1));
for (const file of files) {
  if (
    !/^[a-z0-9_.][a-z0-9_.\/-]*$/i.test(file) ||
    file.split("/").includes("..")
  )
    throw Error("Invalid source path: " + file);
  const parts = file.split("/");
  for (let i = 1; i <= parts.length; i++) {
    const stat = lstatSync(parts.slice(0, i).join("/"));
    if (i === parts.length ? !stat.isFile() : !stat.isDirectory())
      throw Error("Only regular source files can be published: " + file);
  }
}
execFileSync("tar", [
  "--owner=0",
  "--group=0",
  "--numeric-owner",
  "-czf",
  "public/source.tar.gz",
  ...files,
]);
