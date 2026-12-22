import type { GitRunner } from "./git.ts";
import { type ManifestPaths, resolveRepositoryPath } from "./manifest-paths.ts";
import { pathExists } from "./runtime.ts";
import type { RepositoryEntry } from "./types.ts";

// A `local` entry may be a linked worktree of a repository that is swept. Its
// git directory identifies it however either path is written.

async function gitDir(g: GitRunner, path: string): Promise<string | undefined> {
  if (!(await pathExists(path))) return undefined;
  const result = await g.run(["rev-parse", "--absolute-git-dir"], path);
  return result.code === 0 && result.stdout ? result.stdout : undefined;
}

/** localGitDirs finds the git directory of every registered local checkout. */
export async function localGitDirs(
  g: GitRunner,
  registered: RepositoryEntry[],
  paths: ManifestPaths,
): Promise<Set<string>> {
  const found = new Set<string>();
  for (const entry of registered) {
    if (!entry.local) continue;
    const dir = await gitDir(g, resolveRepositoryPath(entry, paths));
    if (dir !== undefined) found.add(dir);
  }
  return found;
}

/** isLocalEntry reports whether a worktree is a registered local checkout. */
export async function isLocalEntry(
  g: GitRunner,
  worktree: string,
  localDirs: Set<string>,
): Promise<boolean> {
  if (localDirs.size === 0) return false;
  const dir = await gitDir(g, worktree);
  return dir !== undefined && localDirs.has(dir);
}
