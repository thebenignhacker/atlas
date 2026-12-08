/**
 * Read the pages a site serves and count, on each, the hits of every marker
 * and of a control value.
 *
 *   npx tsx scripts/check-pages.ts <origin> --markers <file> --control <text>
 *           [--max-pages N] [--timeout-ms N] [--expect-repos N]
 *
 * The markers file is kept outside the repository: one marker per line, blank
 * lines and lines beginning with `#` skipped. Its words are never printed; the
 * output names a marker by its number in the file. Matching is case-insensitive
 * plain text on each body as served (the HTML, not rendered).
 *
 * The walk starts at "/" and follows same-origin anchors inside nav elements,
 * every `/repo/<slug>` anchor, and, from "/" only, each slug found in the page
 * data written for the browser. The page data is the framework's form and a
 * slug cut in two is missed: compare the summary's repository-pages count with
 * the count the site states, or give --expect-repos N to make that comparison
 * part of the exit code.
 *
 * Exit codes:
 *   0  every page answered 200, the control is on every page, no marker hit
 *   1  a marker hit, a control miss, a page that did not answer or answered
 *      other than 200, paths left unread, or a repository count not expected
 *   2  usage error
 *
 * Node built-ins only; it opens no store, config or snapshot.
 */
import fs from "node:fs";
import path from "node:path";

export interface CheckOptions {
  origin: string;
  markers: string[];
  control: string;
  maxPages?: number;
  timeoutMs?: number;
  expectRepos?: number | null;
}

export interface PageResult {
  path: string;
  status: number | null;
  reason: "network" | "timeout" | "redirect" | null;
  control: number;
  markers: number[];
}

export interface Report {
  pages: PageResult[];
  repoFound: Record<string, "linked" | "page-data">;
  leftUnread: number;
  leftPaths: string[];
  markers: string[];
  expectRepos: number | null;
}

const MAX_REDIRECTS = 5;
const REPO_PATH = /^\/repo\/[^/]+$/;
const NAV_RE = /<nav\b[\s\S]*?<\/nav>/gi;
const ANCHOR_RE = /<a\s[^>]*?href\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
const SLUG_RE = /\\?"slug\\?":\\?"([A-Za-z0-9._-]+)\\?"/g;

export function readMarkers(file: string): string[] {
  return fs
    .readFileSync(file, "utf8")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== "" && !l.startsWith("#"));
}

export function countHits(body: string, text: string): number {
  if (text === "") return 0;
  const hay = body.toLowerCase();
  const needle = text.toLowerCase();
  let n = 0;
  let i = hay.indexOf(needle);
  while (i !== -1) {
    n++;
    i = hay.indexOf(needle, i + needle.length);
  }
  return n;
}

/** Replace each marker's text in a path by `[marker K]`. */
function redact(text: string, markers: string[]): string {
  const lower = text.toLowerCase();
  if (lower.length !== text.length) {
    return markers.some((m) => countHits(text, m) > 0) ? "[path]" : text;
  }
  const lowered = markers.map((m) => m.toLowerCase());
  let out = "";
  let i = 0;
  while (i < text.length) {
    const k = lowered.findIndex((m) => m !== "" && lower.startsWith(m, i));
    if (k === -1) {
      out += text[i];
      i++;
    } else {
      out += `[marker ${k + 1}]`;
      i += lowered[k].length;
    }
  }
  return out;
}

function sameOriginPath(href: string, base: string, origin: string): string | null {
  let u: URL;
  try {
    u = new URL(href, base);
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  if (u.origin !== origin) return null;
  return u.pathname;
}

interface Fetched {
  status: number | null;
  reason: PageResult["reason"];
  body: string;
  url: string;
}

async function fetchPage(origin: string, p: string, timeoutMs: number): Promise<Fetched> {
  let url = origin + p;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const ctl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      ctl.abort();
    }, timeoutMs);
    try {
      const res = await fetch(url, { method: "GET", redirect: "manual", signal: ctl.signal });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get("location");
        await res.arrayBuffer().catch(() => undefined);
        if (!loc) return { status: null, reason: "redirect", body: "", url };
        let next: URL;
        try {
          next = new URL(loc, url);
        } catch {
          return { status: null, reason: "redirect", body: "", url };
        }
        if (
          (next.protocol !== "http:" && next.protocol !== "https:") ||
          next.origin !== origin ||
          hop === MAX_REDIRECTS
        ) {
          return { status: null, reason: "redirect", body: "", url };
        }
        url = next.href;
        continue;
      }
      const body = await res.text();
      return { status: res.status, reason: null, body, url };
    } catch {
      return { status: null, reason: timedOut ? "timeout" : "network", body: "", url };
    } finally {
      clearTimeout(timer);
    }
  }
  return { status: null, reason: "redirect", body: "", url };
}

export async function checkPages(options: CheckOptions): Promise<Report> {
  const origin = new URL(options.origin).origin;
  const maxPages = options.maxPages ?? 500;
  const timeoutMs = options.timeoutMs ?? 15000;
  const queue: string[] = ["/"];
  const seen = new Set<string>(queue);
  const linked = new Set<string>();
  const dataOnly = new Set<string>();
  const pages: PageResult[] = [];

  const enqueue = (p: string): void => {
    if (!seen.has(p)) {
      seen.add(p);
      queue.push(p);
    }
  };

  let next = 0;
  while (next < queue.length && pages.length < maxPages) {
    const p = queue[next++];
    const got = await fetchPage(origin, p, timeoutMs);
    if (got.status === null) {
      pages.push({ path: p, status: null, reason: got.reason, control: 0, markers: options.markers.map(() => 0) });
      continue;
    }
    pages.push({
      path: p,
      status: got.status,
      reason: null,
      control: countHits(got.body, options.control),
      markers: options.markers.map((m) => countHits(got.body, m)),
    });
    const body = got.body;
    for (const nav of body.match(NAV_RE) ?? []) {
      for (const m of nav.matchAll(ANCHOR_RE)) {
        const target = sameOriginPath(m[1] ?? m[2] ?? "", got.url, origin);
        if (target !== null) {
          if (REPO_PATH.test(target)) linked.add(target);
          enqueue(target);
        }
      }
    }
    for (const m of body.matchAll(ANCHOR_RE)) {
      const target = sameOriginPath(m[1] ?? m[2] ?? "", got.url, origin);
      if (target !== null && REPO_PATH.test(target)) {
        linked.add(target);
        enqueue(target);
      }
    }
    if (p === "/") {
      for (const m of body.matchAll(SLUG_RE)) {
        if (m[1] === "." || m[1] === "..") continue;
        const target = "/repo/" + m[1];
        if (!linked.has(target)) dataOnly.add(target);
        enqueue(target);
      }
    }
  }

  const repoFound: Record<string, "linked" | "page-data"> = {};
  for (const pg of pages) {
    if (!REPO_PATH.test(pg.path)) continue;
    repoFound[pg.path] = linked.has(pg.path) ? "linked" : "page-data";
  }
  const leftPaths = queue.slice(next);
  return {
    pages,
    repoFound,
    leftUnread: leftPaths.length,
    leftPaths,
    markers: options.markers,
    expectRepos: options.expectRepos ?? null,
  };
}

export function exitCodeOf(report: Report): 0 | 1 {
  if (report.leftUnread > 0) return 1;
  for (const pg of report.pages) {
    if (pg.status !== 200 || pg.control === 0) return 1;
    if (pg.markers.some((n) => n > 0)) return 1;
  }
  if (report.expectRepos !== null && Object.keys(report.repoFound).length !== report.expectRepos) return 1;
  return 0;
}

export function formatReport(report: Report): string[] {
  const red = (t: string): string => redact(t, report.markers);
  const lines: string[] = [];
  let hitTotal = 0;
  let ok = 0;
  let misses = 0;
  let notAnswered = 0;
  for (const pg of report.pages) {
    const total = pg.markers.reduce((a, b) => a + b, 0);
    hitTotal += total;
    if (pg.status === null) {
      notAnswered++;
      lines.push(`page ${red(pg.path)} status none (${pg.reason}) control 0 markers 0`);
      continue;
    }
    if (pg.status === 200) ok++;
    if (pg.control === 0) misses++;
    lines.push(`page ${red(pg.path)} status ${pg.status} control ${pg.control} markers ${total}`);
  }
  report.markers.forEach((_, k) => {
    const on = report.pages.filter((pg) => pg.markers[k] > 0);
    const n = on.reduce((a, pg) => a + pg.markers[k], 0);
    lines.push(`marker ${k + 1} hits ${n}` + (n > 0 ? ` on ${on.map((pg) => red(pg.path)).join(" ")}` : ""));
  });
  const repos = Object.values(report.repoFound);
  const linkedN = repos.filter((v) => v === "linked").length;
  const dataN = repos.length - linkedN;
  const left = report.leftUnread > 0 ? ` (${report.leftPaths.map(red).join(" ")})` : "";
  lines.push(
    `summary pages ${report.pages.length} status-200 ${ok} control-misses ${misses} marker-hits ${hitTotal} ` +
      `not-answered ${notAnswered} left-unread ${report.leftUnread}${left} repository-pages ${repos.length} ` +
      `(linked ${linkedN}, page-data ${dataN}) expected ${report.expectRepos ?? "none"} exit ${exitCodeOf(report)}`,
  );
  return lines;
}

class UsageError extends Error {}

function wholeNumber(v: string, min: number, name: string): number {
  if (!/^\d+$/.test(v) || !Number.isSafeInteger(Number(v)) || Number(v) < min) {
    throw new UsageError(`${name} needs a whole number of ${min} or more.`);
  }
  return Number(v);
}

function parseArgs(argv: string[]): CheckOptions {
  let origin: string | null = null;
  let markersFile: string | null = null;
  let control: string | null = null;
  let maxPages = 500;
  let timeoutMs = 15000;
  let expectRepos: number | null = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      if (!["--markers", "--control", "--max-pages", "--timeout-ms", "--expect-repos"].includes(a)) {
        throw new UsageError("Unknown option.");
      }
      const v = argv[i + 1];
      if (v === undefined || v.startsWith("--")) throw new UsageError(`${a} needs a value.`);
      i++;
      if (a === "--markers") markersFile = v;
      else if (a === "--control") control = v;
      else if (a === "--max-pages") maxPages = wholeNumber(v, 1, a);
      else if (a === "--timeout-ms") timeoutMs = wholeNumber(v, 1, a);
      else expectRepos = wholeNumber(v, 0, a);
    } else {
      if (origin !== null) throw new UsageError("Give one origin only.");
      origin = a;
    }
  }
  if (origin === null) throw new UsageError("Give the origin to read.");
  let u: URL;
  try {
    u = new URL(origin);
  } catch {
    throw new UsageError("The origin does not parse.");
  }
  if (
    (u.protocol !== "http:" && u.protocol !== "https:") ||
    u.pathname !== "/" ||
    u.search !== "" ||
    u.hash !== "" ||
    origin.includes("?") ||
    origin.includes("#") ||
    u.username !== "" ||
    u.password !== ""
  ) {
    throw new UsageError("The origin must be http or https with no path, query or fragment.");
  }
  if (markersFile === null) throw new UsageError("--markers is required.");
  if (control === null || control === "") throw new UsageError("--control is required and not empty.");
  let markers: string[];
  try {
    markers = readMarkers(markersFile);
  } catch {
    throw new UsageError(`--markers: cannot read ${path.basename(markersFile)}.`);
  }
  if (markers.length === 0) throw new UsageError(`--markers: ${path.basename(markersFile)} holds no marker.`);
  return { origin: u.origin, markers, control, maxPages, timeoutMs, expectRepos };
}

export async function run(
  argv: string[],
  out: (line: string) => void,
  err: (line: string) => void,
): Promise<0 | 1 | 2> {
  let options: CheckOptions;
  try {
    options = parseArgs(argv);
  } catch (e) {
    err(e instanceof UsageError ? `check-pages: ${e.message}` : "check-pages: usage error.");
    return 2;
  }
  const report = await checkPages(options);
  for (const line of formatReport(report)) out(line);
  return exitCodeOf(report);
}

if (require.main === module) {
  run(
    process.argv.slice(2),
    (l) => console.log(l),
    (l) => console.error(l),
  ).then(
    (code) => process.exit(code),
    () => {
      console.error("check-pages: failed.");
      process.exit(1);
    },
  );
}
