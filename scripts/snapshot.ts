import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import {
  generatePublicSnapshot,
  distinctiveTokens,
  hiddenNameLeak,
  listedIdentifierLeak,
  namePattern,
  sensitiveRepoClones,
  snapshotPath,
} from "@/lib/snapshot";
import { loadConfig } from "@/lib/config";
import { getReadDb } from "@/lib/db";
import { slug } from "@/lib/context/store";
import { DEFAULT_PUBLIC_USAGE_PROJECTS, publicFeatureKey } from "@/lib/usage/catalog-meta";
import {
  runPlantedRowCheck,
  type BuildResult,
  type BuildSource,
  type Refusal,
  type RefusalKind,
} from "@/lib/publish/planted-row";
import { controlInput, plantedInput } from "@/test/publish/fixture";

/** Anything that looks like an absolute or home-relative filesystem path. One
 *  definition, used by every per-field check below, so a path shape can never
 *  be caught in one section and missed in another. */
const pathish = /(?:\/(?:Users|home|root|var|tmp|private|opt|mnt)\/|~\/|\\\\)/;

type Snapshot = ReturnType<typeof generatePublicSnapshot>;

/**
 * ADVERSARIALLY verify a built public snapshot leaks nothing:
 *  - no home directory / username strings
 *  - no private or fork repo names
 *  - no absolute filesystem paths
 *  - no title or file path of a private record (todos, decisions, skipped
 *    decision files)
 * Returns every refusal, each with its kind; an empty list passes. Reads the
 * store, config and home directory of `source` only, and closes nothing.
 */
function gate(snapshot: Snapshot, source: BuildSource): Refusal[] {
  const json = JSON.stringify(snapshot, null, 2);
  const db = source.db;

  const violations: Refusal[] = [];
  const refuse = (line: string, kind: RefusalKind = "other"): void => {
    violations.push({ kind, line });
  };

  // A name the shared rule cannot read (it holds no letter or digit) stops the
  // build; an absent or empty value is not a name and is skipped by callers.
  const unmatchable = (who: string, name: string): void => {
    refuse(
      `${who}: the name "${name}" cannot be matched as a whole token (it holds no letter or digit)`
    );
  };
  const readable = (name: string): boolean => {
    try {
      namePattern(name, false);
      return true;
    } catch {
      return false;
    }
  };

  // 1) Home dir + username must not appear ANYWHERE (path, owner, URL, text).
  //    The username is read by the shared rule, in its own letter case.
  const home = source.home;
  const username = path.basename(home);
  if (json.includes(home)) refuse(`home directory path "${home}" present`);
  if (username) {
    if (!readable(username)) unmatchable("system username", username);
    else if (new RegExp(namePattern(username, false)).test(json))
      refuse(`system username "${username}" present (check repo owners/URLs)`);
  }

  // 2) No private/fork repo names anywhere (incl. bare references in commit
  //    messages, descriptions, AI summaries). The gate reads the store the
  //    build just read (source.db): once it opened a store of its own, which
  //    was a different one whenever ATLAS_DATA_DIR was set, so it could verify
  //    the wrong data and pass.
  {
    // Each hidden row goes by its directory name and, when it differs, by its
    // GitHub name (repoName), which takes the directory name's steps below.
    // Mirrors lib/snapshot.
    const hidden = (
      db
        .prepare("SELECT slug, name, repoName FROM repos WHERE visibility != 'public' OR isFork = 1")
        .all() as { slug: string; name: string; repoName: string | null }[]
    ).flatMap((h) =>
      h.repoName && h.repoName.toLowerCase() !== h.name.toLowerCase()
        ? [
            { slug: h.slug, name: h.name },
            { slug: h.slug, name: h.repoName },
          ]
        : [{ slug: h.slug, name: h.name }]
    );
    // Every identifier this snapshot publishes on purpose. Compared against the
    // WHOLE token a hidden name is found inside, below.
    const publicIdentifiers = new Set(
      snapshot.repos
        .flatMap((r) => [r.name, r.slug, r.repoName])
        .filter((s): s is string => !!s)
        .map((s) => s.toLowerCase())
    );
    // Published repo NAMES only — deliberately not slugs or repoNames. A hidden
    // repo whose name is literally a published repo's name (a fork, or two repos
    // of the same name in different orgs) is already disclosed by that published
    // name, so tokens extending it reveal nothing further, and checking it would
    // deadlock the publish with no configuration remedy.
    //
    // Widening THIS set is what created a gate bypass: with slugs and repoNames
    // in it, a private `secretless-ai` was exempted wholesale merely because an
    // unrelated public repo carried `repoName: "secretless-ai"`, and every token
    // containing that private name published freely. The wider set is still used
    // below for per-TOKEN clearing, which is safe because each of its members is
    // serialized into the artifact verbatim anyway.
    const publishedNames = new Set(snapshot.repos.map((r) => r.name.toLowerCase()));
    for (const h of hidden) {
      if (publishedNames.has(h.name.toLowerCase())) continue;
      // Only flag DISTINCTIVE names. Generic single words ("test", "registry")
      // collide with normal commit-message English and reveal no private repo;
      // compound/namespaced or long names ("aim-roadmap") are the real signal.
      const distinctive = h.name.length >= 5 && (h.name.length >= 12 || /[-_]/.test(h.name));
      if (!distinctive) continue;
      if (!readable(h.name)) {
        unmatchable(`repository "${h.slug}"`, h.name);
        continue;
      }
      const leaked = hiddenNameLeak(h.name, json, publicIdentifiers);
      if (leaked !== null)
        refuse(
          `hidden repo name "${h.name}" referenced in snapshot text (as "${leaked}")`,
          "repository-name"
        );
    }
  }

  // 3) No absolute unix paths anywhere (common home + system roots).
  if (/\/(?:Users|home|root)\/[\w.-]+/.test(json))
    refuse("absolute filesystem path present", "local-path");

  // 4) No credential-like tokens (GitHub PAT, AWS key, OpenAI/Anthropic key,
  //    Slack token, private-key header) anywhere in the snapshot text.
  const tokenPatterns: [string, RegExp][] = [
    ["GitHub token", /gh[posru]_[A-Za-z0-9]{20,}/],
    ["GitHub PAT", /github_pat_[A-Za-z0-9_]{20,}/],
    ["AWS access key", /AKIA[0-9A-Z]{16}/],
    ["OpenAI/Anthropic key", /sk-[A-Za-z0-9-]{20,}/],
    ["Slack token", /xox[baprs]-[A-Za-z0-9-]{10,}/],
    ["private key block", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ];
  for (const [label, re] of tokenPatterns) {
    if (re.test(json)) refuse(`possible ${label} present`);
  }

  // 5) Context cards: only PUBLIC cards, and never their guts (source paths,
  //    verify commands, drift paths, origin session). These would leak machine
  //    layout and internal commands even though the claim itself is public.
  for (const c of snapshot.contextCards) {
    if (c.visibility !== "public")
      refuse(`non-public context card "${c.id}" present in snapshot`);
    if (c.sensitive)
      refuse(`SENSITIVE context card "${c.id}" present in snapshot`);
    if (c.provenance.length > 0)
      refuse(`context card "${c.id}" leaked provenance paths`);
    if (c.verifyCommand)
      refuse(`context card "${c.id}" leaked a verify command`);
    if (c.driftedPaths.length > 0)
      refuse(`context card "${c.id}" leaked drifted paths`);
    if (c.originSessionId)
      refuse(`context card "${c.id}" leaked an origin session id`);
  }

  // 6) Published metrics must describe ONLY the public cards — never disclose
  //    the count or freshness of private cards. Fail closed on any mismatch.
  const m = snapshot.contextMetrics;
  const freshnessSum = Object.values(m.freshness).reduce((a, b) => a + b, 0);
  if (m.totalCards !== snapshot.contextCards.length)
    refuse(
      `contextMetrics.totalCards (${m.totalCards}) != public card count (${snapshot.contextCards.length}) — leaks private card count`
    );
  if (freshnessSum !== snapshot.contextCards.length)
    refuse(
      `contextMetrics freshness sum (${freshnessSum}) != public card count (${snapshot.contextCards.length}) — leaks private card freshness`
    );
  if (m.reads !== 0)
    refuse(`contextMetrics.reads (${m.reads}) should be 0 publicly (owner usage)`);

  // 7) SENSITIVE content must NEVER appear — a hard never-publish that holds
  //    even for GitHub-public repos. Re-derive the sensitive set independently
  //    of lib/snapshot (defense in depth) and fail closed if anything leaks:
  //    a sensitive repo (by slug or name), a sensitive card (by id or its
  //    distinctive claim/subject text), or any sensitive repo in snapshot.repos.
  // loadConfig has already canonicalized these to slug form.
  const sensitiveSlugs = source.config.sensitiveRepos;
  const sensitiveSlugSet = new Set(sensitiveSlugs);
  if (sensitiveSlugs.length > 0) {
    {
      // Fail closed (don't crash) if the DB predates the sensitive column: the
      // flag-based exclusion can't be trusted, so abort the snapshot.
      const hasSensitiveCol = (
        db.prepare("PRAGMA table_info(context_cards)").all() as { name: string }[]
      ).some((c) => c.name === "sensitive");
      if (!hasSensitiveCol) {
        refuse(
          "context_cards predates the `sensitive` column — run `npm run setup-db` to migrate (fail-closed)"
        );
      } else {
        const sensitiveRepoRows = db
          .prepare(
            `SELECT slug, name, owner, repoName, visibility FROM repos WHERE slug IN (${sensitiveSlugs
              .map(() => "?")
              .join(",")})`
          )
          .all(...sensitiveSlugs) as {
          slug: string;
          name: string;
          owner: string | null;
          repoName: string | null;
          visibility: string | null;
        }[];
        // Every clone of a listed repository (each row with the owner and
        // repoName, in lower case, of a listed row) withholds the cards on it,
        // as the listed slug does. Mirrors lib/snapshot.
        const repoKey = (owner: string, repoName: string): string =>
          JSON.stringify([owner.toLowerCase(), repoName.toLowerCase()]);
        const keyedRows = db
          .prepare(
            "SELECT slug, name, owner, repoName FROM repos WHERE owner IS NOT NULL AND repoName IS NOT NULL"
          )
          .all() as { slug: string; name: string; owner: string; repoName: string }[];
        const listedKeys = new Set(
          sensitiveRepoRows.flatMap((r) =>
            r.owner === null || r.repoName === null ? [] : [repoKey(r.owner, r.repoName)]
          )
        );
        const withheldSlugSet = new Set([
          ...sensitiveSlugSet,
          ...keyedRows
            .filter((r) => listedKeys.has(repoKey(r.owner, r.repoName)))
            .map((r) => slug(r.slug)),
        ]);
        // All active cards that are sensitive: flagged, under a sensitive repo
        // in any of its clones, or whose project maps to one of their slugs.
        // Mirrors lib/snapshot.
        const sensitiveCards = (
          db
            .prepare(
              "SELECT id, subject, claim, detail, project, repoSlug, sensitive FROM context_cards WHERE status='active'"
            )
            .all() as {
            id: string;
            subject: string;
            claim: string;
            detail: string | null;
            project: string;
            repoSlug: string | null;
            sensitive: number;
          }[]
        ).filter(
          (c) =>
            c.sensitive === 1 ||
            (c.repoSlug && withheldSlugSet.has(slug(c.repoSlug))) ||
            withheldSlugSet.has(slug(c.project))
        );

        const publicSlugSet = new Set(snapshot.repos.map((r) => r.slug));
        // The identifiers of a listed row looked for as words below: its slug,
        // and its directory name unless a published card carries that name, in
        // any letter case, as its own name, as when another owner's repository
        // of the same name sits in the directory named after it. That name is in
        // the artifact as the published repository's, so refusing it would stop
        // every snapshot while both settings stand; check 2 skips such a hidden
        // name for the same reason. In its place the row's owner and repoName
        // are looked for, written owner/repoName as in a GitHub URL. No published
        // field carries that pair (the remote URL is not published), and
        // lib/snapshot does not redact it, as it redacts no name a published card
        // carries, so this check is the one that refuses free text naming the
        // listed repository by its owner and repoName. The name is skipped only
        // for a row GitHub answered for (visibility public or private), whose
        // owner and repoName are then GitHub's: lib/snapshot withholds every row
        // with them in any letter case, and the owner and repoName check below
        // refuses a published card with them. A row GitHub did not answer for
        // keeps the owner and name of its remote, which a transfer leaves out of
        // date, so the published repository of the same name can be the listed
        // one, and the name is still refused. So is the name of a row whose clone
        // sits in a directory named otherwise than its repoName, as after a
        // rename on GitHub: a published card that carries the directory name
        // need not carry that repoName.
        //
        // The list holds every name a repository goes by, so such a row's
        // GitHub name (repoName, when it differs from the directory name in
        // lower case) is looked for as well, as lib/snapshot redacts it. It is
        // looked for bare, or, for a row GitHub answered for whose repoName a
        // published card carries as its name or repoName, written
        // owner/repoName, for the reason the directory name is: that bare name
        // is in the artifact as the published repository's own.
        const publishedNames = new Set(snapshot.repos.map((r) => r.name.toLowerCase()));
        const publishedNamesAndRepoNames = new Set(
          snapshot.repos
            .flatMap((p) => [p.name, p.repoName])
            .filter((s): s is string => !!s)
            .map((s) => s.toLowerCase())
        );
        // Whether GitHub answered for a listed row during the scan (visibility
        // public or private), so that its owner and repoName are GitHub's and
        // not its remote's (applyEnrichment in lib/scanners/repos.ts).
        type ListedRow = (typeof sensitiveRepoRows)[number];
        const answered = (r: ListedRow): r is ListedRow & { owner: string; repoName: string } =>
          r.owner !== null &&
          r.repoName !== null &&
          (r.visibility === "public" || r.visibility === "private");
        const listedTokens = (r: ListedRow): string[] => {
          const tokens =
            answered(r) &&
            r.repoName.toLowerCase() === r.name.toLowerCase() &&
            publishedNames.has(r.name.toLowerCase())
              ? [r.slug, `${r.owner}/${r.repoName}`]
              : [r.slug, r.name];
          if (r.repoName && r.repoName.toLowerCase() !== r.name.toLowerCase())
            tokens.push(
              answered(r) && publishedNamesAndRepoNames.has(r.repoName.toLowerCase())
                ? `${r.owner}/${r.repoName}`
                : r.repoName
            );
          return tokens;
        };
        // A word match also finds a listed identifier inside a longer token,
        // since `\b` treats `-` as a boundary: vault inside vault-docs. Such a
        // token is not counted when it is the name, slug or repoName of a
        // published card (the identifiers check 2 clears tokens against) and
        // not the listed row's own slug, name or repoName, and only for a row
        // GitHub answered for. That row's owner and repoName are GitHub's, and
        // lib/snapshot withholds, and the check below refuses, every card with
        // them, so a published card is another repository. A row GitHub did
        // not answer for keeps the owner and name of its remote, which a
        // transfer or a rename leaves out of date, so a published card whose
        // name extends the listed name can be the listed repository in another
        // directory, and every word match of its identifiers still counts.
        const publishedIdentifiers = new Set(
          snapshot.repos
            .flatMap((p) => [p.name, p.slug, p.repoName])
            .filter((s): s is string => !!s)
            .map((s) => s.toLowerCase())
        );
        const clearedFor = (r: ListedRow): Set<string> => {
          if (!answered(r)) return new Set();
          const own = new Set([r.slug, r.name, r.repoName].map((s) => s.toLowerCase()));
          return new Set([...publishedIdentifiers].filter((s) => !own.has(s)));
        };
        for (const r of sensitiveRepoRows) {
          if (publicSlugSet.has(r.slug))
            refuse(`sensitive repo "${r.slug}" present in snapshot.repos`);
          const cleared = clearedFor(r);
          for (const token of listedTokens(r)) {
            if (!token) continue;
            if (!readable(token)) {
              unmatchable(`repository "${r.slug}"`, token);
              continue;
            }
            if (listedIdentifierLeak(token, json, cleared) !== null)
              refuse(`sensitive repo identifier "${token}" present in snapshot text`);
          }
        }
        // The checks above look for the listed clone's own identifiers. Another
        // clone of the same GitHub repository has a slug and directory name of
        // its own, so also refuse any published card with the owner and repoName
        // of a listed row.
        for (const [listed, clone] of sensitiveRepoClones(sensitiveRepoRows, snapshot.repos))
          refuse(
            `sensitive repo "${listed}" present in snapshot.repos through the clone "${clone}"`
          );
        // The one-card rule publishes one clone of each GitHub repository and
        // leaves the others out of the text checked above. When a listed row's
        // owner or repoName is unknown, or out of date after a transfer or a
        // rename, no published card has them, and the only rows that carry a
        // listed slug or name can be clones the rule left out. So for each
        // listed row GitHub did not answer for, look for the identifiers
        // listedTokens gives, as words, in the slug and directory name of every
        // clone of a published repository that is not itself published.
        //
        // A listed row GitHub answered for is left out of this check. Its owner
        // and repoName are GitHub's, lib/snapshot withholds every row with them,
        // and the check above refuses a published card with them, so the
        // published repository a clone belongs to is another repository, and a
        // word match in that clone's slug or directory name does not name the
        // listed one. `\b` treats `-` as a boundary, so with testorg/vault
        // listed, vault is found inside vault-docs-wt, the directory of a
        // second clone of the published otherorg/vault-docs. The text checks
        // above still look for that row's identifiers.
        const publishedByKey = new Map<string, string>();
        for (const r of snapshot.repos)
          if (r.owner !== null && r.repoName !== null)
            publishedByKey.set(repoKey(r.owner, r.repoName), r.slug);
        for (const row of keyedRows) {
          const published = publishedByKey.get(repoKey(row.owner, row.repoName));
          if (published === undefined || publicSlugSet.has(row.slug)) continue;
          for (const listedRow of sensitiveRepoRows) {
            if (answered(listedRow)) continue;
            for (const token of listedTokens(listedRow)) {
              // An unreadable name is refused once, by the text check above.
              if (!token || !readable(token)) continue;
              const word = new RegExp(namePattern(token, false), "i");
              if (word.test(row.slug) || word.test(row.name))
                refuse(
                  `sensitive repo identifier "${token}" names "${row.slug}", a clone of the published repository "${published}"`
                );
            }
          }
        }
        // A sensitive card must not appear by id, nor have its text surface via
        // any other card — both the whole trimmed claim/subject AND its
        // distinctive tokens (so a short secret like `prod-db-pw` quoted inside
        // a public card is still caught, not just long verbatim claims).
        //
        // A distinctive token that is, in lower case, the name of a published
        // repo card is not looked for, and neither is a subject or claim that
        // is, trimmed and in lower case, such a name. The artifact carries that
        // name as the repo card's own, and lib/snapshot leaves it as written:
        // it does not redact a sensitive token spelled as a published name.
        // Looking for it would stop every snapshot while the sensitive card
        // exists; check 2 skips a hidden name that is a published name for the
        // same reason.
        //
        // A distinctive token that is not a published name is looked for as a
        // word, and a word match also finds it inside a longer token, since
        // `\b` treats `-` as a boundary: docs-site inside docs-site-v2. An
        // occurrence is read as the whole token around it
        // (listedIdentifierLeak) and is not counted when that token is, in
        // lower case, the name, slug or repoName of a published repo card, as
        // when the sensitive token is a published slug or repoName, or a
        // hyphen-joined part of a published name, slug or repoName. The
        // artifact carries those identifiers as the repo cards' own, and in
        // free text lib/snapshot keeps a token that is one of them as written.
        // The redaction in lib/snapshot and check 2 clear tokens against the
        // same identifiers. A token no published repo card carries is still
        // counted, such as otherorg-docs-site-secrets beside the published
        // slug otherorg-docs-site, as are the sensitive card's other tokens,
        // and a subject or claim that holds a published name among other words
        // is still looked for whole. In the loop below, the checks of its id
        // make no such exception.
        const publicCardIds = new Set(snapshot.contextCards.map((c) => c.id));
        for (const c of sensitiveCards) {
          if (publicCardIds.has(c.id))
            refuse(`sensitive context card "${c.id}" present in snapshot`);
          if (json.includes(c.id))
            refuse(`sensitive context card id "${c.id}" referenced in snapshot text`);
          for (const text of [c.subject, c.claim]) {
            const t = (text ?? "").trim();
            if (publishedNames.has(t.toLowerCase())) continue;
            if (t.length >= 12 && json.includes(t))
              refuse(`sensitive card text from "${c.id}" present in snapshot`);
          }
          for (const tok of [
            ...distinctiveTokens(c.subject),
            ...distinctiveTokens(c.claim),
            ...distinctiveTokens(c.detail),
          ]) {
            if (publishedNames.has(tok.toLowerCase())) continue;
            if (listedIdentifierLeak(tok, json, publishedIdentifiers) !== null)
              refuse(
                `distinctive sensitive token "${tok}" (from card "${c.id}") present in snapshot text`
              );
          }
        }
        // Also catch a card under a sensitive repo by slug/project that wasn't
        // itself flagged sensitive (must still have been dropped upstream).
        for (const c of snapshot.contextCards) {
          if (
            (c.repoSlug && sensitiveSlugSet.has(slug(c.repoSlug))) ||
            sensitiveSlugSet.has(slug(c.project))
          )
            refuse(`card "${c.id}" under a sensitive repo present in snapshot`);
        }
      }
    }
  }

  // 8) Feature usage: the public rollup must carry AGGREGATES ONLY. Owner-only
  //    fields (cwd, gitBranch, paramKeys, raw recentEvents) must be absent by
  //    construction, project attribution must stay within the allowlist, and no
  //    tool-use id or path separator may ride along inside a feature name.
  const usage = snapshot.usage;
  if (!usage) {
    refuse("usage rollup missing from snapshot (fail-closed)");
  } else {
    if (usage.recentEvents !== undefined)
      refuse("usage.recentEvents present — owner-only raw events leaked");
    const uj = JSON.stringify(usage);
    for (const field of ["cwd", "gitBranch", "paramKeys"]) {
      if (uj.includes(`"${field}"`))
        refuse(`usage rollup leaked owner-only field "${field}"`);
    }
    if (/toolu_[A-Za-z0-9]+/.test(uj))
      refuse("usage rollup leaked a tool-use id");
    // Shape guard (don't rely on a bare throw to stay fail-closed): if the
    // rollup is malformed, record a violation instead of crashing past the loops.
    if (!Array.isArray(usage.projects) || !Array.isArray(usage.features)) {
      refuse("usage rollup malformed — projects/features are not arrays");
    } else {
      const cfg = source.config.publicUsageProjects;
      const allowedProjects = new Set([
        ...(cfg.length ? cfg : DEFAULT_PUBLIC_USAGE_PROJECTS),
        "other",
      ]);
      for (const p of usage.projects) {
        if (!allowedProjects.has(p.project))
          refuse(`usage project "${p.project}" not in the public allowlist`);
      }
      // A leaked filesystem path — NOT the legitimate "/" in a slash-command key
      // like "command:/clear". Genuine path markers only (home/system roots, "~/").
      for (const f of usage.features) {
        if (pathish.test(f.feature) || pathish.test(f.displayName))
          refuse(`usage feature "${f.feature}" contains a filesystem path`);
        // Every published feature key must be allowlist-clean: a user-authored
        // skill/workflow/command/mcp/agent name that isn't on the known-safe list
        // could embed a private client/project name. publicFeatureKey is
        // idempotent on clean keys, so any inequality means a name slipped through.
        if (publicFeatureKey(f.feature) !== f.feature)
          refuse(
            `usage feature "${f.feature}" is not allowlist-clean — possible private name leak`
          );
      }
      // Routines: every step token must be allowlist-clean (same rule as feature
      // keys — a routine could otherwise carry a private skill/workflow/command
      // name), and the generated scaffold text must contain no filesystem path.
      if (!Array.isArray(usage.routines)) {
        refuse("usage rollup malformed — routines is not an array");
      } else {
        for (const r of usage.routines) {
          for (const step of r.steps) {
            if (publicFeatureKey(step) !== step)
              refuse(`routine step "${step}" is not allowlist-clean`);
          }
          if (pathish.test(r.scaffold))
            refuse("routine scaffold contains a filesystem path");
        }
      }
    }
  }

  // 9) Freshness block. Two separate failures are checked here, and the FIRST is
  //    a fail-closed publish gate rather than a leak check: an artifact without
  //    per-section ages cannot be read honestly (the reader has nothing to show
  //    but the build time, which is the defect this block exists to remove), so
  //    it must not be publishable at all.
  const freshness = snapshot.freshness;
  if (!freshness || typeof freshness !== "object") {
    refuse("freshness block missing from snapshot (fail-closed)");
  } else {
    for (const required of ["repos", "activity", "usage", "context"]) {
      if (!freshness[required])
        refuse(`freshness section "${required}" missing`);
    }
    // Owner-only sections must not appear even as an empty shell: their mere
    // presence would disclose that private todos/sessions exist and when they
    // were last touched.
    for (const ownerOnly of ["todos", "decisions", "sessions", "sessionBoard", "roadmap", "strategy", "tokens"]) {
      if (freshness[ownerOnly])
        refuse(`freshness leaked owner-only section "${ownerOnly}"`);
    }
  }
  // Owner-only top-level sections must be absent from the public artifact
  // outright — including the refused-card list, which names files in a
  // private todo tree.
  for (const ownerOnly of ["todos", "decisions", "decisionSkips", "sessions", "sessionBoard", "roadmap", "strategy", "tokens"]) {
    if (ownerOnly in (snapshot as unknown as Record<string, unknown>))
      refuse(`owner-only section "${ownerOnly}" present in public snapshot`);
  }
  {
    for (const [name, f] of Object.entries(freshness)) {
      if (f.builtAt !== snapshot.generatedAt)
        refuse(
          `freshness section "${name}" builtAt disagrees with snapshot generatedAt`
        );
      // Collector notes quote what they were reading; the sanitizer strips paths
      // and check 3 greps the whole document, but assert per-field so a failure
      // names the section instead of the whole file.
      if (f.note && pathish.test(f.note))
        refuse(`freshness note for "${name}" contains a filesystem path`);
    }
  }

  // 10) No title or file path of a private record. The store holds a path and
  //     a title in todos (roadmap items are files the scan reads as todos rows)
  //     and in decisions, and a path in decision_skips. They are read from the
  //     store the build read, never from a file. A title, trimmed, of 12
  //     characters or more (as check 7) and a non-empty path are refused when
  //     the artifact's text holds them in their JSON form. A title that is, in
  //     lower case, a published card's name, slug or repoName, or that a
  //     published commit title or last commit message holds, is skipped: that
  //     text is the public repository's own. A null or empty value, a shorter
  //     title, an empty table and a table the store lacks add nothing.
  {
    const inJson = (value: string): boolean => json.includes(JSON.stringify(value).slice(1, -1));
    const publicIdentifiers = new Set(
      snapshot.repos
        .flatMap((r) => [r.name, r.slug, r.repoName])
        .filter((v): v is string => !!v)
        .map((v) => v.toLowerCase())
    );
    const publicTexts = [
      ...snapshot.activity.filter((e) => e.type === "commit").map((e) => e.title),
      ...snapshot.repos.map((r) => r.lastCommitMsg),
    ].filter((v): v is string => !!v);
    const columnsOf = (table: string): Set<string> =>
      new Set(
        (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name)
      );
    for (const table of ["todos", "decisions", "decision_skips"]) {
      const columns = columnsOf(table);
      if (!columns.has("id")) continue;
      const wanted = ["title", "path"].filter((c) => columns.has(c));
      if (wanted.length === 0) continue;
      const rows = db.prepare(`SELECT id, ${wanted.join(", ")} FROM ${table}`).all() as {
        id: string;
        title?: string | null;
        path?: string | null;
      }[];
      for (const row of rows) {
        const title = (row.title ?? "").trim();
        if (
          title.length >= 12 &&
          !publicIdentifiers.has(title.toLowerCase()) &&
          !publicTexts.some((t) => t.includes(title)) &&
          inJson(title)
        )
          refuse(`private title "${title}" present (${table} ${row.id})`, "title");
        const file = (row.path ?? "").trim();
        if (file !== "" && inJson(file))
          refuse(`record file path "${file}" present (${table} ${row.id})`, "record-path");
      }
    }
  }

  return violations;
}

/**
 * Build the public snapshot from `source`, gate it, and write it to `file` only
 * when nothing is refused. The generator stops (throws) on a repository name
 * the shared rule cannot read (namePattern in lib/snapshot): that is one
 * refusal, and nothing is written. Closes nothing.
 */
function buildTo(source: BuildSource, file: string): BuildResult<Snapshot> {
  let snapshot: Snapshot;
  try {
    snapshot = generatePublicSnapshot({ db: source.db, config: source.config });
  } catch (e) {
    return { refusals: [{ kind: "other", line: e instanceof Error ? e.message : String(e) }], snapshot: null };
  }
  const refusals = gate(snapshot, source);
  if (refusals.length === 0) fs.writeFileSync(file, JSON.stringify(snapshot, null, 2));
  return { refusals, snapshot };
}

/**
 * Prove the gate first, then build the real artifact. The build and the gate
 * write a clean synthetic store and refuse one with planted private values,
 * naming each, before the real store is opened; if either goes otherwise, the
 * build stops. Aborts (non-zero exit, no file written) if any check fails.
 */
function main() {
  const control = controlInput();
  const planted = plantedInput();
  let check: ReturnType<typeof runPlantedRowCheck<Snapshot>>;
  try {
    check = runPlantedRowCheck(buildTo, control, planted);
  } finally {
    control.db.close();
    planted.db.close();
  }
  for (const line of check.lines) console.log(line);
  if (!check.ok) {
    console.error("atlas: planted-row check failed");
    for (const r of check.control) console.error(`  - control: [${r.kind}] ${r.line}`);
    for (const r of check.planted) console.error(`  - planted: [${r.kind}] ${r.line}`);
    process.exit(1);
  }

  let db: ReturnType<typeof getReadDb>;
  try {
    db = getReadDb();
  } catch (e) {
    console.error("atlas: SNAPSHOT ABORTED — sanitization failed:");
    console.error(`  - ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
  let result: BuildResult<Snapshot>;
  try {
    result = buildTo({ db, config: loadConfig(), home: os.homedir() }, snapshotPath());
  } finally {
    db.close();
  }

  if (result.refusals.length > 0 || result.snapshot === null) {
    console.error("atlas: SNAPSHOT ABORTED — sanitization failed:");
    for (const v of result.refusals) console.error(`  - ${v.line}`);
    process.exit(1);
  }

  const snapshot = result.snapshot;
  const usageFresh = snapshot.freshness?.usage;
  console.log(
    `atlas: public snapshot written (${snapshot.repos.length} public repos, ${snapshot.activity.length} events, ${Object.keys(snapshot.summaries).length} summaries, ${snapshot.contextCards.length} public context cards). Sanitization checks passed.`
  );
  // Print the age of what was just published. A build that silently republishes
  // week-old mining output should say so at the moment it happens, not only on
  // the page nobody reloads.
  console.log(
    `atlas: usage data collected ${usageFresh?.collectedAt ?? "never"}, newest event ${usageFresh?.dataAt ?? "none"} (status: ${usageFresh?.status ?? "unknown"})`
  );
}

main();
