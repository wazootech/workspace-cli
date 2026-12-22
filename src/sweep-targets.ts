import { join } from "@std/path";
import {
  defaultBranch,
  type GitRunner,
  type WorktreeEntry,
  worktreeList,
} from "./git.ts";
import {
  REJECTED_GIT_DIR,
  resolvesGitDir,
  isOrdinaryGitDir,
} from "./git-dir.ts";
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
  const targets = repositories
    .filter((repository) => !repository.local)
    .map((repository) => ({
      name: repository.name,
      path: resolveRepositoryPath(repository, paths),
    }));
  if (includeRoot) targets.unshift({ name: ROOT_LABEL, path: paths.root });
  return targets;
}

interface SweepSkip {
  kind: "SKIP_UNREADABLE" | "SKIP_NO_DEFAULT";
  detail: string;
}

/** What a sweep needs to know about one checkout before judging worktrees. */
export interface LinkedWorktrees {
  defaultBranch: string;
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
): Promise<LinkedWorktrees | SweepSkip | undefined> {
  const gitDir = join(repoPath, ".git");
  if (!(await pathExists(gitDir))) return undefined;
  // A broken checkout stays in the report, with no default branch to sweep
  // against and none of the enclosing repository's worktrees.
  if (!(await isOrdinaryGitDir(gitDir)) && !(await resolvesGitDir(g, repoPath)))
    return { kind: "SKIP_UNREADABLE", detail: REJECTED_GIT_DIR };
  const [name, worktrees] = await Promise.all([
    defaultBranch(g, repoPath),
    worktreeList(g, repoPath),
  ]);
  if (!name) return { kind: "SKIP_NO_DEFAULT", detail: "no origin/HEAD" };
  // The first entry is the main worktree, the canonical checkout itself.
  return { defaultBranch: name, candidates: worktrees.slice(1) };
}
