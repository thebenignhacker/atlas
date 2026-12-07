import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GIT_ENV } from "../git/env";

/**
 * A word that must never appear in this repository is kept out by a test that
 * knows only the word's hash. The repository holds the hash and never the
 * word, so the check itself cannot leak what it guards.
 *
 * Every file git tracks is read: the words of its path and, when the file is
 * text, the words of its content. A word is a run of letters and digits; a run
 * is also split where a lower-case letter is followed by an upper-case one,
 * and both the whole run and its parts are checked. Each word is put in lower
 * case, hashed with SHA-256 over its UTF-8 bytes, and compared with the stored
 * hashes. A hit names the file and the line, never the word.
 */

/** SHA-256 (hex) of each reserved word, in lower case, UTF-8. */
const STORED_HASHES: readonly string[] = [
  "e0b6badfa509786d883e42af7ff41ea6d06d1a520445c8ed75d1aefb4a5c60cd",
];

// Built at run time, so the type checker does not judge Unicode property escapes against the target.
const RUN = new RegExp("[\\p{L}\\p{N}]+", "gu");
const CAMEL_BREAK = new RegExp("(?<=\\p{Ll})(?=\\p{Lu})", "u");

/** Where a reserved word was found. Line 0 means the file's path. */
interface Hit {
  file: string;
  line: number;
}

interface ScanResult {
  hits: Hit[];
  read: number;
  skipped: number;
}

function sha256(word: string): string {
  return createHash("sha256").update(word, "utf8").digest("hex");
}

/** Every word of a piece of text: each run, and its camel-case parts. */
function wordsOf(text: string): string[] {
  const out: string[] = [];
  for (const match of text.matchAll(RUN)) {
    const run = match[0];
    out.push(run);
    const parts = run.split(CAMEL_BREAK);
    if (parts.length > 1) out.push(...parts);
  }
  return out;
}

/** The text of a buffer, or null when it is not text: it holds a NUL byte or is not valid UTF-8. */
function asText(buf: Buffer): string | null {
  if (buf.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(buf);
  } catch {
    return null;
  }
}

function trackedFiles(root: string): string[] {
  const out = execFileSync("git", ["ls-files", "-z"], { cwd: root, env: GIT_ENV, encoding: "utf8" });
  return out.split("\0").filter((f) => f.length > 0);
}

/** Checks every tracked file under `root` against `hashes`. */
function scanTree(root: string, hashes: readonly string[]): ScanResult {
  const stored = new Set(hashes);
  const seen = new Map<string, boolean>();
  const isReserved = (word: string): boolean => {
    const lower = word.toLowerCase();
    let found = seen.get(lower);
    if (found === undefined) {
      found = stored.has(sha256(lower));
      seen.set(lower, found);
    }
    return found;
  };

  const hits: Hit[] = [];
  let read = 0;
  let skipped = 0;
  for (const file of trackedFiles(root)) {
    if (wordsOf(file).some(isReserved)) hits.push({ file, line: 0 });

    const full = join(root, file);
    let text: string | null = null;
    try {
      if (lstatSync(full).isFile()) text = asText(readFileSync(full));
    } catch {
      text = null;
    }
    if (text === null) {
      skipped++;
      continue;
    }
    read++;
    text.split("\n").forEach((line, i) => {
      if (wordsOf(line).some(isReserved)) hits.push({ file, line: i + 1 });
    });
  }
  return { hits, read, skipped };
}

function describe(hit: Hit): string {
  return hit.line === 0 ? `${hit.file} (its path)` : `${hit.file}:${hit.line}`;
}

/** A made-up lower-case word of letters only, so no digit stops a camel-case split. */
function madeUpWord(): string {
  const letters = "abcdefghijklmnopqrstuvwxyz";
  return "zq" + Array.from(randomBytes(10), (b) => letters[b % letters.length]).join("");
}

test("the check catches a planted word in a line, inside a camel-case name and in a file name", () => {
  const dir = mkdtempSync(join(tmpdir(), "internal-words-"));
  try {
    const word = madeUpWord();
    const hash = sha256(word);
    const capitalised = word[0].toUpperCase() + word.slice(1);

    writeFileSync(join(dir, "plain.txt"), `first line\nsecond line holds ${word} here\nthird line\n`);
    mkdirSync(join(dir, "src"));
    writeFileSync(join(dir, "src", "code.ts"), `// header\n\nconst value = 1;\nexport const alpha${capitalised}Omega = value;\n`);
    writeFileSync(join(dir, `notes${capitalised}.md`), "nothing to see in here\n");
    writeFileSync(join(dir, "clean.txt"), `${word.slice(0, -1)} and ${word}x are other words\n`);
    writeFileSync(join(dir, "blob.bin"), Buffer.from([0x00, 0x01, 0x02, 0xff]));

    execFileSync("git", ["init", "-q"], { cwd: dir, env: GIT_ENV });
    execFileSync("git", ["add", "-A"], { cwd: dir, env: GIT_ENV });

    const result = scanTree(dir, [hash]);
    const found = result.hits.map(describe).sort();
    assert.deepEqual(found, [`notes${capitalised}.md (its path)`, "plain.txt:2", "src/code.ts:4"].sort());
    assert.equal(result.read, 4);
    assert.equal(result.skipped, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("no tracked file holds a reserved word in its path or its text", () => {
  const result = scanTree(process.cwd(), STORED_HASHES);
  console.log(`files read: ${result.read}, files skipped as not text: ${result.skipped}`);
  assert.ok(result.read > 0, "the check read the tree");
  assert.deepEqual(result.hits.map(describe), [], "a reserved word is in these places");
});
