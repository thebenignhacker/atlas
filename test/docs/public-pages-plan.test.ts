import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { mergeConfig } from "@/lib/config";
import { checkPublicArtefact } from "@/lib/public-artefact";
import { generatePublicSnapshot } from "@/lib/snapshot";
import { GIT_ENV } from "../git/env";
import { FIXTURE_CONFIG, PUBLISHED, fillStore } from "../publish/fixture";

/**
 * docs/design/public-pages.md is a plan made from an inventory, so the
 * inventory is held to the tree it describes:
 *
 *  - every page the plan names is a page under app/, and every page under
 *    app/ (each page.tsx and not-found.tsx) has a row in the plan's page table;
 *  - every snapshot field the plan names is a field the build on main writes,
 *    and every field that build writes has a row in the plan's field table;
 *  - every file the plan names by its path exists;
 *  - what the plan says a page shows when the file cannot be read, and what it
 *    says marks the menu's current item, are read out of the code.
 *
 * "A field the build on main writes" is read from a file this test builds
 * with generatePublicSnapshot from a store of invented rows. No assertion
 * depends on what public-snapshot.json holds on the day: the file is data, a
 * rebuild replaces it, and a rebuild must not turn this test red. The test
 * reads the file and prints how it differs from the plan's table.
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
const UNREADABLE_COLUMN = "File unreadable";
const CURRENT_LABEL = "**The current item.**";
const MENU = "components/Sidebar.tsx";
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

/** The header cells of the first table in `text`. */
function tableHeader(text: string): string[] {
  const line = text.split("\n").find((l) => l.startsWith("|"));
  return line ? line.replace(/^\|/, "").replace(/\|\s*$/, "").split("|").map((c) => c.trim()) : [];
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

/** A node of the file, or a field path of the plan, written as the plan writes it. */
const written = (node: string[]): string =>
  node.reduce((s, t) => (t === EACH || t === ANY_KEY ? s + t : s === "" ? t : s + "." + t), "");

/** The field paths of the plan's field table as tokens, and what is wrong with the rows themselves. */
function fieldRows(plan: string): { rows: string[][]; names: Set<string>; problems: string[] } {
  const problems: string[] = [];
  const rows: string[][] = [];
  const names = new Set<string>();
  const cellsOf = tableRows(sectionOf(plan, FIELDS_HEADING));
  if (cellsOf.length === 0) problems.push(`the plan has no table under "${FIELDS_HEADING}"`);
  for (const cells of cellsOf) {
    const field = firstSpan(cells[0]);
    if (!field || !FIELD_PATH.test(field)) {
      problems.push(`a field row names no field path: ${cells.join(" | ").slice(0, 80)}`);
      continue;
    }
    if (names.has(field)) problems.push(`the field table names ${field} twice`);
    names.add(field);
    rows.push(tokens(field));
  }
  return { rows, names, problems };
}

/**
 * What is wrong between the plan's snapshot fields and `built`, a file the
 * build writes: a field the plan names that the file does not hold, and a
 * field of the file that has no row.
 */
function fieldProblems(plan: string, built: Json): string[] {
  if (typeof built !== "object" || built === null || Array.isArray(built)) return ["the file is not a JSON object"];
  const shape = shapeOf(built);
  const topLevel = new Set(Object.keys(built));
  const exists = (t: string[]) => t.length > 0 && shape.nodes.some((n) => describes(t, n));

  const { rows, names, problems } = fieldRows(plan);
  for (const t of rows) {
    if (!exists(t)) problems.push(`the plan names the field ${written(t)}, which the build does not write`);
  }
  for (const leaf of shape.leaves) {
    if (!rows.some((t) => describes(t, leaf))) problems.push(`the plan's field table does not name ${written(leaf)}`);
  }

  // Anywhere else in the plan, a path that starts at a top-level key of the file is a field too.
  for (const span of codeSpans(plan)) {
    if (!FIELD_PATH.test(span) || names.has(span)) continue;
    const t = tokens(span);
    if (topLevel.has(t[0]) && !exists(t)) problems.push(`the plan names the field ${span}, which the build does not write`);
  }
  return problems;
}

/**
 * How a file differs from the plan's field table: the rows it does not hold,
 * and the fields it holds that have no row. A list or map the file leaves
 * empty is not a field without a row when the table has rows under it. For
 * public-snapshot.json this is printed and never asserted: a rebuild changes
 * both lists.
 */
function fileDifference(plan: string, file: Json): { notHeld: string[]; withoutRow: string[] } {
  const shape = shapeOf(file);
  const { rows } = fieldRows(plan);
  const hasRow = (leaf: string[]) =>
    rows.some((t) => describes(t, leaf) || (t.length > leaf.length && describes(t.slice(0, leaf.length), leaf)));
  return {
    notHeld: rows.filter((t) => !shape.nodes.some((n) => describes(t, n))).map(written),
    withoutRow: shape.leaves.filter((leaf) => !hasRow(leaf)).map(written),
  };
}

/**
 * A file as the build on main writes it, from a store of invented rows: the
 * rows of test/publish/fixture.ts, one summary with its date, and six
 * sessions of tool events that repeat one sequence (the build publishes a
 * sequence seen in three), so that every list and every map the build fills
 * has an entry and every field shows.
 */
function builtFile(): Json {
  const db = new Database(":memory:");
  try {
    fillStore(db);
    db.prepare(
      "INSERT INTO ai_outputs (id, entityType, entityId, task, output, generatedAt) VALUES (?,?,?,?,?,?)"
    ).run("summary-fixture-1", "repo", PUBLISHED.slug, "summary", "A lantern rota kept in order.", "2026-01-10T00:00:00.000Z");
    const event = db.prepare(
      "INSERT INTO tool_events (id, sessionId, ts, feature, category, project, howInvoked, paramKeys) VALUES (?,?,?,?,?,?,?,?)"
    );
    const steps = [
      ["Edit", "file"],
      ["Read", "file"],
      ["mcp:playwright.browser_navigate", "mcp"],
      ["Edit", "file"],
    ];
    for (const session of [1, 2, 3, 4, 5, 6]) {
      steps.forEach(([feature, category], i) =>
        event.run(
          `fixture-${session}-${i}`,
          `fixture-session-${session}`,
          `2026-01-0${session}T09:0${i}:00Z`,
          feature,
          category,
          "fixture-org",
          "direct",
          "[]"
        )
      );
    }
    const snap = generatePublicSnapshot({ db, config: mergeConfig(FIXTURE_CONFIG) });
    return JSON.parse(JSON.stringify(snap)) as Json;
  } finally {
    db.close();
  }
}

// ---- what a page shows when the file cannot be read -------------------------

/** The block that opens at the first `{` at or after `from`, braces included. */
function blockAt(src: string, from: number): string {
  const open = src.indexOf("{", from);
  if (open === -1) return "";
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}" && --depth === 0) return src.slice(open, i + 1);
  }
  return src.slice(open);
}

/**
 * What a page's code does when the loader throws: the file whose words the
 * reader then sees, read out of the catch blocks of the page's component.
 * Null for a page that does not read the published file.
 */
function unreadableOf(root: string, file: string): string | null {
  const src = fs.readFileSync(path.join(root, file), "utf8");
  if (!src.includes('from "@/lib/public-artefact"')) return null;
  const page = src.slice(Math.max(0, src.indexOf("export default")));
  const shown = new Set<string>();
  for (const m of page.matchAll(/\bcatch\b/g)) {
    const block = blockAt(page, m.index);
    if (/<EmptyState\b/.test(block)) shown.add("components/EmptyState.tsx");
    if (/\bnotFound\(\)/.test(block)) shown.add("app/not-found.tsx");
  }
  return shown.size === 1 ? [...shown][0] : `unclear (${[...shown].join(", ") || "no catch that shows a page"})`;
}

/** What is wrong between the page table's "File unreadable" column and the pages' code. */
function unreadableProblems(plan: string, root: string): string[] {
  const section = sectionOf(plan, PAGES_HEADING);
  const column = tableHeader(section).indexOf(UNREADABLE_COLUMN);
  if (column === -1) return [`the plan's page table has no column "${UNREADABLE_COLUMN}"`];
  const problems: string[] = [];
  for (const cells of tableRows(section)) {
    const file = firstSpan(cells[1]);
    if (!file || !fs.existsSync(path.join(root, file))) continue;
    const does = unreadableOf(root, file);
    const says = firstSpan(cells[column]);
    if (does !== says) {
      problems.push(
        `${file}: with the file unreadable the code shows ${does ?? "nothing of its own (it does not read the file)"}, and the plan says ${says ?? "no file"}`
      );
    }
  }
  return problems;
}

// ---- the menu's current item ------------------------------------------------

/** Every class the menu's code gives the current item and no other item. */
function currentItemClasses(src: string): string[] {
  const out = new Set<string>();
  const add = (classes: string) => classes.split(/\s+/).forEach((c) => c !== "" && out.add(c));
  for (const m of src.matchAll(/\bactive\s*\?\s*"([^"]*)"\s*:/g)) add(m[1]);
  for (const m of src.matchAll(/\{active\s*&&\s*\(\s*<\w+\s+className="([^"]*)"/g)) add(m[1]);
  return [...out].sort();
}

/** What is wrong between the plan's paragraph on the current item and the menu's code. */
function currentItemProblems(plan: string, src: string): string[] {
  const para = plan.split(/\n[ \t]*\n/).find((p) => p.trimStart().startsWith(CURRENT_LABEL));
  if (!para) return [`the plan has no paragraph that begins "${CURRENT_LABEL}"`];
  const problems: string[] = [];
  const isClassList = (span: string) =>
    !span.startsWith("/") && !span.startsWith("aria-") && !TREE_DIRS.some((d) => span.startsWith(d + "/"));
  const named = new Set(codeSpans(para).filter(isClassList).flatMap((span) => span.split(/\s+/)));
  const given = currentItemClasses(src);
  for (const c of given) {
    if (!named.has(c)) problems.push(`${MENU} gives the current item ${c}, and the plan does not name it`);
  }
  for (const c of named) {
    if (!given.includes(c)) problems.push(`the plan names ${c}, which ${MENU} does not give the current item`);
  }
  const saysNone = para.replace(/\s+/g, " ").includes("no `aria-current`");
  const sets = src.includes("aria-current");
  if (saysNone && sets) problems.push(`the plan says no item carries aria-current, and ${MENU} sets it`);
  if (!saysNone && !sets) problems.push(`${MENU} sets no aria-current, and the plan does not say so`);
  return problems;
}

// ---- the tests --------------------------------------------------------------

const plan = fs.readFileSync(path.join(ROOT, PLAN), "utf8");
const built = builtFile();
const menu = fs.readFileSync(path.join(ROOT, MENU), "utf8");

test("every page the plan names is a page under app/, and every page under app/ is in the plan", () => {
  const files = pageFiles(ROOT);
  console.log(`pages under app/: ${files.length}, page rows in the plan: ${tableRows(sectionOf(plan, PAGES_HEADING)).length}`);
  assert.ok(files.length > 0, "the test found the pages");
  assert.deepEqual(pageProblems(plan, ROOT), []);
});

test("the file this test builds is one the loader takes, with an entry in every list and map the build fills", () => {
  const file = checkPublicArtefact(built);
  const lists: [string, unknown[]][] = [
    ["repos", file.repos],
    ["activity", file.activity],
    ["contextCards", file.contextCards],
    ["usage.byCategory", file.usage.byCategory],
    ["usage.features", file.usage.features],
    ["usage.projects", file.usage.projects],
    ["usage.routines", file.usage.routines],
    ["summaries", Object.keys(file.summaries)],
    ["summaryDates", Object.keys(file.summaryDates ?? {})],
    ["freshness", Object.keys(file.freshness)],
  ];
  for (const [name, list] of lists) assert.ok(list.length > 0, `${name} has an entry`);
  assert.throws(() => checkPublicArtefact({ ...(built as object), zzzPlantedKey: {} }), /does not carry/, "control: the loader refuses a made-up key");
});

test("every snapshot field the plan names is one the build on main writes, and every field the build writes is in the plan", () => {
  const shape = shapeOf(built);
  console.log(
    `fields the build writes, each key of a map counted: ${shape.leaves.length}, field rows in the plan: ${fieldRows(plan).rows.length}`
  );
  assert.ok(shape.leaves.length > 0, "the test built a file");
  assert.deepEqual(fieldProblems(plan, built), []);
});

test("a rebuilt public-snapshot.json cannot fail the plan: the file on main is read and reported, not asserted", () => {
  // The build always writes summaryDates (lib/snapshot.ts), and the file on
  // main was built before it did. A file with the key is what the next rebuild
  // commits, and `built` is such a file: it passes the field check above.
  assert.ok(Object.hasOwn(built as object, "summaryDates"), "the build writes summaryDates");
  assert.deepEqual(fieldProblems(plan, built), []);

  // The file on main: printed, and no assertion here or elsewhere takes it.
  try {
    const snapshot = JSON.parse(fs.readFileSync(path.join(ROOT, "public-snapshot.json"), "utf8")) as Json;
    const onMain = fileDifference(plan, snapshot);
    console.log(`public-snapshot.json does not hold these fields of the plan: ${onMain.notHeld.join(", ") || "none"}`);
    console.log(`public-snapshot.json holds these fields with no row in the plan: ${onMain.withoutRow.join(", ") || "none"}`);
  } catch (e) {
    console.log(`public-snapshot.json was not read: ${e instanceof Error ? e.message : String(e)}`);
  }

  // The report itself, on files this test makes: one the build wrote, one with every list
  // and map left empty as a rebuild from an empty store leaves them, and one with a key
  // the plan does not know.
  assert.deepEqual(fileDifference(plan, built), { notHeld: [], withoutRow: [] });
  const emptied = {
    ...(built as { [key: string]: Json }),
    repos: [],
    activity: [],
    summaries: {},
    summaryDates: {},
    contextCards: [],
  };
  const fromEmptied = fileDifference(plan, emptied);
  assert.deepEqual(fromEmptied.withoutRow, [], "an empty list is not a field without a row");
  for (const field of ["repos[].stars", "activity[].ts", "summaries{}", "summaryDates{}", "contextCards[].claim"]) {
    assert.ok(fromEmptied.notHeld.includes(field), `the report names ${field}, which an emptied file lacks`);
  }
  const grown = { ...(built as { [key: string]: Json }), zzzPlanted: 1 };
  assert.deepEqual(fileDifference(plan, grown), { notHeld: [], withoutRow: ["zzzPlanted"] });
});

test("what the plan says each page shows when the file cannot be read is what the page's code does", () => {
  assert.deepEqual(unreadableProblems(plan, ROOT), []);
  const seen = new Set(pageFiles(ROOT).map((f) => unreadableOf(ROOT, f)));
  console.log(`with the file unreadable, the pages show: ${[...seen].map((s) => s ?? "(does not read the file)").join("; ")}`);
});

test("what the plan says marks the menu's current item is what the menu's code gives it", () => {
  const given = currentItemClasses(menu);
  console.log(`classes ${MENU} gives the current item only: ${given.join(" ")}`);
  assert.ok(given.length > 0, "the test read the menu's code");
  assert.deepEqual(currentItemProblems(plan, menu), []);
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
  assert.deepEqual(fieldProblems(without, built), ["the plan's field table does not name repos[].stars"]);

  const at = lines.indexOf(row);
  const planted = [...lines.slice(0, at), "| `repos[].zzzPlanted` | planted |", ...lines.slice(at)].join("\n");
  assert.deepEqual(fieldProblems(planted, built), ["the plan names the field repos[].zzzPlanted, which the build does not write"]);
  assert.deepEqual(fieldProblems(plan + "\nSee `stats.zzzPlanted`.\n", built), [
    "the plan names the field stats.zzzPlanted, which the build does not write",
  ]);

  // A field the build comes to write that the plan does not name.
  const grown = { ...(built as { [key: string]: Json }), zzzPlanted: { inner: 1 } };
  assert.deepEqual(fieldProblems(plan, grown), ["the plan's field table does not name zzzPlanted.inner"]);

  // The row of the one field the build writes and the file on main was built without.
  const dates = lines.find((l) => l.startsWith("|") && firstSpan(l.split("|")[1]) === "summaryDates{}");
  assert.ok(dates, "summaryDates{} has a row");
  assert.deepEqual(fieldProblems(lines.filter((l) => l !== dates).join("\n"), built), [
    `the plan's field table does not name summaryDates.${PUBLISHED.slug}`,
  ]);
});

test("control: a wrong word on the unreadable file, or on the current item, is caught", () => {
  // The page of one repository calls notFound() where the four menu pages return the empty state.
  assert.equal(unreadableOf(ROOT, "app/repo/[slug]/page.tsx"), "app/not-found.tsx");
  assert.equal(unreadableOf(ROOT, "app/page.tsx"), "components/EmptyState.tsx");
  assert.equal(unreadableOf(ROOT, "app/not-found.tsx"), null);
  const lines = plan.split("\n");
  const at = lines.findIndex((l) => l.startsWith("|") && firstSpan(l.split("|")[2]) === "app/repo/[slug]/page.tsx");
  assert.ok(at !== -1, "the repository page has a row");
  const wrong = lines.map((l, i) => (i === at ? l.replace("`app/not-found.tsx`", "`components/EmptyState.tsx`") : l)).join("\n");
  assert.notEqual(wrong, plan, "the row names app/not-found.tsx");
  assert.deepEqual(unreadableProblems(wrong, ROOT), [
    "app/repo/[slug]/page.tsx: with the file unreadable the code shows app/not-found.tsx, and the plan says components/EmptyState.tsx",
  ]);

  // "Marked by colour only": a paragraph that names the three colours and leaves the bar out.
  const colours = `${CURRENT_LABEL} The menu sets \`bg-surface-2\`, \`text-text\` and \`text-clay\`, and no \`aria-current\`.`;
  const missed = currentItemProblems(colours, menu);
  assert.ok(missed.includes(`${MENU} gives the current item md:block, and the plan does not name it`), missed.join("\n"));
  assert.ok(missed.includes(`${MENU} gives the current item bg-clay, and the plan does not name it`), missed.join("\n"));
  // A menu with no bar: the same paragraph is then the whole of it, and one that names a bar is wrong.
  const noBar = 'active ? "bg-surface-2 text-text" : "text-muted"\n${active ? "text-clay" : "text-faint"}';
  assert.deepEqual(currentItemProblems(colours, noBar), []);
  assert.deepEqual(currentItemProblems(colours.replace("`text-clay`", "`text-clay`, a bar `md:block`"), noBar), [
    `the plan names md:block, which ${MENU} does not give the current item`,
  ]);
  assert.deepEqual(currentItemProblems("No such paragraph.", menu), [`the plan has no paragraph that begins "${CURRENT_LABEL}"`]);
});

test("the plan is a tracked text file, so the reserved-word check reads it", () => {
  const tracked = execFileSync("git", ["ls-files", "-z", "--", PLAN], { cwd: ROOT, env: GIT_ENV, encoding: "utf8" });
  assert.deepEqual(tracked.split("\0").filter((f) => f.length > 0), [PLAN]);
  const bytes = fs.readFileSync(path.join(ROOT, PLAN));
  assert.ok(!bytes.includes(0), "no NUL byte");
  assert.doesNotThrow(() => new TextDecoder("utf-8", { fatal: true }).decode(bytes), "valid UTF-8");
});
