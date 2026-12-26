import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkPublicArtefact } from "@/lib/public-artefact";
import { GIT_ENV } from "../git/env";

/**
 * docs/design/public-pages.md is a plan made from an inventory, so the
 * inventory is held to the tree it describes:
 *
 *  - every page the plan names is a page under app/, and every page under
 *    app/ (each page.tsx and not-found.tsx) has a row in the plan's page table;
 *  - every snapshot field the plan names is in public-snapshot.json, and every
 *    field of that file has a row in the plan's field table;
 *  - every file the plan names by its path exists.
 *
 * How the plan writes a name, all in code spans:
 *  - a page by its address, with a leading slash: `/repo/[slug]`. A query or a
 *    fragment after it is not part of the address;
 *  - a field by its path from the top of the file. `[]` after a name is "each
 *    item of this array" and `{}` is "each key of this map":
 *    `repos[].stars`, `freshness{}.dataAt`;
 *  - a file by its path from the repository root: `app/page.tsx`.
 *
 * The reserved-word check of test/content/internal-words.test.ts reads every
 * tracked text file; the last test here holds the plan to being one.
 */

const ROOT = process.cwd();
const PLAN = "docs/design/public-pages.md";
const PAGES_HEADING = "### Pages";
const FIELDS_HEADING = "### Snapshot fields";
const READERS_HEADING = "### First screen, reader by reader";
const ALLOWED_LABEL = "Keys the loader allows that the file on main does not hold:";
const NONE_TODAY = "none today";
const TREE_DIRS = ["app", "bin", "components", "docs", "lib", "scripts", "test"];

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

// ---- reading the plan -------------------------------------------------------

/** The text under `heading`, up to the next heading of the same or a higher level. */
function sectionOf(plan: string, heading: string): string {
  const lines = plan.split("\n");
  const start = lines.indexOf(heading);
  if (start === -1) return "";
  const level = heading.split(" ")[0].length;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^#{1,6} /.test(l) && l.split(" ")[0].length <= level);
  return (end === -1 ? rest : rest.slice(0, end)).join("\n");
}

/** The cells of every table row in `text`, without header and rule rows. */
function tableRows(text: string): string[][] {
  const rows: string[][] = [];
  let header = true;
  for (const line of text.split("\n")) {
    if (!line.startsWith("|")) {
      header = true;
      continue;
    }
    const cells = line.replace(/^\|/, "").replace(/\|\s*$/, "").split("|").map((c) => c.trim());
    if (header) {
      header = false;
      continue;
    }
    if (cells.every((c) => /^:?-+:?$/.test(c))) continue;
    rows.push(cells);
  }
  return rows;
}

function codeSpans(text: string): string[] {
  return [...text.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]);
}

const firstSpan = (cell: string | undefined): string | null => codeSpans(cell ?? "")[0] ?? null;

// ---- pages ------------------------------------------------------------------

function walk(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

/** Every page file under app/, as a path from the root: each page.tsx and not-found.tsx. */
function pageFiles(root: string): string[] {
  return walk(path.join(root, "app"))
    .filter((f) => ["page.tsx", "not-found.tsx"].includes(path.basename(f)))
    .map((f) => path.relative(root, f).split(path.sep).join("/"))
    .sort();
}

/** The address a page.tsx answers: `app/repo/[slug]/page.tsx` is `/repo/[slug]`. */
function routeOf(file: string): string | null {
  if (path.posix.basename(file) !== "page.tsx") return null;
  const dir = path.posix.dirname(file).replace(/^app\/?/, "");
  return "/" + dir;
}

/** What is wrong between the plan's pages and the pages under `root`. */
function pageProblems(plan: string, root: string): string[] {
  const problems: string[] = [];
  const onMain = pageFiles(root);
  const routes = new Set(onMain.map(routeOf).filter((r): r is string => r !== null));

  const rows = tableRows(sectionOf(plan, PAGES_HEADING));
  if (rows.length === 0) problems.push(`the plan has no table under "${PAGES_HEADING}"`);
  const named = new Set<string>();
  for (const cells of rows) {
    const file = firstSpan(cells[1]);
    if (!file) {
      problems.push(`a page row names no file: ${cells.join(" | ").slice(0, 80)}`);
      continue;
    }
    if (named.has(file)) problems.push(`the page table names ${file} twice`);
    named.add(file);
    if (!onMain.includes(file)) {
      problems.push(`the plan names the page ${file}, which is not a page under app/`);
      continue;
    }
    const route = routeOf(file);
    const stated = firstSpan(cells[0]);
    if (route !== null && stated !== route) problems.push(`${file} answers ${route}, and its row says ${stated ?? "nothing"}`);
  }
  for (const file of onMain) {
    if (!named.has(file)) problems.push(`the plan's page table does not name ${file}`);
  }

  for (const span of codeSpans(plan)) {
    if (span.startsWith("/")) {
      const address = span.split(/[?#]/)[0];
      if (!routes.has(address)) problems.push(`the plan names the address ${span}, which no page under app/ answers`);
    } else if (TREE_DIRS.some((d) => span.startsWith(d + "/")) && !/[\s*<>]/.test(span)) {
      if (!fs.existsSync(path.join(root, span))) problems.push(`the plan names the file ${span}, which does not exist`);
    }
  }
  return problems;
}

// ---- snapshot fields --------------------------------------------------------

const EACH = "[]";
const ANY_KEY = "{}";
const FIELD_PATH = /^[A-Za-z0-9_]+(\[\]|\{\})?(\.[A-Za-z0-9_]+(\[\]|\{\})?)*$/;

/** `repos[].signals.attention[]` as `repos`, `[]`, `signals`, `attention`, `[]`. */
function tokens(fieldPath: string): string[] {
  const out: string[] = [];
  for (const segment of fieldPath.split(".")) {
    const m = /^([A-Za-z0-9_]+)(\[\]|\{\})?$/.exec(segment);
    if (!m) return [];
    out.push(m[1]);
    if (m[2]) out.push(m[2]);
  }
  return out;
}

interface Shape {
  /** Every node of the file, as tokens: objects, arrays and values alike. */
  nodes: string[][];
  /** The nodes with nothing under them: a value, an empty object, an array with no object in it. */
  leaves: string[][];
}

function shapeOf(value: Json): Shape {
  const nodes = new Map<string, string[]>();
  const leaves = new Map<string, string[]>();
  const visit = (v: Json, at: string[]) => {
    const key = at.join("\u0000");
    if (at.length > 0) nodes.set(key, at);
    if (Array.isArray(v)) {
      const each = [...at, EACH];
      nodes.set(each.join("\u0000"), each);
      const objects = v.filter((x) => typeof x === "object" && x !== null);
      if (objects.length === 0) leaves.set(each.join("\u0000"), each);
      else for (const x of objects) visit(x, each);
    } else if (typeof v === "object" && v !== null) {
      const keys = Object.keys(v);
      if (keys.length === 0) leaves.set(key, at);
      else for (const k of keys) visit(v[k], [...at, k]);
    } else {
      leaves.set(key, at);
    }
  };
  visit(value, []);
  return { nodes: [...nodes.values()], leaves: [...leaves.values()] };
}

/** Whether a field path of the plan describes a node of the file: `{}` stands for any one key. */
function describes(planTokens: string[], node: string[]): boolean {
  if (planTokens.length !== node.length) return false;
  return planTokens.every((t, i) => (t === ANY_KEY ? node[i] !== EACH : t === node[i]));
}

/** A node of the file written as the plan would write it. */
const written = (node: string[]): string =>
  node.reduce((s, t) => (t === EACH ? s + EACH : s === "" ? t : s + "." + t), "");

/** What is wrong between the plan's snapshot fields and the parsed file. */
function fieldProblems(plan: string, snapshot: Json): string[] {
  const problems: string[] = [];
  if (typeof snapshot !== "object" || snapshot === null || Array.isArray(snapshot)) return ["the file is not a JSON object"];
  const shape = shapeOf(snapshot);
  const topLevel = new Set(Object.keys(snapshot));
  const exists = (t: string[]) => t.length > 0 && shape.nodes.some((n) => describes(t, n));

  const rows = tableRows(sectionOf(plan, FIELDS_HEADING));
  if (rows.length === 0) problems.push(`the plan has no table under "${FIELDS_HEADING}"`);
  const inTable: string[][] = [];
  const seen = new Set<string>();
  for (const cells of rows) {
    const field = firstSpan(cells[0]);
    if (!field || !FIELD_PATH.test(field)) {
      problems.push(`a field row names no field path: ${cells.join(" | ").slice(0, 80)}`);
      continue;
    }
    if (seen.has(field)) problems.push(`the field table names ${field} twice`);
    seen.add(field);
    const t = tokens(field);
    if (!exists(t)) problems.push(`the plan names the field ${field}, which the file does not hold`);
    else inTable.push(t);
  }
  for (const leaf of shape.leaves) {
    if (!inTable.some((t) => describes(t, leaf))) problems.push(`the plan's field table does not name ${written(leaf)}`);
  }

  // Anywhere else in the plan, a path that starts at a top-level key of the file is a field too.
  for (const span of codeSpans(plan)) {
    if (!FIELD_PATH.test(span) || seen.has(span)) continue;
    const t = tokens(span);
    if (topLevel.has(t[0]) && !exists(t)) problems.push(`the plan names the field ${span}, which the file does not hold`);
  }
  return problems;
}

/** The keys the plan lists as allowed by the loader and absent from the file. */
function allowedAbsentKeys(plan: string): string[] {
  const line = plan.split("\n").find((l) => l.includes(ALLOWED_LABEL));
  return line ? codeSpans(line.slice(line.indexOf(ALLOWED_LABEL))) : [];
}

/** Whether the loader takes a file that carries `key` at its top level. */
function loaderAllows(snapshot: Json, key: string): boolean {
  if (typeof snapshot !== "object" || snapshot === null || Array.isArray(snapshot)) return false;
  try {
    checkPublicArtefact({ ...snapshot, [key]: {} });
    return true;
  } catch (e) {
    return !(e instanceof Error && e.message.includes("does not carry"));
  }
}

// ---- the tests --------------------------------------------------------------

const plan = fs.readFileSync(path.join(ROOT, PLAN), "utf8");
const snapshot = JSON.parse(fs.readFileSync(path.join(ROOT, "public-snapshot.json"), "utf8")) as Json;

test("every page the plan names is a page under app/, and every page under app/ is in the plan", () => {
  const files = pageFiles(ROOT);
  console.log(`pages under app/: ${files.length}, page rows in the plan: ${tableRows(sectionOf(plan, PAGES_HEADING)).length}`);
  assert.ok(files.length > 0, "the test found the pages");
  assert.deepEqual(pageProblems(plan, ROOT), []);
});

test("every snapshot field the plan names is in the file, and every field of the file is in the plan", () => {
  const shape = shapeOf(snapshot);
  console.log(
    `fields of the file, each key of a map counted: ${shape.leaves.length}, field rows in the plan: ${tableRows(sectionOf(plan, FIELDS_HEADING)).length}`
  );
  assert.ok(shape.leaves.length > 0, "the test read the file");
  assert.deepEqual(fieldProblems(plan, snapshot), []);
});

test("a key the plan lists as allowed and absent is allowed by the loader and absent from the file", () => {
  const keys = allowedAbsentKeys(plan);
  assert.ok(keys.length > 0, `the plan has a line that begins "${ALLOWED_LABEL}"`);
  for (const key of keys) {
    assert.ok(!Object.hasOwn(snapshot as object, key), `${key} is in the file, so it belongs in the field table`);
    assert.ok(loaderAllows(snapshot, key), `the loader refuses a file that carries ${key}`);
  }
  assert.ok(!loaderAllows(snapshot, "zzzPlantedKey"), "control: the loader refuses a made-up key");
});

test("the plan states, for each reader, a first-screen need and the page that meets it or none", () => {
  const rows = tableRows(sectionOf(plan, READERS_HEADING));
  assert.ok(rows.length >= 3, `at least three readers, got ${rows.length}`);
  const routes = new Set(pageFiles(ROOT).map(routeOf));
  for (const cells of rows) {
    assert.equal(cells.length, 3, `reader, need, page: ${cells.join(" | ").slice(0, 80)}`);
    assert.ok(cells[0] !== "" && cells[1] !== "", "a reader and a need");
    const pages = codeSpans(cells[2]).filter((s) => s.startsWith("/"));
    assert.ok(
      cells[2].includes(NONE_TODAY) || (pages.length > 0 && pages.every((p) => routes.has(p))),
      `${cells[0]}: the last cell names a page of the site or says "${NONE_TODAY}"`
    );
  }
});

test("control: a page taken out of the plan's inventory, or added to it, is caught", () => {
  const rows = plan.split("\n").filter((l) => l.startsWith("|"));
  for (const file of pageFiles(ROOT)) {
    const row = rows.find((l) => firstSpan(l.split("|")[2]) === file);
    assert.ok(row, `${file} has a row`);
    const without = plan.split("\n").filter((l) => l !== row).join("\n");
    assert.ok(
      pageProblems(without, ROOT).includes(`the plan's page table does not name ${file}`),
      `removing the row of ${file} is caught`
    );
  }

  const lines = plan.split("\n");
  const at = lines.findIndex((l) => l.startsWith("|") && firstSpan(l.split("|")[2]) === "app/page.tsx");
  const planted = [...lines.slice(0, at), "| `/zzz-planted` | `app/zzz-planted/page.tsx` | planted |", ...lines.slice(at)].join("\n");
  assert.ok(pageProblems(planted, ROOT).some((p) => p.includes("app/zzz-planted/page.tsx, which is not a page")));
  assert.ok(pageProblems(plan + "\nSee `/zzz-planted?x=1`.\n", ROOT).some((p) => p.includes("/zzz-planted?x=1")));
  assert.ok(pageProblems(plan + "\nSee `lib/zzz-planted.ts`.\n", ROOT).some((p) => p.includes("lib/zzz-planted.ts")));
});

test("control: a page added under app/ that the plan does not name is caught", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "plan-pages-"));
  try {
    const put = (p: string) => {
      fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
      fs.writeFileSync(path.join(dir, p), "export default function P() { return null; }\n");
    };
    put("app/page.tsx");
    put("app/zzz-planted/page.tsx");
    const small = [PAGES_HEADING, "", "| Address | File |", "|---|---|", "| `/` | `app/page.tsx` |", ""].join("\n");
    assert.deepEqual(pageProblems(small, dir), ["the plan's page table does not name app/zzz-planted/page.tsx"]);
    const both = small + "| `/zzz-planted` | `app/zzz-planted/page.tsx` |\n";
    assert.deepEqual(pageProblems(both, dir), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.ok(!fs.existsSync(dir));
});

test("control: a field taken out of the plan's inventory, or added to it, is caught", () => {
  const lines = plan.split("\n");
  const row = lines.find((l) => l.startsWith("|") && firstSpan(l.split("|")[1]) === "repos[].stars");
  assert.ok(row, "repos[].stars has a row");
  const without = lines.filter((l) => l !== row).join("\n");
  assert.deepEqual(fieldProblems(without, snapshot), ["the plan's field table does not name repos[].stars"]);

  const at = lines.indexOf(row);
  const planted = [...lines.slice(0, at), "| `repos[].zzzPlanted` | planted |", ...lines.slice(at)].join("\n");
  assert.deepEqual(fieldProblems(planted, snapshot), ["the plan names the field repos[].zzzPlanted, which the file does not hold"]);
  assert.deepEqual(fieldProblems(plan + "\nSee `stats.zzzPlanted`.\n", snapshot), [
    "the plan names the field stats.zzzPlanted, which the file does not hold",
  ]);

  // A field added to the file that the plan does not name.
  const grown = { ...(snapshot as { [key: string]: Json }), zzzPlanted: { inner: 1 } };
  assert.deepEqual(fieldProblems(plan, grown), ["the plan's field table does not name zzzPlanted.inner"]);
});

test("the plan is a tracked text file, so the reserved-word check reads it", () => {
  const tracked = execFileSync("git", ["ls-files", "-z", "--", PLAN], { cwd: ROOT, env: GIT_ENV, encoding: "utf8" });
  assert.deepEqual(tracked.split("\0").filter((f) => f.length > 0), [PLAN]);
  const bytes = fs.readFileSync(path.join(ROOT, PLAN));
  assert.ok(!bytes.includes(0), "no NUL byte");
  assert.doesNotThrow(() => new TextDecoder("utf-8", { fatal: true }).decode(bytes), "valid UTF-8");
});
