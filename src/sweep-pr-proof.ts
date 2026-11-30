import type { GitRunner } from "./git.ts";
import { treeHash } from "./git.ts";

// The remote proof tier: ask GitHub whether the branch's PR was merged.

/** What the remote (`gh`) proof tier needs beyond the local ladder. */
export interface RemoteProofOptions {
  /** A `gh` runner. When omitted the sweep is offline-only. */
  gh: GitRunner;
  /** The default branch a PR must have been merged into. */
  baseBranch: string;
  /** Fetch a PR head that is missing locally. Off for `--dry-run`. */
  fetchMissing: boolean;
}

/** The local branch a PR is matched against. */
export interface BranchTip {
  branch: string;
  tip: string;
  /** Also accept a PR head with this tree. Omit to accept only the same SHA. */
  tree?: string;
}

interface PullRequest {
  number: number;
  headRefOid: string;
}

/** Parse `gh pr list --json number,headRefOid`, dropping malformed rows. */
function parsePullRequests(stdout: string): PullRequest[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const rows: PullRequest[] = [];
  for (const item of parsed as unknown[]) {
    const row = item as Partial<PullRequest> | null;
    if (typeof row?.number === "number" && typeof row.headRefOid === "string") {
      rows.push({ number: row.number, headRefOid: row.headRefOid });
    }
  }
  return rows;
}

/** The tree of a PR head, fetching `refs/pull/<n>/head` once if it is absent. */
async function pullRequestTree(
  g: GitRunner,
  cwd: string,
  pr: PullRequest,
  fetchMissing: boolean,
): Promise<string | undefined> {
  const tree = await treeHash(g, cwd, pr.headRefOid);
  if (tree !== undefined || !fetchMissing) return tree;
  await g.run(["fetch", "origin", `refs/pull/${pr.number}/head`], cwd);
  return await treeHash(g, cwd, pr.headRefOid);
}

/** The merged PR that proves a branch. */
export interface PullRequestProof {
  detail: string;
  /** The commit the PR merged. */
  head: string;
}

/**
 * Describe the merged PR into the default branch whose head is the branch tip
 * (same SHA) or, when a tree is given, whose head tree equals it. A tip that has
 * moved past the PR head with new content matches neither, so post-merge work is
 * never swept. Any `gh` failure (not installed, not authenticated, offline)
 * yields no proof, which leaves the ladder's offline result unchanged.
 */
export async function provePullRequestMerged(
  g: GitRunner,
  cwd: string,
  { branch, tip, tree }: BranchTip,
  { gh, baseBranch, fetchMissing }: RemoteProofOptions,
): Promise<PullRequestProof | undefined> {
  let listed;
  try {
    listed = await gh.run(
      [
        "pr",
        "list",
        "--head",
        branch,
        "--base",
        baseBranch,
        "--state",
        "merged",
        "--json",
        "number,headRefOid",
        "--limit",
        "30",
      ],
      cwd,
    );
  } catch {
    return undefined;
  }
  if (listed.code !== 0) return undefined;

  for (const pr of parsePullRequests(listed.stdout)) {
    const head = pr.headRefOid;
    if (head === tip) {
      return { detail: `PR #${pr.number} merged, tip == PR head`, head };
    }
    if (tree === undefined) continue;
    if ((await pullRequestTree(g, cwd, pr, fetchMissing)) === tree) {
      const detail = `PR #${pr.number} merged, tip tree == PR head`;
      return { detail, head };
    }
  }
  return undefined;
}
