import { deleteBranch } from "./branch-delete.ts";
import {
  deleteRemoteBranch,
  type GitRunner,
  type WorktreeEntry,
} from "./git.ts";
import { changedSinceListed, removeWorktree } from "./sweep-gates.ts";
import type { SweepAction } from "./types.ts";

/** A worktree the sweep has decided to delete. */
export interface Doomed {
  /** As listed: `entry.head` is the one commit that was judged. */
  entry: WorktreeEntry;
  branch: string;
  /** How the merge was proven, or why --force was needed. */
  detail: string;
}

export interface DeleteOptions {
  force: boolean;
  deleteRemote: boolean;
}

/** The part of a row that says how a deletion went. */
type Outcome = Pick<SweepAction, "kind" | "detail">;

const failed = (detail: string) => ({ kind: "FAILED" as const, detail });

/**
 * Delete the worktree, then its branch, then, when asked, the remote branch.
 * The local steps hold to the commit that was judged, so work that arrives after
 * the judgement is kept, with or without `--force`.
 */
export async function deleteJudged(
  g: GitRunner,
  repoPath: string,
  doomed: Doomed,
  { force, deleteRemote }: DeleteOptions,
): Promise<Outcome> {
  const { entry, branch, detail } = doomed;
  const changed = await changedSinceListed(g, repoPath, entry);
  if (changed !== undefined) {
    return { kind: "SKIP_MOVED", detail: `${changed}; nothing was removed` };
  }

  const removalError = await removeWorktree(g, repoPath, entry, force);
  if (removalError !== undefined) return failed(removalError);

  const branchError = await deleteBranch(g, repoPath, branch, entry.head);
  if (branchError !== undefined) {
    return failed(`worktree removed; ${branchError}`);
  }

  if (!deleteRemote) return { kind: "SKIPPED_REMOTE", detail };
  if (await deleteRemoteBranch(g, repoPath, "origin", branch)) {
    return { kind: "REMOVED", detail };
  }
  return failed("local cleanup done but origin/<branch> delete failed");
}
