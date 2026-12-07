// Keeps source files small: fails above MAX_LINES, warns above WARN_LINES.
// Tests are not counted. Usage: node scripts/check-file-size.mjs <dir>...
import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join } from "node:path";

const MAX_LINES = 400;
const WARN_LINES = 300;
const EXTENSIONS = new Set([".js", ".mjs", ".ts", ".tsx"]);
const SKIP_DIRS = new Set(["node_modules", ".next", ".wrangler", "dist", "coverage"]);
const isTest = (name) => /\.(test|spec)\.[jt]sx?$/.test(name);

function* sourceFiles(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (!SKIP_DIRS.has(name) && name !== "__tests__") yield* sourceFiles(path);
    } else if (EXTENSIONS.has(extname(name)) && !isTest(name) && !name.endsWith(".d.ts")) {
      yield path;
    }
  }
}

const lineCount = (path) => readFileSync(path, "utf8").split("\n").length;

const roots = process.argv.slice(2);
const sized = roots.flatMap((root) => [...sourceFiles(root)]).map((path) => ({ path, lines: lineCount(path) }));
const tooBig = sized.filter((file) => file.lines > MAX_LINES);
const large = sized.filter((file) => file.lines > WARN_LINES && file.lines <= MAX_LINES);

for (const file of large) console.warn(`warn: ${file.path} has ${file.lines} lines (aim for under ${WARN_LINES})`);
for (const file of tooBig) console.error(`error: ${file.path} has ${file.lines} lines (limit ${MAX_LINES}). Split it.`);
if (tooBig.length) process.exit(1);
console.log(`File sizes OK: ${sized.length} files, none over ${MAX_LINES} lines.`);
