import { join } from "@std/path";
import type { AheadBehind, GitRunner } from "./git.ts";
import { hasDefaultBranchWorktree } from "./git.ts";
import { checkoutStatus } from "./git-status.ts";
import { checkoutDefaultBranch } from "./origin-head.ts";
import { pathExists } from "./runtime.ts";

/**
 * Structured result of inspecting a single repository on disk.
 * Callers consume this and add their own logic (classification,
 * action planning, staleness checking).
 */
export interface RepoInspection {
  exists: boolean;
  isGit: boolean;
  branch?: string;
  defaultBranch?: string;
  /** Upstream and distance as `git status` reported them. */
  upstream?: string;
  aheadBehind?: AheadBehind;
  dirty: boolean;
  /** Set when `git status` failed, so branch and cleanliness are unknown. */
  statusError?: string;
  defaultBranchCheckedOutInWorktree: boolean;
}

/**
 * Inspection options. `ignoreUntracked` is used for the workspace root,
 * where untracked `repos/` and `worktrees/` directories are the expected
 * workspace contents rather than a signal of user work.
 */
export interface InspectOptions {
  ignoreUntracked?: boolean;
}

/**
 * Inspect a repository at the given path. Returns a structured result
 * with the common git state that multiple callers need. Does not
 * classify state or plan actions — callers add that logic.
 */
export async function inspectRepo(
  g: GitRunner,
  repoPath: string,
  opts: InspectOptions = {},
): Promise<RepoInspection> {
  if (!(await pathExists(repoPath))) {
    return {
      exists: false,
      isGit: false,
      dirty: false,
      defaultBranchCheckedOutInWorktree: false,
    };
  }
  if (!(await pathExists(join(repoPath, ".git")))) {
    return {
      exists: true,
      isGit: false,
      dirty: false,
      defaultBranchCheckedOutInWorktree: false,
    };
  }

  const statusRead = checkoutStatus(g, repoPath, opts);
  const [status, defaultBranchName] = await Promise.all([
    statusRead,
    checkoutDefaultBranch(g, repoPath, statusRead),
  ]);
  const defaultBranchCheckedOutInWorktree =
    defaultBranchName !== undefined &&
    status.branch !== defaultBranchName &&
    (await hasDefaultBranchWorktree(g, repoPath, defaultBranchName));

  return {
    exists: true,
    isGit: true,
    branch: status.branch,
    defaultBranch: defaultBranchName,
    upstream: status.upstream,
    aheadBehind: status.aheadBehind,
    dirty: status.dirty,
    statusError: status.error,
    defaultBranchCheckedOutInWorktree,
  };
}
