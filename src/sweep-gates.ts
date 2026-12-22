import { join } from "@std/path";
import { type GitRunner, type WorktreeEntry, worktreeList } from "./git.ts";
import { purgeDirectory } from "./purge.ts";
import { pathExists } from "./runtime.ts";

// The steps of a sweep that decide whether anything may be deleted. Both delete
// only on positive evidence: whatever cannot be established keeps the worktree.

/**
 * Whether a worktree holds work that exists only there. Throws when git cannot
 * tell, because an unreadable tree is not a clean one.
 */
export async function hasUncommittedWork(
  g: GitRunner,
  cwd: string,
): Promise<boolean> {
  const result = await g.run(
    [
      "status",
      "--porcelain",
      // Spelled out so that no configuration can hide a new file.
      "--untracked-files=normal",
      "--ignore-submodules=none",
    ],
    cwd,
  );
  // A directory git cannot open may hold anything, yet status still exits 0.
  const unread = result.stderr.includes("could not open directory");
  if (result.code !== 0 || unread) {
    throw new Error(result.stderr || `git status exited ${result.code}`);
  }
  return result.stdout.length > 0;
}

/** Why a worktree is left alone before any merge proof is looked for. */
export interface Hold {
  kind:
    | "SKIP_LOCKED"
    | "SKIP_DIRTY"
    | "SKIP_UNREADABLE"
    | "SKIP_NESTED_REPO"
    | "SKIP_OUTSIDE_LINK";
  detail: string;
}

const unreadable = (reason: string): Hold => ({
  kind: "SKIP_UNREADABLE",
  detail: `cannot tell whether it is clean: ${reason}`,
});

/**
 * What holds a worktree back, if anything. A lock is its owner saying "keep
 * this", so `--force` does not override it.
 */
export async function worktreeHold(
  g: GitRunner,
  entry: WorktreeEntry,
  force: boolean,
): Promise<Hold | undefined> {
  if (entry.locked) {
    const detail = "locked; run `git worktree unlock` first";
    return { kind: "SKIP_LOCKED", detail };
  }
  // Without its own .git, status can silently report an enclosing repository.
  if (!(await pathExists(join(entry.path, ".git")))) {
    return unreadable(
      (await pathExists(entry.path))
        ? "worktree .git entry is missing or inaccessible"
        : "directory is missing (see `git worktree prune`)",
    );
  }
  if (force) return undefined;
  try {
    if (!(await hasUncommittedWork(g, entry.path))) return undefined;
    return { kind: "SKIP_DIRTY", detail: "uncommitted or untracked changes" };
  } catch (error) {
    return unreadable(error instanceof Error ? error.message : String(error));
  }
}

/**
 * Why a worktree is no longer the one that was judged, if it is not. Read again
 * just before removal: a commit made meanwhile would go with the branch, or with
 * the directory when the worktree has detached.
 */
export async function changedSinceListed(
  g: GitRunner,
  repoPath: string,
  entry: WorktreeEntry,
): Promise<string | undefined> {
  const listed = await worktreeList(g, repoPath);
  const now = listed.find((other) => other.path === entry.path);
  if (!now) return "cannot read the worktree again";
  if (now.branch !== entry.branch) {
    return `the worktree no longer has ${entry.branch} checked out`;
  }
  if (now.head === entry.head) return undefined;
  const [from, to] = [entry.head, now.head].map((head) => head.slice(0, 7));
  return `the branch moved from ${from} to ${to} during the sweep`;
}

/**
 * Remove a worktree, returning why when it could not be removed.
 *
 * Git drops a worktree's registration only once it has started deleting it. So a
 * worktree still registered after a failure is one git refused to remove, and it
 * is left alone. An unregistered one is a half-finished delete, such as Windows'
 * "Filename too long", which a directory purge completes.
 */
export async function removeWorktree(
  g: GitRunner,
  repoPath: string,
  entry: WorktreeEntry,
  force: boolean,
): Promise<string | undefined> {
  const flags = force ? ["--force"] : [];
  const result = await g.run(
    // Git checks again at removal time. Include files created since the first check.
    [
      "-c",
      "status.showUntrackedFiles=normal",
      "worktree",
      "remove",
      ...flags,
      entry.path,
    ],
    repoPath,
  );
  if (result.code === 0) return undefined;
  const reason = result.stderr || "worktree remove failed";
  // A readable list always holds the main worktree, so empty proves nothing.
  const listed = await worktreeList(g, repoPath);
  const refused = listed.some((other) => other.path === entry.path);
  if (listed.length === 0 || refused) return reason;
  return (await purgeDirectory(entry.path)) === undefined ? reason : undefined;
}
