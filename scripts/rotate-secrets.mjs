#!/usr/bin/env node
// Rotates Kpital OS's secrets in one go. No secret is ever printed.
//
//   node kpital-os/backend/scripts/rotate-secrets.mjs            # do it
//   node kpital-os/backend/scripts/rotate-secrets.mjs --dry-run  # check everything, change nothing
//
// Always: a new JWT_SECRET (signs everyone out; owner logins last 7 days anyway) and a
// new VAPID key pair (each device re-subscribes by itself the next time the app opens).
// Asked for, each one optional (press Enter to skip):
//   - a new Shippo live key        -> SHIPPO_API_KEY (checked with Shippo before it is used)
//   - a Cloudflare API token       -> CLOUDFLARE_API_TOKEN on the consoles and Stick Drift repos,
//                                     so a push to main publishes those sites
//   - a Turnstile site + secret key for we-fix-stick-drift.com -> bot check on the order form
//   - a new MCP access secret      -> MCP_ACCESS_TOKEN, the secret you type to approve an app
//                                     that connects to the MCP. Giving one also turns the old
//                                     static token off (OAuth only) and points the Claude
//                                     desktop app's Kpital connection at OAuth.
// Then: uploads the new backend config to Secret Manager, redeploys the backend through CI,
// re-mints the label printer token (Keychain) and the MCP worker's KPITAL_TOKEN, and checks
// each one against the live API. If the deploy fails, the previous config is put back.
//
// Needs gcloud, gh and wrangler signed in, and kpital-label installed (all true on this Mac).

import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import jwt from "jsonwebtoken";
import webpush from "web-push";
import { MongoClient, ObjectId } from "mongodb";

const DRY = process.argv.includes("--dry-run");
const NO_PROMPTS = process.argv.includes("--no-prompts");
const KPITAL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const STICK_DRIFT = path.resolve(KPITAL, "../we-fix-stick-drift");
const PROJECT = "kpital-os";
const SECRET = "backend-app-yaml";
const BACKEND_REPO = "kevjetsky/kpital-os-backend";
const SITE_REPOS = ["kevjetsky/we-fix-consoles-frontend-simple", "kevjetsky/we-fix-stick-drift"];
const API = "https://api.kpitaltech.com/api";
const MCP = "https://mcp.kpitaltech.com";
const MCP_DIR = path.join(KPITAL, "mcp-server");
const DESKTOP_CONFIG = path.join(homedir(), "Library/Application Support/Claude/claude_desktop_config.json");
const LEGACY_ON = 'LEGACY_STATIC_TOKEN = "true"';
const TRASHED = path.join(homedir(), ".Trash", "kpital-backend-secrets-2026-12-16");

const step = (text) => console.log(`\n== ${text}`);
const ok = (text) => console.log(`   ok: ${text}`);
function fail(text) {
  console.error(`\n   STOPPED: ${text}`);
  process.exit(1);
}

// Runs a command. Secrets only ever travel through `input` (stdin), never arguments or output.
function run(cmd, args, { input, cwd, quiet = true } = {}) {
  const res = spawnSync(cmd, args, { input, cwd, encoding: "utf8", stdio: [input === undefined ? "inherit" : "pipe", quiet ? "pipe" : "inherit", "pipe"] });
  return { ok: res.status === 0, out: (res.stdout || "").trim(), err: (res.stderr || "").trim() };
}
function must(cmd, args, opts, what) {
  const res = run(cmd, args, opts);
  if (!res.ok) fail(`${what} failed: ${res.err.split("\n").slice(-3).join(" ")}`);
  return res.out;
}

async function ask(question, { hidden = false } = {}) {
  if (NO_PROMPTS) return "";
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  if (hidden) rl._writeToOutput = (s) => { if (s.includes(question)) rl.output.write(s); };
  const answer = await new Promise((resolve) => rl.question(question, resolve));
  rl.close();
  if (hidden) process.stdout.write("\n");
  return answer.trim();
}

async function checkShippo(key) {
  if (!/^shippo_live_/.test(key)) return "that is not a live key (it should start with shippo_live_)";
  const res = await fetch("https://api.goshippo.com/addresses?results=1", { headers: { Authorization: `ShippoToken ${key}` } });
  return res.ok ? "" : `Shippo refused it (HTTP ${res.status})`;
}
async function checkCloudflareToken(token) {
  const res = await fetch("https://api.cloudflare.com/client/v4/user/tokens/verify", { headers: { Authorization: `Bearer ${token}` } });
  const body = await res.json().catch(() => ({}));
  return body?.result?.status === "active" ? "" : "Cloudflare says that token is not active";
}
async function checkTurnstileSecret(secret) {
  const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: new URLSearchParams({ secret, response: "rotation-check" }) });
  const codes = (await res.json().catch(() => ({})))["error-codes"] || [];
  return codes.includes("invalid-input-secret") ? "Cloudflare says that secret key is wrong" : "";
}

// wrangler.toml with the static MCP token turned off, or null if it is already off.
export function tomlWithLegacyOff(text) {
  return text.split(LEGACY_ON).length === 2 ? text.replace(LEGACY_ON, 'LEGACY_STATIC_TOKEN = "false"') : null;
}

// The Claude desktop config with its "kpital-os" server signing in through OAuth (mcp-remote
// registers itself and opens the approval page), or null if there is no such server.
export function desktopConfigWithOAuth(text) {
  const config = JSON.parse(text);
  const entry = config.mcpServers?.["kpital-os"];
  if (!entry) return null;
  config.mcpServers["kpital-os"] = { ...entry, command: "/bin/zsh", args: ["-lc", `exec /opt/homebrew/bin/npx -y mcp-remote ${MCP}/mcp`] };
  return `${JSON.stringify(config, null, 2)}\n`;
}

// After a deploy: /t/<token>/ links answer 410 and /mcp asks for OAuth. Retries while it spreads.
async function mcpIsOAuthOnly() {
  for (let i = 0; i < 8; i += 1) {
    const gone = await fetch(`${MCP}/t/rotation-check/mcp`, { method: "POST" }).then((r) => r.status).catch(() => 0);
    const challenge = await fetch(`${MCP}/mcp`, { method: "POST" })
      .then((r) => r.status === 401 && (r.headers.get("www-authenticate") || "").includes("resource_metadata"))
      .catch(() => false);
    if (gone === 410 && challenge) return true;
    spawnSync("sleep", ["5"]);
  }
  return false;
}

// The owner token the MCP worker uses (KPITAL_TOKEN): same claims as a login, longer life.
async function ownerAccount(env) {
  const client = new MongoClient(env.MONGODB_URI, { serverSelectionTimeoutMS: 15000 });
  try {
    await client.connect();
    const accounts = await client.db().collection("settings").find({}, { projection: { sessionEpoch: 1 } }).toArray();
    const account = accounts.length === 1 ? accounts[0] : accounts.find((a) => String(a._id) === String(env.STICK_DRIFT_ACCOUNT_ID));
    if (!account) fail("could not tell which account the MCP token is for");
    const how = accounts.length === 1 ? "the only account" : `the Stick Drift account (of ${accounts.length})`;
    return { accountId: String(account._id), epoch: account.sessionEpoch || 0, how };
  } finally {
    await client.close();
  }
}

async function main() {
  console.log(DRY ? "Dry run: checks everything and changes nothing." : "Rotating Kpital OS secrets.");

  step("Checking tools");
  must("gcloud", ["auth", "print-access-token"], {}, "gcloud sign-in");
  must("gh", ["auth", "status"], {}, "GitHub sign-in");
  must("npx", ["wrangler", "whoami"], { cwd: path.join(KPITAL, "mcp-server") }, "Cloudflare (wrangler) sign-in");
  must("kpital-label", ["status"], {}, "the label printer command");
  ok("gcloud, gh, wrangler and kpital-label are ready");

  step("Reading the current backend config");
  const oldText = must("gcloud", ["secrets", "versions", "access", "latest", `--secret=${SECRET}`, `--project=${PROJECT}`], {}, "reading the config");
  const oldEnv = YAML.parse(oldText).env_variables || {};
  ok(`${Object.keys(oldEnv).length} settings read`);

  const changes = { JWT_SECRET: randomBytes(48).toString("base64url") };
  const vapid = webpush.generateVAPIDKeys();
  changes.VAPID_PUBLIC_KEY = vapid.publicKey;
  changes.VAPID_PRIVATE_KEY = vapid.privateKey;

  const mcpToml = tomlWithLegacyOff(readFileSync(path.join(MCP_DIR, "wrangler.toml"), "utf8"));
  const desktopConfig = existsSync(DESKTOP_CONFIG) ? desktopConfigWithOAuth(readFileSync(DESKTOP_CONFIG, "utf8")) : null;

  step("Optional keys (press Enter to skip any of them)");
  const shippo = await ask("New Shippo live API key (Shippo > Settings > API), hidden: ", { hidden: true });
  if (shippo) {
    const problem = await checkShippo(shippo);
    if (problem) fail(`Shippo key: ${problem}`);
    changes.SHIPPO_API_KEY = shippo;
    ok("Shippo accepted the new key");
  }
  const cfToken = await ask("Cloudflare API token for publishing the two sites from CI, hidden: ", { hidden: true });
  if (cfToken) {
    const problem = await checkCloudflareToken(cfToken);
    if (problem) fail(problem);
    ok("Cloudflare token is active");
  }
  const siteKey = await ask("Turnstile site key for we-fix-stick-drift.com: ");
  if (siteKey) {
    const turnstileSecret = await ask("Turnstile secret key for the same widget, hidden: ", { hidden: true });
    const problem = turnstileSecret ? await checkTurnstileSecret(turnstileSecret) : "a site key needs its secret key";
    if (problem) fail(`Turnstile: ${problem}`);
    changes.STICK_DRIFT_TURNSTILE_SECRET = turnstileSecret;
    ok("Turnstile secret accepted");
  }
  let mcpSecret = "";
  if (mcpToml) {
    mcpSecret = await ask("New MCP access secret: you type it to approve each app that connects to Kpital (at least 12 characters), hidden: ", { hidden: true });
    if (mcpSecret) {
      if (mcpSecret.length < 12) fail("the MCP access secret needs at least 12 characters");
      if ((await ask("Type the MCP access secret again, hidden: ", { hidden: true })) !== mcpSecret) fail("the two MCP access secrets did not match");
      ok(`MCP will switch to OAuth only${desktopConfig ? ", and the Claude desktop app with it" : ""}`);
    }
  }

  step("Building the new config");
  const doc = YAML.parseDocument(oldText);
  for (const [key, value] of Object.entries(changes)) doc.setIn(["env_variables", key], value);
  const newText = doc.toString({ lineWidth: 0 });
  const parsedOld = YAML.parse(oldText);
  const parsedNew = YAML.parse(newText);
  for (const key of Object.keys(parsedOld)) {
    if (key === "env_variables") continue;
    if (JSON.stringify(parsedOld[key]) !== JSON.stringify(parsedNew[key])) fail(`the rewrite changed "${key}"`);
  }
  const newEnv = parsedNew.env_variables;
  for (const [key, value] of Object.entries(oldEnv)) {
    const expected = key in changes ? changes[key] : value;
    if (newEnv[key] !== expected) fail(`the rewrite changed ${key} unexpectedly`);
  }
  ok(`changing: ${Object.keys(changes).join(", ")}; everything else is identical`);

  // mint-token prints {"token", "shop"}: the JSON kpital-label setup reads.
  const printerSetup = must("node", [path.join(KPITAL, "label-printer/setup/mint-token.mjs")], { input: newText }, "minting the printer token");
  const printerToken = JSON.parse(printerSetup).token;
  const { accountId, epoch, how } = await ownerAccount(newEnv);
  const mcpToken = jwt.sign({ role: "owner", accountId, se: epoch }, changes.JWT_SECRET, { expiresIn: "365d" });
  for (const token of [printerToken, mcpToken]) jwt.verify(token, changes.JWT_SECRET);
  ok(`new printer and MCP tokens minted and verified with the new key (MCP token is for ${how})`);
  ok(mcpToml ? `MCP switch-over ready (static token is on; Claude desktop config ${desktopConfig ? "found" : "not found, skipped"})` : "MCP is already OAuth only");

  if (DRY) {
    console.log("\nDry run finished: all checks passed and nothing was changed.");
    return;
  }

  console.log("\nThis signs you out of Kpital OS on every device (log in again as usual).");
  if ((await ask("Go ahead? [y/N] ")).toLowerCase() !== "y") fail("you chose not to go ahead; nothing was changed");

  if (siteKey) {
    // The site goes first: it starts sending Turnstile tokens, which the API ignores until
    // its secret is live, so no order is ever refused in between.
    step("Publishing the Stick Drift site with the Turnstile site key");
    const envFile = path.join(STICK_DRIFT, ".env.production");
    const lines = readFileSync(envFile, "utf8").split("\n").filter((l) => !l.startsWith("NEXT_PUBLIC_TURNSTILE_SITE_KEY="));
    writeFileSync(envFile, `${lines.join("\n").trimEnd()}\nNEXT_PUBLIC_TURNSTILE_SITE_KEY=${siteKey}\n`);
    must("npm", ["run", "deploy"], { cwd: STICK_DRIFT }, "publishing the Stick Drift site");
    ok("site published");
  }

  step("Uploading the new config to Secret Manager");
  must("gcloud", ["secrets", "versions", "add", SECRET, `--project=${PROJECT}`, "--data-file=-"], { input: newText }, "uploading the config");
  ok("new version added (the previous one is kept)");

  step("Redeploying the backend through CI (tests, then deploy: about 6 minutes)");
  const runId = must("gh", ["run", "list", "-R", BACKEND_REPO, "--workflow", "ci.yml", "--branch", "main", "--status", "success", "--limit", "1", "--json", "databaseId", "--jq", ".[0].databaseId"], {}, "finding the last deploy");
  must("gh", ["run", "rerun", runId, "-R", BACKEND_REPO], {}, "starting the deploy");
  spawnSync("sleep", ["10"]);
  const watched = run("gh", ["run", "watch", runId, "-R", BACKEND_REPO, "--exit-status", "--interval", "20"]);
  const liveKey = await fetch(`${API}/push/vapid-public-key`).then((r) => r.json()).then((b) => b.publicKey).catch(() => "");
  if (!watched.ok || liveKey !== changes.VAPID_PUBLIC_KEY) {
    run("gcloud", ["secrets", "versions", "add", SECRET, `--project=${PROJECT}`, "--data-file=-"], { input: oldText });
    fail("the backend did not come up with the new config. The previous config was put back, so the next deploy uses it again; nothing else was changed.");
  }
  ok("backend is live with the new keys");

  step("Label printer");
  must("kpital-label", ["setup"], { input: printerSetup }, "saving the printer token");
  ok(run("kpital-label", ["check"]).ok ? "printer token saved and accepted by the API" : "printer token saved (check it with: kpital-label check)");

  step("MCP worker");
  const status = await fetch(`${API}/auth/status`, { headers: { Authorization: `Bearer ${mcpToken}` } }).then((r) => r.json()).catch(() => ({}));
  if (!status.authenticated) fail("the API did not accept the new MCP token; the MCP keeps its old (now invalid) token until you log in from it");
  must("npx", ["wrangler", "secret", "put", "KPITAL_TOKEN"], { input: mcpToken, cwd: path.join(KPITAL, "mcp-server") }, "saving KPITAL_TOKEN");
  ok("MCP worker has a new token the API accepts");

  if (mcpSecret) {
    step("Switching the MCP to OAuth only");
    const tomlPath = path.join(MCP_DIR, "wrangler.toml");
    const tomlOld = readFileSync(tomlPath, "utf8");
    writeFileSync(tomlPath, mcpToml);
    if (!run("npx", ["wrangler", "deploy"], { cwd: MCP_DIR }).ok) {
      writeFileSync(tomlPath, tomlOld);
      fail("deploying the MCP worker failed, so it still runs as before (static token on, old access secret).");
    }
    must("npx", ["wrangler", "secret", "put", "MCP_ACCESS_TOKEN"], { input: mcpSecret, cwd: MCP_DIR },
      "saving the access secret (the MCP is already OAuth only; set it with: npx wrangler secret put MCP_ACCESS_TOKEN)");
    if (!(await mcpIsOAuthOnly())) fail("the MCP does not answer as OAuth only yet; check https://mcp.kpitaltech.com/mcp");
    ok("static token off; apps now connect with OAuth and your new secret");
    must("git", ["commit", "-q", "-m", "Turn off the static MCP token (OAuth only)", "--", "wrangler.toml"], { cwd: MCP_DIR }, "committing wrangler.toml");
    must("git", ["push", "-q", "origin", "main"], { cwd: MCP_DIR }, "pushing wrangler.toml");
    if (desktopConfig) {
      writeFileSync(`${DESKTOP_CONFIG}.before-oauth`, readFileSync(DESKTOP_CONFIG, "utf8"));
      writeFileSync(DESKTOP_CONFIG, desktopConfig);
      ok("Claude desktop app's Kpital connection now signs in with OAuth (old config kept as claude_desktop_config.json.before-oauth)");
    }
  }

  if (cfToken) {
    step("CI publishing for the consoles and Stick Drift sites");
    for (const repo of SITE_REPOS) must("gh", ["secret", "set", "CLOUDFLARE_API_TOKEN", "-R", repo], { input: cfToken }, `setting the token on ${repo}`);
    ok("both repos can now publish on push to main");
  }
  if (siteKey) {
    must("git", ["commit", "-q", "-m", "Turnstile site key for the order form", "--", ".env.production"], { cwd: STICK_DRIFT }, "committing the site key");
    must("git", ["push", "-q", "origin", "main"], { cwd: STICK_DRIFT }, "pushing the site key");
    ok("Turnstile site key committed");
  }

  if (existsSync(TRASHED) && (await ask("\nDelete the old secret copies and backups from the Trash for good? [y/N] ")).toLowerCase() === "y") {
    rmSync(TRASHED, { recursive: true, force: true });
    ok("deleted");
  }

  console.log(`\nDone. Log in to Kpital OS again on your devices; each one re-subscribes to notifications the next time the app opens.${shippo ? "\nIn Shippo, delete the old API key." : ""}`);
  if (mcpSecret) {
    console.log(`
Reconnect the apps that use the Kpital MCP (the old connections stopped working):
  - Claude desktop: quit and reopen it. A browser page asks to connect Kpital: type your new MCP access secret.
    (If Kpital still shows an error after approving, reopen Claude once more.)
  - claude.ai (also covers the phone app): Settings > Connectors > remove the old Kpital connector, then
    Add custom connector with ${MCP}/mcp and approve it with the same secret.`);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main().catch((err) => fail(err?.message || String(err)));
