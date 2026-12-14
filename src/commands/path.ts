import { basename, join, relative } from "@std/path";
import { pathExists } from "@/runtime.ts";
import {
  type ManifestPaths,
  manifestPaths,
  resolveRepositoryPath,
} from "@/manifest.ts";
import { type CliOptions, scopeManifest, flattenResolved } from "@/shared.ts";
import type { WorkspaceManifest, ResolvedWorkspace } from "@/types.ts";
import { walkDirectoryTree } from "@/walk.ts";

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

async function searchWorkspace(
  query: string,
  root: string,
  displayRoot: string,
): Promise<PathResult[]> {
  const entries = await walkDirectoryTree(root, {
    maxDepth: 2,
    includeFiles: false,
    skipUnreadable: true,
    skip: [/[\\/]\.git$/, /[\\/]node_modules$/],
  });
  return entries
    .filter((entry) => entry.path !== root && score(entry.name, query) >= 0)
    .map((entry) => toResult(entry.path, displayRoot));
}

function searchRoot(
  tree: ResolvedWorkspace,
  paths: ManifestPaths,
  name?: string,
) {
  if (name === undefined) return paths.root;
  // The resolver indexes all descendants by their unique workspace names.
  const child = tree.children?.get(name);
  const checkout = tree.workspaceEntries?.find((entry) => entry.name === name);
  if (!child || !checkout?.resolvedPath) return undefined;
  return manifestPaths(child, join(checkout.resolvedPath, "workspace.json"))
    .root;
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
  tree: ResolvedWorkspace,
  paths: ManifestPaths,
): Promise<number> {
  const query = opts.positional[0];
  if (!query) {
    console.error("Usage: wspace path <query> [--json] [--workspace <name>]");
    return 2;
  }

  const root = searchRoot(tree, paths, opts.workspace);
  if (!root) {
    console.error(`Workspace "${opts.workspace}" not found`);
    return 1;
  }
  const manifest = scopeManifest(opts, flattenResolved(tree, tree.root));
  const declared = await declaredCheckouts(query, manifest, paths);
  const declaredPaths = new Set(declared.map((r) => r.path));
  const others = (await searchWorkspace(query, root, paths.root)).filter(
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
