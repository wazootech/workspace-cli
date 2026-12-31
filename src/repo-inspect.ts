import { join } from "@std/path";
import type { AheadBehind, GitRunner } from "./git.ts";
import { hasDefaultBranchWorktree } from "./git.ts";
import { REJECTED_GIT_DIR, skipsGitDir } from "./git-dir.ts";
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
  /** Full origin ref when no local ref can share its short name. */
  unambiguousOriginRef?: string;
  /** Upstream and distance as `git status` reported them. */
  upstream?: string;
  aheadBehind?: AheadBehind;
  dirty: boolean;
  /** Set when git cannot read the checkout: branch and cleanliness unknown. */
  statusError?: string;
  defaultBranchCheckedOutInWorktree: boolean;
}

/**
 * Inspection options. `ignoreUntracked` is used for the workspace root,
 * where untracked `repos/` and `worktrees/` directories are the expected
 * workspace contents rather than a signal of user work.
 */
export interface InspectOptions {
  local?: boolean;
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
  // Still a checkout, so it is reported, but as one git cannot read.
  if (await skipsGitDir(g, repoPath)) {
    return {
      exists: true,
      isGit: true,
      dirty: false,
      statusError: REJECTED_GIT_DIR,
      defaultBranchCheckedOutInWorktree: false,
    };
  }

  const statusRead = checkoutStatus(g, repoPath, opts);
  const [status, defaultBranch] = await Promise.all([
    statusRead,
    opts.local ? undefined : checkoutDefaultBranch(g, repoPath, statusRead),
  ]);
  const defaultBranchName = defaultBranch?.name;
  const defaultBranchCheckedOutInWorktree =
    defaultBranchName !== undefined &&
    status.branch !== defaultBranchName &&
    (await hasDefaultBranchWorktree(g, repoPath, defaultBranchName));

  return {
    exists: true,
    isGit: true,
    branch: status.branch,
    defaultBranch: defaultBranchName,
    unambiguousOriginRef: defaultBranch?.unambiguous
      ? `refs/remotes/origin/${defaultBranchName}`
      : undefined,
    upstream: status.upstream,
    aheadBehind: status.aheadBehind,
    dirty: status.dirty,
    statusError: status.error,
    defaultBranchCheckedOutInWorktree,
  };
}
