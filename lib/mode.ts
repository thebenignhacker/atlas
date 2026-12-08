/**
 * Atlas runs in one of two data modes, selected by the ATLAS_MODE env var:
 *
 *  - "local": reads the local SQLite database. Full data, used by `npm run dev`
 *    on the machine the store lives on, which sets ATLAS_MODE=local explicitly.
 *  - "public" (DEFAULT): reads the sanitized `public-snapshot.json`. No SQLite,
 *    no todos, no private data. The deployed public site, and the fallback for
 *    every other value of ATLAS_MODE, unset included; see atlasMode() for why.
 *
 * The public mode reads a prebuilt JSON snapshot because a serverless host's
 * filesystem is read-only and holds no SQLite database.
 * Keep this module dependency-free so any layer can ask the env mode without
 * pulling in the DB or next/headers.
 */
export type AtlasMode = "local" | "public";

/** The data mode a query reads. The same two values as AtlasMode. */
export type ResolvedMode = "local" | "public";

/**
 * Resolve the env mode, defaulting to the LEAST privileged option.
 *
 * Only the exact value "local" selects the local store. Every other value
 * (unset, misspelled, or a name that no longer names a mode) yields the
 * sanitized snapshot, so a misconfigured deployment fails in the safe
 * direction instead of trying to open the SQLite database. Local development
 * opts IN explicitly: see the `dev` script in package.json, which sets
 * ATLAS_MODE=local.
 */
export function atlasMode(): AtlasMode {
  return process.env.ATLAS_MODE === "local" ? "local" : "public";
}

/** Public demo: sanitized snapshot, no private data. */
export function isPublicMode(): boolean {
  return atlasMode() === "public";
}

/** Any deployed mode reads a JSON snapshot instead of the SQLite DB. */
export function isSnapshotMode(): boolean {
  return atlasMode() !== "local";
}
