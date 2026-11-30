import { join } from "@std/path";
import {
  defaultBranch,
  type GitRunner,
  type WorktreeEntry,
  worktreeList,
} from "./git.ts";
import { type ManifestPaths, resolveRepositoryPath } from "./manifest-paths.ts";
import { pathExists } from "./runtime.ts";
import { type RepositoryEntry, ROOT_LABEL } from "./types.ts";

/** A checkout a sweep visits. */
export interface SweepTarget {
  name: string;
  path: string;
}

/**
 * Every checkout to sweep, in report order. The workspace root carries the
 * manifest's own worktrees, which are not reachable through any manifest entry,
 * so it is swept like any other repository.
 */
export function sweepTargets(
  repositories: RepositoryEntry[],
  paths: ManifestPaths,
  includeRoot: boolean,
): SweepTarget[] {
  const targets = repositories.map((repository) => ({
    name: repository.name,
    path: resolveRepositoryPath(repository, paths),
  }));
  if (includeRoot) targets.unshift({ name: ROOT_LABEL, path: paths.root });
  return targets;
}

/** What a sweep needs to know about one checkout before judging worktrees. */
export interface LinkedWorktrees {
  defaultBranch?: string;
  /** Linked worktrees only: the checkout itself is never a candidate. */
  candidates: WorktreeEntry[];
}

/**
 * Look up a checkout's linked worktrees, or undefined when the path is not a
 * checkout. The `.git` guard comes first: without it, `git worktree list` in a
 * non-repository directory (e.g. repos/worktrees/) silently walks up and reports
 * an ancestor repository's worktrees.
 */
export async function linkedWorktrees(
  g: GitRunner,
  repoPath: string,
): Promise<LinkedWorktrees | undefined> {
  if (!(await pathExists(join(repoPath, ".git")))) return undefined;
  const [name, worktrees] = await Promise.all([
    defaultBranch(g, repoPath),
    worktreeList(g, repoPath),
  ]);
  // Git lengthens the name to `remotes/origin/main` when another ref is called
  // `origin/main`; taken as is, the default branch would not be recognised.
  const bare = name?.replace(/^(?:refs\/)?remotes\/origin\//, "");
  // The first entry is the main worktree, the canonical checkout itself.
  return { defaultBranch: bare, candidates: worktrees.slice(1) };
}
