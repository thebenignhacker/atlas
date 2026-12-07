import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

/**
 * This repository holds no command that deploys anything. A deploy is never a
 * side effect of code in the tree. The words searched for are built from parts
 * here, so this file does not hold the phrase itself.
 */

const root = process.cwd();
const tool = ["ver", "cel"].join("");
const verb = ["de", "ploy"].join("");
const flag = ["--", "pr", "od"].join("");
const deployCommand = new RegExp(`\\b${tool}\\s+${verb}\\b`);
const prodFlag = new RegExp(`${tool}\\b[^\\n]*${flag}\\b`);

function walk(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === ".git") continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else if (e.isFile()) out.push(p);
  }
  return out;
}

test("no file under scripts, bin or lib, and not package.json, holds a deploy command", () => {
  const files = [
    ...walk(path.join(root, "scripts")),
    ...walk(path.join(root, "bin")),
    ...walk(path.join(root, "lib")),
    path.join(root, "package.json"),
  ];
  const hits: string[] = [];
  for (const f of files) {
    const text = fs.readFileSync(f, "utf8");
    text.split("\n").forEach((line, i) => {
      if (deployCommand.test(line) || prodFlag.test(line)) {
        hits.push(`${path.relative(root, f)}:${i + 1}`);
      }
    });
  }
  assert.deepEqual(hits, []);
});
