import { writeFileSync } from "node:fs";
import { settings, setupToken, random } from "./config.js";
if (!process.env.APP_KEY) {
  const key = random();
  const origin = settings({ ...process.env, APP_KEY: key }).origin;
  const env =
    "APP_KEY=" +
    key +
    "\nPOSTGRES_PASSWORD=" +
    random() +
    "\nPOSTGRES_ADMIN_PASSWORD=" +
    random() +
    "\nPUBLIC_URL=" +
    origin +
    "\n";
  writeFileSync(".env", env, { flag: "wx", mode: 0o600 });
  process.loadEnvFile(".env");
}
const config = settings(process.env);
const recovery = process.argv.includes("--recover");
console.log(
  "Single-use " +
    (recovery ? "recovery" : "setup") +
    " link, valid for 15 minutes. Keep it private.\n" +
    config.origin +
    "/#setup=" +
    setupToken(config, recovery),
);
