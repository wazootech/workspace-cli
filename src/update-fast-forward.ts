import { fastForwardMerge, fetch, type GitRunner, revListAb } from "./git.ts";
import type { UpdateAction } from "./types.ts";

/** Apply an update after the checkout passes the local checks. */
export async function fastForwardDefaultBranch(
  g: GitRunner,
  name: string,
  repoPath: string,
  defaultBranchName: string,
): Promise<UpdateAction> {
  if (!(await fetch(g, repoPath))) {
    return { kind: "FETCH_FAILED", name };
  }

  const upstream = `origin/${defaultBranchName}`;
  // Git reads `origin/<default>` as a tag or local branch of that name first.
  // Counting and merging both use the full name, so they agree.
  const ref = `refs/remotes/${upstream}`;
  const ab = await revListAb(g, repoPath, ref);
  if (!ab) {
    return {
      kind: "SKIP_NO_DEFAULT",
      name,
      detail: "upstream tracking ref missing",
    };
  }
  if (ab.ahead > 0) {
    return {
      kind: "SKIP_AHEAD",
      name,
      detail: `${ab.ahead} ahead, ${ab.behind} behind`,
    };
  }
  if (ab.behind === 0) {
    return {
      kind: "CURRENT",
      name,
      detail: upstream,
    };
  }

  const ok = await fastForwardMerge(g, repoPath, ref);
  return ok
    ? { kind: "FAST_FORWARD", name, commits: ab.behind }
    : {
        kind: "FAST_FORWARD_FAILED",
        name,
        detail: upstream,
      };
}
