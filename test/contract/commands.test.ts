import { test, after } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/**
 * Contract tests: what the commands people rely on do TODAY.
 *
 * These pin current behaviour, not intended behaviour. A later change that
 * alters an exit code, an empty-list line or the snapshot's shape fails here
 * at once, so the change has to be made on purpose.
 *
 * Every command runs as a real child process against a store in a temporary
 * folder made here and removed afterwards. The child runs with that folder as
 * its working directory and as ATLAS_ROOT / ATLAS_DATA_DIR, so neither the
 * store, the config nor any snapshot inside the checkout is read or written.
 * All fixtures are made up.
 */

const repoRoot = process.cwd();
const tsxBin = path.join(repoRoot, "node_modules", ".bin", "tsx");
const contextCli = path.join(repoRoot, "bin", "atlas-context.ts");
const ingestScript = path.join(repoRoot, "scripts", "ingest-decision.ts");
const setupDbScript = path.join(repoRoot, "scripts", "setup-db.ts");

const dirs: string[] = [];
after(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

interface Work {
  dir: string;
  dataDir: string;
}

/** A fresh temporary folder; `withStore` also creates an empty store in it. */
function makeWork(withStore: boolean): Work {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "atlas-contract-"));
  dirs.push(dir);
  const work = { dir, dataDir: path.join(dir, "data") };
  if (withStore) {
    const r = run(work, setupDbScript, []);
    assert.equal(r.status, 0, `setup-db failed: ${r.stderr}`);
  }
  return work;
}

function childEnv(work: Work): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of [
    "ATLAS_HOME",
    "ATLAS_SESSION_ID",
    "ATLAS_DEBUG",
    "OWNER_SNAPSHOT_PATH",
    "npm_lifecycle_event",
  ]) {
    delete env[k];
  }
  return {
    ...env,
    ATLAS_ROOT: work.dir,
    ATLAS_DATA_DIR: work.dataDir,
    // The child runs outside the checkout; keep the `@/` import alias working.
    TSX_TSCONFIG_PATH: path.join(repoRoot, "tsconfig.json"),
    NO_COLOR: "1",
  };
}

function run(work: Work, script: string, args: string[]) {
  const r = spawnSync(tsxBin, [script, ...args], {
    cwd: work.dir,
    env: childEnv(work),
    encoding: "utf8",
    timeout: 60_000,
  });
  if (r.error) throw r.error;
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

const ctx = (work: Work, ...args: string[]) => run(work, contextCli, args);

// --- 1. bin/atlas-context.ts ----------------------------------------------

test("context: a missing store exits 1 with the setup-db hint and creates nothing", () => {
  const work = makeWork(false);
  for (const args of [
    ["session", "begin", "--id", "sess-fixture-1"],
    ["list", "--stale"],
    ["train", "surface"],
    ["get", "--project", "demo-project"],
    ["add", "--project", "demo-project", "--subject", "s", "--claim", "c"],
  ]) {
    const r = ctx(work, ...args);
    assert.equal(r.status, 1, `${args.join(" ")}: exit code`);
    assert.match(r.stderr, /^atlas-context: atlas: no database at /, args.join(" "));
    assert.match(r.stderr, /npm run setup-db/, args.join(" "));
    assert.equal(r.stdout, "", args.join(" "));
  }
  assert.equal(fs.existsSync(path.join(work.dataDir, "atlas.db")), false, "no store is created");
});

test("context: list --stale on an empty store prints \"nothing to show.\" and exits 0", () => {
  const work = makeWork(true);
  const r = ctx(work, "list", "--stale");
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "nothing to show.\n");
  assert.equal(r.stderr, "");
});

test("context: get on an empty store prints its own empty line and exits 0", () => {
  const work = makeWork(true);
  const r = ctx(work, "get", "--project", "demo-project");
  assert.equal(r.status, 0);
  assert.equal(r.stdout, 'no context cards for "demo-project".\n');
  assert.equal(r.stderr, "");
});

test("context: train surface on an empty store prints nothing and exits 0", () => {
  const work = makeWork(true);
  const r = ctx(work, "train", "surface");
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "");
  assert.equal(r.stderr, "");
});

test("context: session begin writes the state file in the data folder and exits 0", () => {
  const work = makeWork(true);
  const r = ctx(work, "session", "begin", "--id", "sess-fixture-1");
  assert.equal(r.status, 0, r.stderr);
  const stateFile = path.join(work.dataDir, ".current-session");
  assert.equal(r.stdout, `began session sess-fixture-1 (state: ${stateFile})\n`);
  assert.equal(fs.readFileSync(stateFile, "utf8"), "sess-fixture-1\n");
});

test("context: session begin without --id exits 2", () => {
  const work = makeWork(true);
  const r = ctx(work, "session", "begin");
  assert.equal(r.status, 2);
  assert.equal(r.stderr, "session begin requires --id <session-id>\n");
});

test("context: add saves a card that get, list --stale and session attribution read back", () => {
  const work = makeWork(true);
  assert.equal(ctx(work, "session", "begin", "--id", "sess-fixture-2").status, 0);
  fs.writeFileSync(path.join(work.dir, "fixture-note.txt"), "first\n");

  const add = ctx(
    work,
    "add",
    "--project", "demo-project",
    "--subject", "widget count",
    "--claim", "three widgets",
    "--source", "fixture-note.txt"
  );
  assert.equal(add.status, 0, add.stderr);
  const lines = add.stdout.split("\n");
  assert.equal(lines[0], "[FRESH] saved demo-project:widget-count");
  assert.equal(lines[1], "[FRESH] widget count  demo-project");
  assert.equal(lines[2], "  three widgets");
  assert.equal(lines[3], "  session sess-fix");
  assert.match(lines[4], /^ {2}sources: fixture-note\.txt {2}· {2}verified /);

  const get = ctx(work, "get", "--project", "demo-project");
  assert.equal(get.status, 0, get.stderr);
  assert.match(get.stdout, /^1 card\n\n\[FRESH\] widget count {2}demo-project\n {2}three widgets\n/);

  const getJson = ctx(work, "get", "--project", "demo-project", "--json");
  assert.equal(getJson.status, 0, getJson.stderr);
  const cards = JSON.parse(getJson.stdout) as { id: string; originSessionId: string }[];
  assert.equal(cards.length, 1);
  assert.equal(cards[0].id, "demo-project:widget-count");
  assert.equal(cards[0].originSessionId, "sess-fixture-2");

  const fresh = ctx(work, "list", "--stale");
  assert.equal(fresh.status, 0);
  assert.equal(fresh.stdout, "nothing to show.\n", "a fresh card is not stale");

  fs.writeFileSync(path.join(work.dir, "fixture-note.txt"), "changed\n");
  const drifted = ctx(work, "list", "--stale");
  assert.equal(drifted.status, 0);
  assert.match(drifted.stdout, /^\[DRIFTED\] demo-project:widget-count {2}widget count {2}\S/);
});

test("context: add without --project, --subject and --claim exits 2", () => {
  const work = makeWork(true);
  const r = ctx(work, "add", "--project", "demo-project");
  assert.equal(r.status, 2);
  assert.equal(r.stderr, "add requires --project, --subject and --claim\n");
});

test("context: add of an uncheckable card exits 1 and stores nothing", () => {
  const work = makeWork(true);
  const r = ctx(work, "add", "--project", "demo-project", "--subject", "s", "--claim", "c");
  assert.equal(r.status, 1);
  assert.match(r.stderr, /^add failed: refusing to store an uncheckable card/);
  assert.equal(ctx(work, "get", "--project", "demo-project").stdout, 'no context cards for "demo-project".\n');
});

test("context: train surface lists a train with a pending item", () => {
  const work = makeWork(true);
  const q = ctx(work, "train", "enqueue", "demo-project", "--item", "cut a release");
  assert.equal(q.status, 0, q.stderr);
  assert.equal(q.stdout, "queued #1 [obligation] on demo-project — the merge is the handoff; move on\n");
  const r = ctx(work, "train", "surface");
  assert.equal(r.status, 0, r.stderr);
  assert.equal(
    r.stdout,
    "[release-train] trains with pending items (details: atlas-context train status <repo>):\n" +
      "  demo-project: 1 pending\n"
  );
});

test("context: an unknown command or subcommand exits 2", () => {
  const work = makeWork(true);
  const cmd = ctx(work, "no-such-verb");
  assert.equal(cmd.status, 2);
  assert.match(cmd.stderr, /^unknown command: no-such-verb\n/);
  const train = ctx(work, "train", "no-such-sub");
  assert.equal(train.status, 2);
  assert.match(train.stderr, /^unknown train subcommand: no-such-sub/);
  const session = ctx(work, "session", "no-such-sub");
  assert.equal(session.status, 2);
  assert.equal(session.stderr, "unknown session subcommand: no-such-sub\n");
});

// --- 2. scripts/ingest-decision.ts ----------------------------------------

test("ingest-decision: no argument exits 2 with its usage line", () => {
  const work = makeWork(false);
  const r = run(work, ingestScript, []);
  assert.equal(r.status, 2);
  assert.equal(r.stdout, "");
  assert.equal(r.stderr, "usage: tsx scripts/ingest-decision.ts [--verbose] <card.md> [...]\n");
});

test("ingest-decision: --verbose alone still counts as no argument and exits 2", () => {
  const work = makeWork(false);
  const r = run(work, ingestScript, ["--verbose"]);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /^usage: tsx scripts\/ingest-decision\.ts/);
});

// --- 3. npm scripts --------------------------------------------------------

test("npm scripts: context, scan, snapshot, snapshot:owner and ingest:decision exist and name a file that exists", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, "package.json"), "utf8")) as {
    scripts: Record<string, string>;
  };
  const expected: Record<string, string> = {
    context: "bin/atlas-context.ts",
    scan: "scripts/scan.ts",
    snapshot: "scripts/snapshot.ts",
    "snapshot:owner": "scripts/snapshot-owner.ts",
    "ingest:decision": "scripts/ingest-decision.ts",
  };
  for (const [name, file] of Object.entries(expected)) {
    assert.equal(pkg.scripts[name], `tsx ${file}`, `npm script "${name}"`);
    assert.ok(fs.statSync(path.join(repoRoot, file)).isFile(), `${file} exists`);
  }
});

// --- 4. public-snapshot.json ----------------------------------------------

test("public-snapshot.json parses and has exactly today's top-level keys", () => {
  const raw = fs.readFileSync(path.join(repoRoot, "public-snapshot.json"), "utf8");
  const snap = JSON.parse(raw) as Record<string, unknown>;
  assert.equal(typeof snap, "object");
  assert.ok(snap !== null && !Array.isArray(snap));
  assert.deepEqual(Object.keys(snap).sort(), [
    "activity",
    "contextCards",
    "contextMetrics",
    "freshness",
    "generatedAt",
    "repos",
    "stats",
    "summaries",
    "usage",
  ]);
});
