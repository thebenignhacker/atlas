import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * In the public view, /tokens, /roadmap, /strategy, /sessions, /session-board,
 * /todos, /decisions, /digest and /settings render only the private-view
 * placeholder, whose heading was an h2, so those pages had no h1. The
 * placeholder's heading is now the page's h1, and the shell around it adds none.
 */

test("the layout and sidebar around a page carry no h1 of their own", () => {
  for (const f of ["app/layout.tsx", "components/Sidebar.tsx"]) {
    assert.doesNotMatch(readFileSync(join(process.cwd(), f), "utf8"), /<h1\b/, `${f} adds no h1`);
  }
});
