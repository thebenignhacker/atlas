import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import type { AddressInfo } from "node:net";
import { checkPages, countHits, exitCodeOf, formatReport, readMarkers, run } from "../../scripts/check-pages";

/**
 * The page-reading command against synthetic pages served from 127.0.0.1.
 * One server stands for the site, another for an outside origin. Markers are
 * made-up words kept in a temporary folder outside the checkout.
 */

const repoRoot = process.cwd();
const tsxBin = path.join(repoRoot, "node_modules", ".bin", "tsx");
const script = path.join(repoRoot, "scripts", "check-pages.ts");

const CONTROL = "synthetic-control";
const M1 = "zorbleflax";
const M2 = "quimbowick";

interface Served {
  status?: number;
  body?: string;
  location?: string;
}

interface Seen {
  method: string;
  url: string;
}

let siteServer: http.Server;
let outsideServer: http.Server;
let origin = "";
let outsideOrigin = "";
let siteSeen: Seen[] = [];
let outsideSeen: Seen[] = [];
let overrides: Record<string, Served> = {};
let tmp = "";
let markersFile = "";

function page(extra: string, control = true): string {
  return (
    `<html><head><link rel="stylesheet" href="/_next/static/app.css"></head><body>` +
    `<aside><a href="/">Atlas</a>` +
    `<nav><a href="/" title="Home">Home</a><a href="/context" title="Context">Context</a>` +
    `<a href="/usage" title="Usage">Usage</a><a href="/activity" title="Activity">Activity</a></nav>` +
    `<a href="${outsideOrigin}/elsewhere">outside</a></aside>` +
    (control ? `<p>${CONTROL}</p>` : "") +
    extra +
    `</body></html>`
  );
}

function defaultPages(): Record<string, string> {
  const back = `<a href="/">back</a>`;
  return {
    "/": page(
      `<a href="/repo/alpha-one">Alpha</a><a href="/repo/beta-two">Beta</a>` +
        `<a href="/repo/alpha-one?x=1#top">Alpha again</a><a href="/?attention=1#repos">Attention</a>` +
        `<script>self.data.push("{\\"slug\\":\\"alpha-one\\"},{\\"slug\\":\\"beta-two\\"},{\\"slug\\":\\"gamma-three\\"}")</script>`,
    ),
    "/context": page("<p>context</p>"),
    "/usage": page("<p>usage</p>"),
    "/activity": page("<p>activity</p>"),
    "/repo/alpha-one": page(`${back}<p>alpha</p>`),
    "/repo/beta-two": page(`${back}<p>beta</p>`),
    "/repo/gamma-three": page(`${back}<p>gamma</p>`),
  };
}

before(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "check-pages-"));
  markersFile = path.join(tmp, "markers.txt");
  fs.writeFileSync(markersFile, `# synthetic words\n\n${M1}\n${M2}\n`);
  outsideServer = http.createServer((req, res) => {
    outsideSeen.push({ method: req.method ?? "", url: req.url ?? "" });
    res.writeHead(200, { "content-type": "text/html" });
    res.end("outside");
  });
  await new Promise<void>((r) => outsideServer.listen(0, "127.0.0.1", r));
  outsideOrigin = `http://127.0.0.1:${(outsideServer.address() as AddressInfo).port}`;
  siteServer = http.createServer((req, res) => {
    siteSeen.push({ method: req.method ?? "", url: req.url ?? "" });
    const p = new URL(req.url ?? "/", "http://x").pathname;
    const o = overrides[p];
    if (o?.location) {
      res.writeHead(o.status ?? 302, { location: o.location });
      res.end();
      return;
    }
    const body = o?.body ?? defaultPages()[p];
    res.writeHead(o?.status ?? (body === undefined ? 404 : 200), { "content-type": "text/html" });
    res.end(body ?? "not found");
  });
  await new Promise<void>((r) => siteServer.listen(0, "127.0.0.1", r));
  origin = `http://127.0.0.1:${(siteServer.address() as AddressInfo).port}`;
});

beforeEach(() => {
  siteSeen = [];
  outsideSeen = [];
  overrides = {};
});

after(async () => {
  for (const s of [siteServer, outsideServer]) {
    s.closeAllConnections();
    await new Promise<void>((r) => s.close(() => r()));
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function runIn(args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await run(args, (l) => out.push(l), (l) => err.push(l));
  return { code, out, err };
}

const base = (): string[] => [origin, "--markers", markersFile, "--control", CONTROL];

function spawnCommand(args: string[]): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(tsxBin, [script, ...args], { cwd: tmp, env: { ...process.env, NO_COLOR: "1" } });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

test("first use, clean: the command run as a process exits 0 with no hits and the control on every page", async () => {
  const r = await spawnCommand(base());
  console.log(r.stdout + r.stderr);
  assert.equal(r.code, 0);
  const lines = r.stdout.trim().split("\n");
  const pageLines = lines.filter((l) => l.startsWith("page "));
  assert.equal(pageLines.length, 7);
  for (const l of pageLines) assert.match(l, /status 200 control 1 markers 0/);
  assert.ok(lines.includes("marker 1 hits 0"));
  assert.ok(lines.includes("marker 2 hits 0"));
  assert.match(lines[lines.length - 1], /marker-hits 0 .* exit 0$/);
});

test("first use, planted: one marker in another letter case gives one hit, exit 1 and no marker text", async () => {
  overrides["/repo/beta-two"] = { body: page(`<a href="/">back</a><p>${M2.toUpperCase()}</p>`) };
  const r = await spawnCommand(base());
  console.log(r.stdout + r.stderr);
  assert.equal(r.code, 1);
  assert.ok(r.stdout.includes("marker 2 hits 1 on /repo/beta-two\n"));
  assert.ok(r.stdout.includes("marker 1 hits 0\n"));
  const all = (r.stdout + r.stderr).toLowerCase();
  assert.ok(!all.includes(M1) && !all.includes(M2));
});

test("the walk asks for each of the seven pages once, by GET, and never the outside or asset paths", async () => {
  const r = await runIn(base());
  assert.equal(r.code, 0);
  assert.equal(siteSeen.length, 7);
  assert.ok(siteSeen.every((s) => s.method === "GET" && !s.url.includes("?") && !s.url.startsWith("/_next/")));
  assert.equal(new Set(siteSeen.map((s) => s.url)).size, 7);
  assert.equal(siteSeen[0].url, "/");
  assert.equal(outsideSeen.length, 0);
});

test("a repository page named only in the page data is read and counted under page-data", async () => {
  const r = await runIn(base());
  assert.ok(r.out.some((l) => l.startsWith("page /repo/gamma-three status 200")));
  assert.match(r.out[r.out.length - 1], /repository-pages 3 \(linked 2, page-data 1\)/);
});

test("a control miss on one page gives exit 1 and that page shows control 0", async () => {
  overrides["/usage"] = { body: page("<p>usage</p>", false) };
  const r = await runIn(base());
  assert.equal(r.code, 1);
  assert.ok(r.out.includes("page /usage status 200 control 0 markers 0"));
  assert.match(r.out[r.out.length - 1], /control-misses 1/);
});

test("a page answering 500 gives exit 1, and so does the start page with one page line", async () => {
  overrides["/context"] = { status: 500, body: page("<p>boom</p>") };
  const r = await runIn(base());
  assert.equal(r.code, 1);
  assert.ok(r.out.some((l) => l.startsWith("page /context status 500")));
  overrides = { "/": { status: 500, body: "down" } };
  const r2 = await runIn(base());
  assert.equal(r2.code, 1);
  assert.equal(r2.out.filter((l) => l.startsWith("page ")).length, 1);
});

test("a redirect to the outside origin is a page that did not answer; a same-origin redirect is read", async () => {
  overrides["/usage"] = { location: `${outsideOrigin}/x` };
  const r = await runIn(base());
  assert.equal(r.code, 1);
  assert.ok(r.out.includes("page /usage status none (redirect) control 0 markers 0"));
  assert.equal(outsideSeen.length, 0);
  overrides = { "/usage": { location: "/context" } };
  const r2 = await runIn(base());
  assert.equal(r2.code, 0);
  assert.ok(r2.out.some((l) => l.startsWith("page /usage status 200")));
});

test("a start page with no anchors is one page and exit 0", async () => {
  overrides["/"] = { body: `<p>${CONTROL}</p>` };
  const r = await runIn(base());
  assert.equal(r.code, 0);
  assert.equal(r.out.filter((l) => l.startsWith("page ")).length, 1);
});

test("with --max-pages 2 the exit code is 1 and the summary names the paths left unread", async () => {
  const r = await runIn([...base(), "--max-pages", "2"]);
  assert.equal(r.code, 1);
  const summary = r.out[r.out.length - 1];
  assert.match(summary, /pages 2 /);
  assert.match(summary, /left-unread 5 \(\/usage \/activity /);
});

test("a marker that is part of a repository page's path is printed as [marker K] and its text is nowhere", async () => {
  const slug = `x-${M1}-y`;
  overrides["/"] = { body: page(`<a href="/repo/${slug}">odd</a>`) };
  overrides[`/repo/${slug}`] = { body: page(`<a href="/">back</a><p>${M1}</p>`) };
  const r = await runIn(base());
  assert.equal(r.code, 1);
  assert.ok(r.out.some((l) => l.startsWith("page /repo/x-[marker 1]-y status 200")));
  assert.ok(r.out.includes("marker 1 hits 2 on / /repo/x-[marker 1]-y"));
  assert.ok(!r.out.join("\n").toLowerCase().includes(M1));
});

test("each usage error gives exit 2, one sentence on stderr, nothing on stdout and no request", async () => {
  const empty = path.join(tmp, "empty.txt");
  fs.writeFileSync(empty, "# only a comment\n\n");
  const missing = path.join(tmp, "missing.txt");
  const cases: string[][] = [
    [],
    [origin, "--control", CONTROL],
    [origin, "--markers", markersFile],
    [origin, "--markers", markersFile, "--control", ""],
    [origin, "--markers", missing, "--control", CONTROL],
    [origin, "--markers", empty, "--control", CONTROL],
    ["not an origin", "--markers", markersFile, "--control", CONTROL],
    ["ftp://127.0.0.1", "--markers", markersFile, "--control", CONTROL],
    [`${origin}/path`, "--markers", markersFile, "--control", CONTROL],
    [`${origin}/?q=1`, "--markers", markersFile, "--control", CONTROL],
    [`${origin}/#f`, "--markers", markersFile, "--control", CONTROL],
    [...base(), origin],
    [...base(), "--bogus", "1"],
    [...base(), "--max-pages"],
    [...base(), "--max-pages", "0"],
    [...base(), "--max-pages", "x"],
    [...base(), "--timeout-ms", "0"],
    [...base(), "--expect-repos", "-1"],
    [...base(), "--expect-repos", "1.5"],
  ];
  for (const args of cases) {
    const r = await runIn(args);
    assert.equal(r.code, 2, JSON.stringify(args));
    assert.equal(r.out.length, 0);
    assert.equal(r.err.length, 1);
    assert.ok(!r.err[0].includes("\n"));
    for (const m of [M1, M2]) assert.ok(!r.err[0].toLowerCase().includes(m));
  }
  assert.equal(siteSeen.length, 0);
});

test("--expect-repos compares the repository pages read with the given count", async () => {
  const ok = await runIn([...base(), "--expect-repos", "3"]);
  assert.equal(ok.code, 0);
  assert.match(ok.out[ok.out.length - 1], /expected 3 exit 0$/);
  const bad = await runIn([...base(), "--expect-repos", "4"]);
  assert.equal(bad.code, 1);
  assert.match(bad.out[bad.out.length - 1], /repository-pages 3 .* expected 4 exit 1$/);
  const none = await runIn(base());
  assert.match(none.out[none.out.length - 1], /expected none/);
  const wrong = await runIn([...base(), "--expect-repos", "two"]);
  assert.equal(wrong.code, 2);
});

test("helpers: markers are read in order, hits are plain text without overlap", async () => {
  assert.deepEqual(readMarkers(markersFile), [M1, M2]);
  assert.equal(countHits("aaaa AA", "aa"), 3);
  assert.equal(countHits("a.b a.b", "a.b"), 2);
  assert.equal(countHits("axb", "a.b"), 0);
  const report = await checkPages({ origin, markers: [M1], control: CONTROL });
  assert.equal(exitCodeOf(report), 0);
  assert.equal(formatReport(report).length, 9);
});
