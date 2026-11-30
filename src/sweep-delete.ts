import { deleteBranch, deleteRemoteBranch } from "./branch-delete.ts";
import type { GitRunner, WorktreeEntry } from "./git.ts";
import { changedSinceListed, removeWorktree } from "./sweep-gates.ts";
import type { SweepAction } from "./types.ts";

/** A worktree the sweep has decided to delete. */
export interface Doomed {
  /** As listed: `entry.head` is the one commit that was judged. */
  entry: WorktreeEntry;
  branch: string;
  /** How the merge was proven, or why --force was needed. */
  detail: string;
  /** The head of the merged PR that proved it, when GitHub did. */
  mergedHead?: string;
}

export interface DeleteOptions {
  force: boolean;
  deleteRemote: boolean;
}

/** The part of a row that says how a deletion went. */
type Outcome = Pick<SweepAction, "kind" | "detail">;

const failed = (detail: string) => ({ kind: "FAILED" as const, detail });

async function deleteFromOrigin(
  g: GitRunner,
  repoPath: string,
  { entry, branch, detail, mergedHead }: Doomed,
) {
  const proven = [entry.head, ...(mergedHead ? [mergedHead] : [])];
  const result = await deleteRemoteBranch(
    g,
    repoPath,
    "origin",
    branch,
    proven,
  );
  const done = "worktree and branch removed";
  switch (result.kind) {
    case "DELETED":
      return { kind: "REMOVED" as const, detail };
    case "ABSENT": {
      const gone = `${detail}; origin/${branch} was already gone`;
      return { kind: "REMOVED" as const, detail: gone };
    }
    case "UNPROVEN": {
      const at = result.at.slice(0, 7);
      return {
        kind: "SKIP_REMOTE_UNPROVEN" as const,
        detail: `${done}; origin/${branch} is kept: it is at ${at}, which the sweep did not judge`,
      };
    }
    case "FAILED":
      return failed(
        `${done}, but origin/${branch} delete failed: ${result.reason}`,
      );
  }
}

/**
 * Delete the worktree, then its branch, then, when asked, the remote branch.
 * Every step holds to the commit that was judged, so work that arrives after the
 * judgement is kept, with or without `--force`.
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
  return await deleteFromOrigin(g, repoPath, doomed);
}
