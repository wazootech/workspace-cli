import type { GitRunner } from "./git.ts";
import { diffQuiet, hasRef, revListCount, treeHash } from "./git.ts";
import {
  provePullRequestMerged,
  type RemoteProofOptions,
} from "./sweep-pr-proof.ts";
import {
  type BranchHistory,
  branchHistory,
  changesFiles,
} from "./sweep-work.ts";

/** What was concluded about one branch. Only `MERGED` permits removal. */
export interface Verdict {
  kind: "MERGED" | "SKIP_NOT_MERGED" | "SKIP_NO_WORK";
  /** How the merge was proven, or what could not be established. */
  detail: string;
}

/** The branch under judgement and what it is judged against. */
interface Candidate {
  g: GitRunner;
  cwd: string;
  baseline: string;
  branch: string;
  /** Fully qualified, so that a tag of the same name is never judged instead. */
  ref: string;
  remote?: RemoteProofOptions;
}

const merged = (detail: string): Verdict => ({ kind: "MERGED", detail });
const noWork = (detail: string): Verdict => ({ kind: "SKIP_NO_WORK", detail });

async function tipOf({ g, cwd, ref }: Candidate): Promise<string> {
  return (await g.run(["rev-parse", "--verify", "--quiet", ref], cwd)).stdout;
}

/**
 * A tip already in the baseline looks the same whether it was merged or the
 * branch never left, so something must show that this branch's work is there:
 * its reflog wrote the tip, or a merged PR had it as its head.
 */
async function judgeContained(
  candidate: Candidate,
  { wrote }: BranchHistory,
): Promise<Verdict> {
  const { g, cwd, baseline, branch, remote } = candidate;
  const tip = await tipOf(candidate);
  if (wrote.has(tip)) return merged(`contained in ${baseline}`);
  const pr =
    remote && (await provePullRequestMerged(g, cwd, { branch, tip }, remote));
  if (pr) return merged(pr);
  return noWork(`in ${baseline}, but nothing shows this branch made its tip`);
}

/** Cheapest first: the offline tiers, then the pull request. */
async function contentProof(candidate: Candidate): Promise<string | undefined> {
  const { g, cwd, baseline, branch, ref, remote } = candidate;
  const baselineTree = await treeHash(g, cwd, baseline);
  const tree = await treeHash(g, cwd, ref);
  if (baselineTree !== undefined && baselineTree === tree) {
    return `trees identical (${baselineTree.slice(0, 7)})`;
  }
  if (await diffQuiet(g, cwd, baseline, ref)) {
    return `no diff against ${baseline}`;
  }
  if (!remote || tree === undefined) return undefined;
  const tip = await tipOf(candidate);
  return await provePullRequestMerged(g, cwd, { branch, tip, tree }, remote);
}

/**
 * Prove that `branch` did work and that `baseline` holds it.
 *
 * A branch with nothing beyond the baseline needs evidence that it ever had
 * (`judgeContained`). One with commits of its own needs its content to be in the
 * baseline: tree equality or an empty diff cover rebase merges, and a squash
 * merge that left the baseline moved on takes the `gh` tier. Either way, a
 * branch that never moved since it was created has done nothing (see ADR-0006).
 */
export async function proveMerged(
  g: GitRunner,
  cwd: string,
  baseline: string,
  branch: string,
  remote?: RemoteProofOptions,
): Promise<Verdict> {
  const ref = `refs/heads/${branch}`;
  const candidate = { g, cwd, baseline, branch, ref, remote };
  const history = await branchHistory(g, cwd, ref);
  if (!history) return noWork("cannot read the branch's reflog");
  if (history.unused) return noWork("not moved since the branch was created");
  const ahead = await revListCount(g, cwd, `${baseline}..${ref}`);
  if (ahead === 0) return await judgeContained(candidate, history);

  const proof = await contentProof(candidate);
  if (proof === undefined) {
    const detail = `no merge proof against ${baseline}`;
    return { kind: "SKIP_NOT_MERGED", detail };
  }
  // Empty commits, or a merge of the default branch, match it trivially.
  if (!(await changesFiles(g, cwd, baseline, ref))) {
    return noWork("its commits change no files");
  }
  return merged(proof);
}

/**
 * Choose the baseline a merge is proven against.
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
  const remote = `origin/${defaultBranchName}`;
  return (await hasRef(g, cwd, `refs/remotes/${remote}`))
    ? remote
    : defaultBranchName;
}
