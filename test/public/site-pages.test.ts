import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * The site's pages and routes are a closed list. A file outside it, or an
 * import, link or call to a removed one, fails here.
 */

const ROOT = process.cwd();
const PAGES = ["page.tsx", "activity/page.tsx", "context/page.tsx", "usage/page.tsx", "repo/[slug]/page.tsx", "login/page.tsx"];
const ROUTES = ["api/login/route.ts", "api/logout/route.ts"];
const GONE_PAGES = ["decisions", "digest", "roadmap", "session-board", "sessions", "settings", "strategy", "todos", "tokens"];
const GONE_ROUTES = ["roadmap", "feedback", "ai/digest", "ai/summarize"];
const GONE_COMPONENTS = ["OwnerOnly", "DigestView", "Markdown", "RoadmapBoard", "SessionBoardView", "SessionsView", "StrategyBoard", "TodoView"];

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

const rel = (base: string, f: string) => path.relative(base, f).split(path.sep).join("/");
const isSource = (f: string) => /\.tsx?$/.test(f);

function strayPages(root: string): string[] {
  return walk(path.join(root, "app"))
    .filter((f) => path.basename(f) === "page.tsx")
    .map((f) => rel(path.join(root, "app"), f))
    .filter((r) => !PAGES.includes(r));
}

function strayRoutes(root: string): string[] {
  return walk(path.join(root, "app"))
    .filter((f) => path.basename(f) === "route.ts")
    .map((f) => rel(path.join(root, "app"), f))
    .filter((r) => !ROUTES.includes(r));
}

function importText(name: string): string[] {
  const at = "@/" + "components/" + name;
  return ['from "' + at + '"', "from '" + at + "'", 'import("' + at + '")'];
}

function removedFilesAndImports(root: string): string[] {
  const found: string[] = [];
  for (const n of GONE_COMPONENTS) {
    if (fs.existsSync(path.join(root, "components", n + ".tsx"))) found.push("file components/" + n + ".tsx");
  }
  const files = ["app", "components", "test"].flatMap((d) => walk(path.join(root, d))).filter(isSource);
  for (const f of files) {
    const src = fs.readFileSync(f, "utf8");
    for (const n of GONE_COMPONENTS) {
      const quoted = new RegExp("[\"'`]@/" + "components/" + n + "[\"'`]");
      const relImport = new RegExp("from [\"'][./]+/" + n + "[\"']");
      if (importText(n).some((t) => src.includes(t)) || quoted.test(src) || relImport.test(src)) {
        found.push(rel(root, f) + " imports " + n);
      }
    }
  }
  return found;
}

function removedLinks(root: string): string[] {
  const found: string[] = [];
  const files = ["app", "components"].flatMap((d) => walk(path.join(root, d))).filter(isSource);
  const word = "Owner" + "Only";
  const pageRe = new RegExp("[\"'`]/(" + GONE_PAGES.join("|") + ")([\"'`/?#])");
  for (const f of files) {
    const src = fs.readFileSync(f, "utf8");
    if (src.includes(word)) found.push(rel(root, f) + " holds " + word);
    for (const r of GONE_ROUTES) {
      if (src.includes("/api/" + r)) found.push(rel(root, f) + " names /api/" + r);
    }
    const m = pageRe.exec(src);
    if (m) found.push(rel(root, f) + " links /" + m[1]);
  }
  return found;
}

test("every page under app/ is one of the six pages of the site", () => {
  const all = walk(path.join(ROOT, "app")).filter((f) => path.basename(f) === "page.tsx");
  console.log("pages: " + all.length);
  assert.equal(all.length, PAGES.length);
  assert.deepEqual(strayPages(ROOT), []);
});

test("every route under app/ is one of the two routes of the site", () => {
  const all = walk(path.join(ROOT, "app")).filter((f) => path.basename(f) === "route.ts");
  console.log("routes: " + all.length);
  assert.equal(all.length, ROUTES.length);
  assert.deepEqual(strayRoutes(ROOT), []);
});

test("no removed component exists or is imported", () => {
  console.log("components: " + fs.readdirSync(path.join(ROOT, "components")).length);
  assert.deepEqual(removedFilesAndImports(ROOT), []);
});

test("no page or component holds a link or call to a removed page or route", () => {
  assert.deepEqual(removedLinks(ROOT), []);
});

test("control: a planted page, route, import and link are each caught", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "site-pages-"));
  try {
    const put = (p: string, text: string) => {
      fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
      fs.writeFileSync(path.join(dir, p), text);
    };
    put("app/zzz-planted/page.tsx", "export default function P() { return null; }\n");
    put("app/api/zzz-planted/route.ts", "export const GET = 1;\n");
    put("components/Markdown.tsx", "export const Markdown = 1;\n");
    put("app/x/page.tsx", 'import { Markdown } from "@/' + 'components/Markdown";\n');
    put("components/Link.tsx", 'const a = "/todos"; const b = "/api/feedback"; const c = "Owner' + 'Only";\n');
    assert.deepEqual(strayPages(dir).sort(), ["x/page.tsx", "zzz-planted/page.tsx"]);
    assert.deepEqual(strayRoutes(dir), ["api/zzz-planted/route.ts"]);
    assert.ok(removedFilesAndImports(dir).some((m) => m.includes("imports Markdown")));
    assert.ok(removedFilesAndImports(dir).some((m) => m.startsWith("file ")));
    const links = removedLinks(dir).join("\n");
    assert.match(links, /links \/todos/);
    assert.match(links, /names \/api\/feedback/);
    assert.match(links, /holds Owner/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.ok(!fs.existsSync(dir));
});
