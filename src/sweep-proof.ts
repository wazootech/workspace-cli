import type { GitRunner } from "./git.ts";
import { hasRef, revListCount, treeHash } from "./git.ts";
import {
  type BranchTip,
  provePullRequestMerged,
  type RemoteProofOptions,
} from "./sweep-pr-proof.ts";
import { branchHistory, changesFiles } from "./sweep-work.ts";

/** What was concluded about one branch. Only `MERGED` permits removal. */
export interface Verdict {
  kind: "MERGED" | "SKIP_NOT_MERGED" | "SKIP_NO_WORK";
  /** How the merge was proven, or what could not be established. */
  detail: string;
  /** The head of the merged PR, when GitHub proved the merge. */
  mergedHead?: string;
}

const noWork = (detail: string): Verdict => ({ kind: "SKIP_NO_WORK", detail });

/** A baseline ref as people write it, for the detail column. */
const shortName = (ref: string) =>
  ref.replace(/^refs\/(?:remotes|heads)\//, "");

/**
 * How local refs show that the baseline holds the branch: its tip is already
 * there (fast-forward or merge commit), or the content is (a rebase merge).
 * Content is compared by tree, which no diff setting or driver can hide.
 */
async function localProof(
  g: GitRunner,
  cwd: string,
  baseline: string,
  tip: string,
  contained: boolean,
): Promise<string | undefined> {
  if (contained) return `contained in ${shortName(baseline)}`;
  const baselineTree = await treeHash(g, cwd, baseline);
  const branchTree = await treeHash(g, cwd, tip);
  if (baselineTree !== undefined && baselineTree === branchTree) {
    return `trees identical (${baselineTree.slice(0, 7)})`;
  }
  return undefined;
}

/**
 * Prove that `branch` did work and that `baseline` holds it (see ADR-0006).
 * Only the commit `tip` is judged, so the verdict stays true of that commit
 * however the branch moves meanwhile.
 *
 * Merged is not enough: a new branch is contained in the default branch exactly
 * as a fast-forwarded one is. A local proof counts only when the reflog shows
 * that the branch wrote its tip, or, with no reflog to ask, when it has commits
 * of its own. Otherwise `gh` must report a merged PR from this branch: its head
 * is the tip or, for a squash merge, has the same tree. A branch that never
 * moved since it was created is kept whatever else holds.
 */
export async function proveMerged(
  g: GitRunner,
  cwd: string,
  baseline: string,
  { branch, tip }: Pick<BranchTip, "branch" | "tip">,
  remote?: RemoteProofOptions,
): Promise<Verdict> {
  // Fully qualified, so that a tag of the same name is never read instead.
  const history = await branchHistory(g, cwd, `refs/heads/${branch}`);
  if (!history) return noWork("cannot read the branch's reflog");
  if (history.unused) return noWork("not moved since the branch was created");

  const contained = (await revListCount(g, cwd, `${baseline}..${tip}`)) === 0;
  const local = await localProof(g, cwd, baseline, tip, contained);
  const own = history.wrote.has(tip) || (!history.recorded && !contained);

  let proof = own ? local : undefined;
  let mergedHead: string | undefined;
  let diagnostic = "";
  if (proof === undefined && remote) {
    // A tip in the baseline is one of its commits: only the same SHA counts.
    const tree = contained ? undefined : await treeHash(g, cwd, tip);
    const head = { branch, tip, tree };
    const result = await provePullRequestMerged(g, cwd, head, remote);
    if (result && "error" in result) {
      const message = result.error.trim().replace(/\s+/g, " ");
      diagnostic = ` (GitHub lookup failed: ${message})`;
    } else {
      proof = result?.detail;
      mergedHead = result?.head;
    }
  }
  if (proof === undefined) {
    if (local !== undefined) {
      return noWork(
        `${local}, but nothing shows this branch made its tip${diagnostic}`,
      );
    }
    const detail = `no merge proof against ${shortName(baseline)}${diagnostic}`;
    return { kind: "SKIP_NOT_MERGED", detail };
  }
  // Empty commits, or a merge of the default branch, match it trivially.
  if (!contained && !(await changesFiles(g, cwd, baseline, tip))) {
    return noWork("its commits change no files");
  }
  return { kind: "MERGED", detail: proof, mergedHead };
}

/**
 * Choose the baseline a merge is proven against, fully qualified: git reads a
 * short name such as `origin/main` as a tag or local branch of that name first.
 *
 * This is load-bearing. Right after a merge the canonical checkout is usually
 * still behind `origin/<default>`, so proving against the local default ref
 * would refuse cleanup in exactly the case the command exists for.
 */
export async function resolveBaseline(
  g: GitRunner,
  cwd: string,
  defaultBranchName: string,
): Promise<string> {
  const remote = `refs/remotes/origin/${defaultBranchName}`;
  return (await hasRef(g, cwd, remote))
    ? remote
    : `refs/heads/${defaultBranchName}`;
}
