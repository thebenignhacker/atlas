import { test, after, type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { builtinModules } from "node:module";
import os from "node:os";
import path from "node:path";

/**
 * A public page reads one file, public-snapshot.json, through one module that
 * checks its shape first (lib/public-artefact.ts). These cells hold the pages
 * to that:
 *
 *  (a) every import of every file under app/ and components/ is followed to
 *      the end, type-only ones included; a path to the store's modules or to
 *      the database package fails, and the chain is printed;
 *  (b) each page imports the loader, and no page or component imports a node
 *      built-in or a .json file;
 *  (c) the loader takes the root file and a build of the synthetic control
 *      store, and refuses every other shape with a neutral sentence;
 *  (d) the trace catches each kind of path on a folder of made-up files.
 *
 * Each refused name is built from parts, so this file never names one.
 */

const ROOT = process.cwd();
const START_DIRS = ["app", "components"];
const REFUSED_FILES = [
  ["lib", "db.ts"],
  ["lib", "queries.ts"],
  ["lib", "snapshot.ts"],
].map((p) => p.join("/"));
const DB_PACKAGE = ["better", "sqlite3"].join("-");
const LOADER = ["lib", "public-artefact.ts"].join("/");
const PAGES = [
  "app/page.tsx",
  "app/activity/page.tsx",
  "app/context/page.tsx",
  "app/usage/page.tsx",
  "app/repo/[slug]/page.tsx",
];
/** Source files under app/ and components/ today; fewer means the walk missed some. */
const MIN_STARTS = 23;

const dirs: string[] = [];
after(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

function tempDir(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-boundary-"));
  dirs.push(d);
  return d;
}

const rel = (root: string, f: string) => path.relative(root, f).split(path.sep).join("/");
const isSource = (f: string) => /\.tsx?$/.test(f);

function walk(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== "node_modules" && e.name !== ".next") out.push(...walk(p));
    } else out.push(p);
  }
  return out;
}

/** Import, export from, side-effect import, dynamic import and require (as test/config/bundle-files.test.ts). */
const SPEC = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)["'`]([^"'`]+)["'`]/g;

interface Spec {
  spec: string;
  line: number;
}

function specifiers(src: string): Spec[] {
  const out: Spec[] = [];
  for (const m of src.matchAll(SPEC)) {
    const line = src.slice(0, m.index).split("\n").length;
    out.push({ spec: m[1], line });
  }
  return out;
}

const isLocal = (spec: string) => spec.startsWith("@/") || spec.startsWith(".");
const isDbPackage = (spec: string) => spec === DB_PACKAGE || spec.startsWith(DB_PACKAGE + "/");

/** The file a relative or `@/` specifier names, or null when none exists. */
function resolveLocal(root: string, file: string, spec: string): string | null {
  const base = spec.startsWith("@/")
    ? path.join(root, spec.slice(2))
    : path.resolve(path.dirname(file), spec);
  for (const c of [base, base + ".ts", base + ".tsx", path.join(base, "index.ts"), path.join(base, "index.tsx")]) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
  }
  return null;
}

interface Link {
  file: string;
  line: number;
}

interface Finding {
  start: string;
  target: string;
  chain: string;
}

interface Trace {
  starts: string[];
  filesRead: string[];
  unresolved: string[];
  findings: Finding[];
}

/** Follow every local import from each source file under the start folders, to the end. */
function trace(root: string): Trace {
  const starts = START_DIRS.flatMap((d) => walk(path.join(root, d)))
    .filter(isSource)
    .map((f) => rel(root, f))
    .sort();
  const read = new Map<string, Spec[]>();
  const specsOf = (r: string) => {
    let s = read.get(r);
    if (!s) {
      s = specifiers(fs.readFileSync(path.join(root, r), "utf8"));
      read.set(r, s);
    }
    return s;
  };
  const unresolved = new Set<string>();
  const findings: Finding[] = [];

  for (const start of starts) {
    // Breadth first, so each target is reported by its shortest chain.
    const via = new Map<string, Link | null>([[start, null]]);
    const queue = [start];
    while (queue.length) {
      const cur = queue.shift()!;
      if (!isSource(cur)) continue; // a style sheet or another kind of file ends the path
      for (const { spec, line } of specsOf(cur)) {
        if (!isLocal(spec)) continue;
        const hit = resolveLocal(root, path.join(root, cur), spec);
        if (!hit) {
          unresolved.add(`${cur} line ${line}: ${spec}`);
          continue;
        }
        const r = rel(root, hit);
        if (via.has(r)) continue;
        via.set(r, { file: cur, line });
        queue.push(r);
      }
    }
    // The three named modules first, in name order, then any other file that imports the package.
    const rank = (r: string) => (REFUSED_FILES.includes(r) ? 0 : 1);
    const reached = [...via.keys()].sort((a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0));
    for (const r of reached) {
      if (!isSource(r)) continue;
      const pkg = specsOf(r).find((s) => isDbPackage(s.spec));
      if (!REFUSED_FILES.includes(r) && !pkg) continue;
      const links: string[] = [];
      let at = r;
      for (let l = via.get(at); l; l = via.get(at)) {
        links.unshift(`${l.file} line ${l.line}`);
        at = l.file;
      }
      const tail = pkg ? `${r} (imports ${pkg.spec} at line ${pkg.line})` : r;
      findings.push({ start, target: r, chain: [...links, tail].join(" -> ") });
    }
  }
  return { starts, filesRead: [...read.keys()].sort(), unresolved: [...unresolved].sort(), findings };
}

function report(t: TestContext, name: string, tr: Trace) {
  const reaching = new Set(tr.findings.map((f) => f.start));
  t.diagnostic(`${name}: files read ${tr.filesRead.length}`);
  t.diagnostic(`${name}: starting files ${tr.starts.length}, reaching a refused target ${reaching.size}`);
  for (const f of tr.findings) t.diagnostic(`${name}: ${f.chain}`);
}

test("(a) no file under app/ or components/ reaches the store, the query module, the snapshot module or the database package", (t) => {
  const tr = trace(ROOT);
  report(t, "tree", tr);
  assert.ok(
    tr.starts.length >= MIN_STARTS,
    `expected at least ${MIN_STARTS} source files under app/ and components/, found ${tr.starts.length}`
  );
  assert.deepEqual(tr.unresolved, [], `specifiers that resolve to no file:\n${tr.unresolved.join("\n")}`);
  assert.deepEqual(
    tr.findings.map((f) => f.chain),
    [],
    `paths to a refused target:\n${tr.findings.map((f) => f.chain).join("\n")}`
  );
});

test("(b) each page imports the loader, and no page or component imports a node built-in or a .json file", () => {
  const missing = PAGES.filter((p) => {
    const file = path.join(ROOT, p);
    return !specifiers(fs.readFileSync(file, "utf8")).some((s) => {
      if (!isLocal(s.spec)) return false;
      const hit = resolveLocal(ROOT, file, s.spec);
      return hit !== null && rel(ROOT, hit) === LOADER;
    });
  });
  assert.deepEqual(missing, [], `pages that do not import ${LOADER}`);

  const builtins = new Set(builtinModules);
  const found: string[] = [];
  for (const f of START_DIRS.flatMap((d) => walk(path.join(ROOT, d))).filter(isSource)) {
    for (const { spec, line } of specifiers(fs.readFileSync(f, "utf8"))) {
      const bare = spec.split("/")[0];
      if (spec.startsWith("node:") || builtins.has(spec) || builtins.has(bare)) {
        found.push(`${rel(ROOT, f)} line ${line} imports the built-in ${spec}`);
      }
      if (/\.json$/.test(spec)) found.push(`${rel(ROOT, f)} line ${line} imports ${spec}`);
    }
  }
  assert.deepEqual(found, []);
});

type Loader = {
  checkPublicArtefact: (value: unknown) => Record<string, unknown>;
  readPublicArtefact: (file?: string) => Record<string, unknown>;
};

const REQUIRED = [
  "generatedAt",
  "stats",
  "repos",
  "activity",
  "summaries",
  "contextCards",
  "contextMetrics",
  "usage",
  "freshness",
];

/** A value of the wrong kind for each key. */
function wrongKind(key: string): unknown {
  if (key === "generatedAt") return 1;
  if (key === "repos" || key === "activity" || key === "contextCards") return {};
  return [];
}

function refusal(fn: () => unknown): Error {
  try {
    fn();
  } catch (e) {
    assert.ok(e instanceof Error, "a refusal is an Error");
    return e;
  }
  assert.fail("expected a refusal");
}

test("(c) the loader takes the published file and the control build, and refuses every other shape", async () => {
  const { checkPublicArtefact, readPublicArtefact } = (await import(
    "@/lib/public-artefact"
  )) as unknown as Loader;

  // The root file, found by the loader itself.
  const root = readPublicArtefact();
  assert.deepEqual(Object.keys(root).sort(), [...REQUIRED].sort());

  // A build of the synthetic control store, after a JSON round trip.
  const snapshotPath = ["@/lib", "snapshot"].join("/");
  const { generatePublicSnapshot } = (await import(snapshotPath)) as {
    generatePublicSnapshot: (source: { db: unknown; config: unknown }) => unknown;
  };
  const { controlInput } = await import("../publish/fixture");
  const control = controlInput();
  let built: Record<string, unknown>;
  try {
    built = JSON.parse(
      JSON.stringify(generatePublicSnapshot({ db: control.db, config: control.config }))
    ) as Record<string, unknown>;
  } finally {
    control.db.close();
  }
  const dir = tempDir();
  const builtFile = path.join(dir, "control-build.json");
  fs.writeFileSync(builtFile, JSON.stringify(built));
  const fromBuild = readPublicArtefact(builtFile);
  for (const k of REQUIRED) assert.ok(k in fromBuild, `the control build has ${k}`);
  assert.deepEqual(checkPublicArtefact(built), fromBuild);

  const messages: string[] = [];
  const refuse = (value: unknown, pattern: RegExp, name = "shape.json", raw = false) => {
    const file = path.join(dir, name);
    fs.writeFileSync(file, raw ? String(value) : JSON.stringify(value));
    const e = refusal(() => readPublicArtefact(file));
    assert.match(e.message, pattern);
    assert.ok(e.message.includes(name), `the message names ${name}: ${e.message}`);
    messages.push(e.message);
    return e;
  };

  // Not a plain object.
  for (const v of [[], null, "text", 3]) {
    messages.push(refusal(() => checkPublicArtefact(v)).message);
    refuse(v, /object/);
  }

  // A made-up top key, named.
  refuse({ ...built, tidewaterLedger: 1 }, /"tidewaterLedger"/);

  // Each required key removed in turn, named; then each of the wrong kind.
  for (const k of REQUIRED) {
    const without = { ...built };
    delete without[k];
    refuse(without, new RegExp(`"${k}"`));
    refuse({ ...built, [k]: wrongKind(k) }, new RegExp(`"${k}"`));
  }
  refuse({ ...built, summaryDates: [] }, /"summaryDates"/);

  // An absent file, and text that is not JSON (its content is not echoed).
  const absent = path.join(dir, "absent.json");
  messages.push(refusal(() => readPublicArtefact(absent)).message);
  assert.match(messages[messages.length - 1], /absent\.json/);
  const notJson = refuse("quillmoss {", /JSON/, "broken.json", true);
  assert.ok(!notJson.message.includes("quillmoss"), "no content of the file in the message");

  for (const m of messages) {
    assert.ok(!m.includes(dir), `no local path in: ${m}`);
    assert.ok(!m.includes(os.tmpdir()), `no local path in: ${m}`);
    assert.ok(!m.includes(ROOT), `no local path in: ${m}`);
    assert.ok(!m.includes("\n"), `one sentence: ${m}`);
  }
});

test("(d) the trace catches each kind of path on made-up files, and passes a clean page", (t) => {
  const dir = tempDir();
  const files: Record<string, string> = {
    // Through a component and a relative import.
    "app/lantern/page.tsx": `import { Widget } from "@/components/Widget";\nexport default Widget;\n`,
    "components/Widget.tsx": `import { store } from "../lib/db";\nexport const Widget = () => store;\n`,
    [REFUSED_FILES[0]]: `export const store = 1;\n`,
    // A type-only import.
    "app/harbour/page.tsx": `import type { Row } from "@/lib/queries";\nexport default function P(r: Row) { return r; }\n`,
    [REFUSED_FILES[1]]: `export type Row = { id: string };\n`,
    // An index file.
    "app/marsh/page.tsx": `import { helper } from "@/lib/helpers";\nexport default helper;\n`,
    "lib/helpers/index.ts": `export * from "../snapshot";\nexport const helper = 1;\n`,
    [REFUSED_FILES[2]]: `export const snap = 1;\n`,
    // A direct import of the package.
    "app/ferry/page.tsx": `const raw = require("@/lib/raw");\nexport default raw;\n`,
    "lib/raw.ts": `import Database from "${DB_PACKAGE}";\nexport default Database;\n`,
    // The clean page.
    "app/clean/page.tsx": `import "./clean.css";\nimport { safe } from "@/lib/safe";\nexport default safe;\n`,
    "app/clean/clean.css": `body { margin: 0; }\n`,
    "lib/safe.ts": `export const safe = 1;\n`,
  };
  for (const [name, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), body);
  }
  const tr = trace(dir);
  report(t, "control", tr);
  assert.deepEqual(tr.unresolved, []);
  const chains = tr.findings.map((f) => f.chain);
  assert.deepEqual(chains, [
    `app/ferry/page.tsx line 1 -> lib/raw.ts (imports ${DB_PACKAGE} at line 1)`,
    `app/harbour/page.tsx line 1 -> ${REFUSED_FILES[1]}`,
    `app/lantern/page.tsx line 1 -> components/Widget.tsx line 1 -> ${REFUSED_FILES[0]}`,
    `app/marsh/page.tsx line 1 -> lib/helpers/index.ts line 1 -> ${REFUSED_FILES[2]}`,
    `components/Widget.tsx line 1 -> ${REFUSED_FILES[0]}`,
  ]);
  assert.ok(!tr.findings.some((f) => f.start === "app/clean/page.tsx"), "the clean page is not caught");
  assert.ok(tr.filesRead.includes("lib/safe.ts") && !tr.filesRead.includes("app/clean/clean.css"));

  // A specifier that resolves to no file is reported.
  fs.writeFileSync(path.join(dir, "app/clean/page.tsx"), `import { gone } from "@/lib/gone";\nexport default gone;\n`);
  assert.deepEqual(trace(dir).unresolved, ["app/clean/page.tsx line 1: @/lib/gone"]);
});
