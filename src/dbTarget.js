// Which database a process is about to use, and the check that keeps a local
// run off a shared one.
//
// A laptop's .env once pointed at the production cluster, so `npm run dev`,
// the trial scripts and the migrations all wrote to real records without
// saying so. Outside production, the API now starts only on a database on
// this machine (or the in-memory one) unless ALLOW_REMOTE_DB=true says a
// remote one is meant. Scripts that are run against production on purpose
// use confirmDatabaseTarget() instead, which names the host and asks for it
// back.

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "0.0.0.0"]);

/** The host part of a MongoDB connection string, without credentials ("" when unreadable). */
export function databaseHost(uri) {
  const match = String(uri || "").match(/^mongodb(?:\+srv)?:\/\/(?:[^@/]*@)?([^/?]+)/i);
  if (!match) return "";
  // A replica set lists several hosts; the first one names it well enough.
  return match[1].split(",")[0].replace(/:\d+$/, "").toLowerCase();
}

export function isLocalDatabase(uri) {
  const host = databaseHost(uri);
  return LOCAL_HOSTS.has(host) || host.endsWith(".localhost");
}

/**
 * Throws when a non-production process is pointed at a remote database
 * without ALLOW_REMOTE_DB=true.
 */
export function assertSafeDatabase(uri, env = process.env) {
  if (env.NODE_ENV === "production") return;
  if (isLocalDatabase(uri)) return;
  if (String(env.ALLOW_REMOTE_DB || "").toLowerCase() === "true") return;
  throw new Error(
    `Refusing to start: MONGODB_URI points at ${databaseHost(uri) || "a remote host"}, which is not on this machine. ` +
      "Use a local or in-memory database for development (USE_MEMORY_DB=true), " +
      "or set ALLOW_REMOTE_DB=true if a remote database is really meant."
  );
}

/**
 * For one-off scripts (migrations, backup, restore). A database on this
 * machine is used as is; a remote one must be named back in CONFIRM_DB_HOST,
 * so a script never writes to a shared database by accident.
 */
export function confirmDatabaseTarget(uri, env = process.env) {
  if (!uri) throw new Error("MONGODB_URI is required");
  const host = databaseHost(uri);
  if (isLocalDatabase(uri)) return host;
  if (String(env.CONFIRM_DB_HOST || "").trim().toLowerCase() === host) {
    console.log(`Using database at ${host}.`);
    return host;
  }
  throw new Error(
    `This script would use the database at ${host}. If that is right, run it again with CONFIRM_DB_HOST=${host}`
  );
}
