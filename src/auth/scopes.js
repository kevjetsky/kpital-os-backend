// What a scoped token may do.
//
// The owner's own sign-in carries no scope and may use every route. Machines
// that only need a few calls get a token with a `scope` claim instead, so a
// token lifted from one of them cannot read the books. The label printer, for
// example, lists Stick Drift work orders, reads one, adds a note and fetches a
// label PDF, and nothing else.
//
// Checked in requireAuth against the request's own path, before any route
// runs, so a new route is closed to scoped tokens until it is listed here.
// Anything unlisted (another method, path, case or a scope this file does not
// know) is refused.

const WORK_ORDER = "[A-Za-z0-9-]+";

export const SCOPES = {
  "stickdrift:printer": [
    ["GET", /^\/api\/stick-drift\/work-orders$/],
    ["GET", new RegExp(`^/api/stick-drift/work-orders/${WORK_ORDER}$`)],
    ["POST", new RegExp(`^/api/stick-drift/work-orders/${WORK_ORDER}/notes$`)],
    ["GET", new RegExp(`^/api/stick-drift/work-orders/${WORK_ORDER}/(label|return-label)\\.pdf$`)]
  ]
};

/** Whether a token with these scopes may make this request. No scope means the owner. */
export function scopeAllows(scope, method, originalUrl) {
  if (scope === undefined) return true;
  if (!Array.isArray(scope) || scope.length === 0) return false;
  const path = String(originalUrl || "").split("?")[0];
  return scope.some((name) =>
    (Object.hasOwn(SCOPES, name) ? SCOPES[name] : []).some(([allowed, pattern]) => allowed === method && pattern.test(path))
  );
}
