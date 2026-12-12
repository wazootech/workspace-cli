import { basename, join, relative } from "@std/path";
import { pathExists, walkDirectoryTree } from "@/runtime.ts";
import { type ManifestPaths, resolveRepositoryPath } from "@/manifest.ts";
import type { CliOptions } from "@/shared.ts";
import type { WorkspaceManifest } from "@/types.ts";

export interface PathResult {
  /** Display name — the directory basename. */
  name: string;
  /** Absolute path on disk. */
  path: string;
  /** Relative path from workspace root (human-friendly). */
  rel: string;
}

/**
 * Score a name against a query. Higher = better match.
 * -1 = no match, 0 = substring, 1 = case-insensitive exact, 2 = exact.
 */
export function score(name: string, query: string): number {
  if (name === query) return 2;
  if (name.toLowerCase() === query.toLowerCase()) return 1;
  if (name.toLowerCase().includes(query.toLowerCase())) return 0;
  return -1;
}

function toResult(path: string, root: string): PathResult {
  return { name: basename(path), path, rel: relative(root, path) };
}

/**
 * Walk the workspace tree in a single pass, returning directories that
 * match the query.
 *
 * Depth rules (from workspace root):
 * - repos/children: depth 1 only (repo names)
 * - other top-level dirs: depth 1 (nested sub-workspaces)
 */
async function searchWorkspace(
  query: string,
  paths: ManifestPaths,
): Promise<PathResult[]> {
  const results: PathResult[] = [];
  const rootLen = paths.root.length;

  // Depth limits per top-level directory (relative to that dir, not root).
  // other: 1 (nested sub-workspace dirs).
  const depthLimit = new Map([["repos", 1]]);

  try {
    for (const entry of await walkDirectoryTree(paths.root, {
      maxDepth: 3,
      includeFiles: false,
      // Patterns see the whole path. Other dot directories stay listed,
      // because repositories such as `.github` are named that way.
      skip: [/[\\/]\.git$/, /[\\/]node_modules$/],
    })) {
      if (entry.path === paths.root) continue;
      if (!entry.isDirectory) continue;
      // Prune: skip entries deeper than their top-level dir allows.
      // Depth is from root; subtract 1 for the top-level dir itself.
      // +1 also skips the path separator (manifestPaths normalizes without trailing sep).
      const rel = entry.path.slice(rootLen + 1);
      const segments = rel.split(/[\\/]/);
      if (segments.length > 1) {
        const topDir = segments[0];
        const limit = depthLimit.get(topDir) ?? 1;
        const depthFromDir = segments.length - 1;
        if (depthFromDir > limit) continue;
      }
      if (score(entry.name, query) >= 0) {
        results.push(toResult(entry.path, paths.root));
      }
    }
  } catch {
    // Root doesn't exist or permission error.
  }

  return results;
}

/**
 * Sort results: exact matches first, then case-insensitive, then substring.
 * Within each tier, sort alphabetically.
 */
function sortResults(results: PathResult[], query: string): PathResult[] {
  return [...results].sort((a, b) => {
    const sa = score(a.name, query);
    const sb = score(b.name, query);
    if (sb !== sa) return sb - sa; // higher score first
    return a.rel.localeCompare(b.rel);
  });
}

/**
 * The checkouts named exactly `query` that the manifest declares, in the root
 * workspace or any sub-workspace. They come from the resolved manifest because
 * the walk does not reach a sub-workspace's repositories. A declared path with
 * no `.git` is not a checkout, so a missing clone or an empty placeholder
 * never wins over another match.
 */
async function declaredCheckouts(
  query: string,
  manifest: WorkspaceManifest,
  paths: ManifestPaths,
): Promise<PathResult[]> {
  const found: PathResult[] = [];
  for (const repo of manifest.repositories) {
    if (repo.name !== query) continue;
    const path = resolveRepositoryPath(repo, paths);
    if (await pathExists(join(path, ".git"))) {
      found.push(toResult(path, paths.root));
    }
  }
  return sortResults(found, query);
}

export async function run(
  opts: CliOptions,
  manifest: WorkspaceManifest,
  paths: ManifestPaths,
): Promise<number> {
  const query = opts.positional[0];
  if (!query) {
    console.error("Usage: wspace path <query> [--json]");
    return 2;
  }

  const declared = await declaredCheckouts(query, manifest, paths);
  const declaredPaths = new Set(declared.map((r) => r.path));
  const others = (await searchWorkspace(query, paths)).filter(
    (r) => !declaredPaths.has(r.path),
  );
  // Declared checkouts lead, so `--json`'s first row is also the plain answer.
  const results = [...declared, ...sortResults(others, query)];

  if (results.length === 0) {
    console.error(`No match for "${query}"`);
    return 1;
  }

  // A single declared checkout answers the query whatever else matches it.
  if (!opts.json && declared.length !== 1 && results.length > 1) {
    // Ambiguous — print candidates on stderr, empty stdout.
    console.error(`Multiple matches for "${query}":`);
    for (const r of results.slice(0, 15)) {
      console.error(`  ${r.rel}`);
    }
    if (results.length > 15) {
      console.error(
        `  ... and ${results.length - 15} more (use --json for the full list)`,
      );
    }
    return 1;
  }

  // --json lists every match; plain output prints the one answer.
  console.log(opts.json ? JSON.stringify(results, null, 2) : results[0].path);
  return 0;
}
