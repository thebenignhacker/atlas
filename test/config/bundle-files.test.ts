import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import nextConfig from "../../next.config";
import { atlasMode } from "@/lib/mode";
import { Sidebar } from "@/components/Sidebar";
import { inAppRouter } from "../app-router";

/**
 * The site keeps two modes, local and public, and the server bundle carries one
 * data file, the published snapshot. A traced file outside that list, a reader of
 * the private snapshot, a sign-in file or a reader of one fails here.
 *
 * Every searched text is built from parts, so this file never matches itself.
 */

const ROOT = process.cwd();
const PRIVATE_SNAPSHOT = "owner" + "-" + "snapshot";
const AUTH_DIR = "lib/" + "owner" + "-auth";
const REQUEST_MODE = "lib/" + "request" + "-mode";
const LOGIN = "/" + "login";
const LOGOUT = "/api/" + "logout";

/** The sign-in files: none may exist. */
const SIGN_IN_FILES = [
  "app" + LOGIN + "/page.tsx",
  "app/api" + LOGIN + "/route.ts",
  "app" + LOGOUT + "/route.ts",
  "proxy.ts",
  AUTH_DIR,
  ...["client-key", "password", "ratelimit", "redirect", "same-origin", "see-other", "session"].map(
    (n) => AUTH_DIR + "/" + n + ".ts"
  ),
  REQUEST_MODE + ".ts",
  "scripts/hash-" + "password.ts",
];
const ROOT_GATES = ["proxy.ts", "middleware.ts"];
const SOURCE_DIRS = ["app", "components", "lib", "scripts", "bin", "test"];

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

const rel = (root: string, f: string) => path.relative(root, f).split(path.sep).join("/");

/** (b) Files under app/ or components/, or next.config.ts, that name the private snapshot. */
function privateSnapshotReaders(root: string): string[] {
  const files = [...walk(path.join(root, "app")), ...walk(path.join(root, "components"))];
  const config = path.join(root, "next.config.ts");
  if (fs.existsSync(config)) files.push(config);
  return files
    .filter((f) => fs.readFileSync(f, "utf8").includes(PRIVATE_SNAPSHOT))
    .map((f) => rel(root, f));
}

const SPEC = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)["'`]([^"'`]+)["'`]/g;

/** Where an import specifier points, relative to the root, or null for a package. */
function target(root: string, file: string, spec: string): string | null {
  if (spec.startsWith("@/")) return spec.slice(2);
  if (spec.startsWith(".")) return rel(root, path.resolve(path.dirname(file), spec));
  return null;
}

function isRemovedModule(t: string): boolean {
  const bare = t.replace(/\.(ts|tsx|js)$/, "");
  return bare === AUTH_DIR || bare.startsWith(AUTH_DIR + "/") || bare === REQUEST_MODE;
}

/** (c) Sign-in files that exist, gates at the root, and source files that import a removed module. */
function signInLeftovers(root: string): string[] {
  const found: string[] = [];
  for (const f of SIGN_IN_FILES) if (fs.existsSync(path.join(root, f))) found.push("file " + f);
  for (const g of ROOT_GATES) if (fs.existsSync(path.join(root, g))) found.push("gate " + g);
  const sources = SOURCE_DIRS.flatMap((d) => walk(path.join(root, d))).filter((f) => /\.tsx?$/.test(f));
  for (const f of sources) {
    for (const m of fs.readFileSync(f, "utf8").matchAll(SPEC)) {
      const t = target(root, f, m[1]);
      if (t && isRemovedModule(t)) found.push(rel(root, f) + " imports " + m[1]);
    }
  }
  return found;
}

test("output file tracing lists the public snapshot only", () => {
  const includes = nextConfig.outputFileTracingIncludes ?? {};
  const lists = Object.values(includes);
  assert.ok(lists.length > 0, "next.config.ts sets outputFileTracingIncludes");
  for (const list of lists) assert.deepEqual(list, ["./public-snapshot.json"]);
});

test("no page, component or the build configuration names the private snapshot", () => {
  assert.deepEqual(privateSnapshotReaders(ROOT), []);
});

test("no sign-in file exists, no source imports one, and no gate stands at the root", () => {
  assert.deepEqual(signInLeftovers(ROOT), []);
});

test("atlasMode gives local only for local and public for every other value", () => {
  const original = process.env.ATLAS_MODE;
  const cases: [string | undefined, string][] = [
    ["local", "local"],
    ["public", "public"],
    ["owner", "public"],
    ["unified", "public"],
    ["zz-made-up-mode", "public"],
    [undefined, "public"],
  ];
  for (const [value, want] of cases) {
    try {
      if (value === undefined) delete process.env.ATLAS_MODE;
      else process.env.ATLAS_MODE = value;
      assert.equal(atlasMode(), want, `ATLAS_MODE=${String(value)}`);
    } finally {
      if (original === undefined) delete process.env.ATLAS_MODE;
      else process.env.ATLAS_MODE = original;
    }
    assert.equal(process.env.ATLAS_MODE, original);
  }
});

test("the sidebar shows the four links in each mode and no sign-in or sign-out control", () => {
  const source = fs.readFileSync(path.join(ROOT, "components", "Sidebar.tsx"), "utf8");
  assert.ok(!source.includes('"' + LOGIN + '"'), "the sidebar source holds no link to the sign-in page");
  assert.ok(!source.includes('"' + LOGOUT + '"'), "the sidebar source holds no form to the sign-out route");
  for (const mode of ["local", "public"] as const) {
    for (const signedIn of [false, true]) {
      // Props a sign-in control once read are passed as well, so one that
      // comes back behind them is rendered and caught.
      const props = { mode, authEnabled: true, signedIn } as { mode: typeof mode };
      const html = renderToStaticMarkup(inAppRouter(createElement(Sidebar, props), "/"));
      const nav = [...html.matchAll(/<a\b([^>]*)>/g)]
        .map((m) => m[1])
        .filter((attrs) => /\btitle="/.test(attrs))
        .map((attrs) => /\bhref="([^"]*)"/.exec(attrs)?.[1]);
      assert.deepEqual(nav, ["/", "/context", "/usage", "/activity"], `${mode} view links`);
      assert.ok(!html.includes('href="' + LOGIN + '"'), `${mode} view has no link to the sign-in page`);
      assert.ok(!/<form\b/.test(html), `${mode} view has no form`);
      assert.ok(!html.includes('action="' + LOGOUT + '"'), `${mode} view posts nothing to the sign-out route`);
    }
  }
});

test("control: a planted reader of each kind is caught", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bundle-files-"));
  try {
    const put = (p: string, text: string) => {
      fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
      fs.writeFileSync(path.join(dir, p), text);
    };
    put("app/zz-planted/page.tsx", 'const f = "./' + PRIVATE_SNAPSHOT + '.json";\n');
    put("components/ZzPlanted.tsx", "// reads " + PRIVATE_SNAPSHOT + "\n");
    put("next.config.ts", 'export default { a: ["./' + PRIVATE_SNAPSHOT + '.json"] };\n');
    put("components/ZzGate.tsx", 'import { zz } from "@/' + AUTH_DIR + '/zz-made-up";\n');
    put("lib/zz-reader.ts", 'export { zz } from "./' + "request" + '-mode";\n');
    put("test/zz/planted.test.ts", 'const m = import("../../' + AUTH_DIR + '/zz-key");\n');
    put("scripts/zz.ts", 'import "@/lib/zz-unrelated";\n');
    put(REQUEST_MODE + ".ts", "export const zz = 1;\n");
    put("middleware.ts", "export const zz = 1;\n");

    assert.deepEqual(privateSnapshotReaders(dir).sort(), [
      "app/zz-planted/page.tsx",
      "components/ZzPlanted.tsx",
      "next.config.ts",
    ]);
    const found = signInLeftovers(dir);
    assert.ok(found.includes("file " + REQUEST_MODE + ".ts"), found.join("\n"));
    assert.ok(found.includes("gate middleware.ts"), found.join("\n"));
    assert.ok(found.some((m) => m.startsWith("components/ZzGate.tsx imports")), found.join("\n"));
    assert.ok(found.some((m) => m.startsWith("lib/zz-reader.ts imports")), found.join("\n"));
    assert.ok(found.some((m) => m.startsWith("test/zz/planted.test.ts imports")), found.join("\n"));
    assert.ok(!found.some((m) => m.startsWith("scripts/zz.ts")), "an unrelated import is not caught");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.ok(!fs.existsSync(dir));
});
