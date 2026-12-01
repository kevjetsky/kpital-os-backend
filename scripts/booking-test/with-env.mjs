// Runs a script with the env_variables of an App Engine yaml, without printing them.
//   node with-env.mjs <app.yaml> <script.mjs> [args...]
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
const [yamlPath, script, ...args] = process.argv.slice(2);
let inEnv = false;
for (const line of readFileSync(yamlPath, "utf8").split("\n")) {
  if (/^env_variables:\s*$/.test(line)) { inEnv = true; continue; }
  if (inEnv && /^\S/.test(line)) inEnv = false;
  if (!inEnv) continue;
  const m = line.match(/^\s+([A-Za-z_][A-Za-z0-9_]*):\s*(.*)$/);
  if (!m) continue;
  let v = m[2].trim();
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
  process.env[m[1]] = v;
}
process.argv = [process.argv[0], resolve(script), ...args];
await import(pathToFileURL(resolve(script)).href);
