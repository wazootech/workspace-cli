import type { GitRunner } from "./git.ts";
import { branchAb, configuredUpstream, hasRef } from "./git.ts";
import type { RepositoryEntry, RepoState, RepoStatus } from "./types.ts";
import {
  type InspectOptions,
  inspectRepo,
  type RepoInspection,
} from "./repo-inspect.ts";

export interface ClassifyInput {
  dirty: boolean;
  featureBranch: boolean;
  hasDefaultBranch: boolean;
  upstream?: string;
  upstreamRefExists?: boolean;
  aheadBehind?: { ahead: number; behind: number };
}

export function classifyState(input: ClassifyInput): {
  state: RepoState;
  detail?: string;
} {
  if (input.dirty) {
    return { state: "DIRTY" };
  }
  if (input.featureBranch) {
    return { state: "FEATURE_CLEAN" };
  }
  if (!input.hasDefaultBranch) {
    return { state: "UNKNOWN", detail: "no origin/HEAD" };
  }
  if (!input.upstream) {
    return { state: "UNKNOWN", detail: "no upstream configured" };
  }
  if (!input.upstreamRefExists) {
    return { state: "UNKNOWN", detail: "missing tracking ref" };
  }
  if (!input.aheadBehind) {
    return { state: "UNKNOWN", detail: "ahead/behind unavailable" };
  }
  if (input.aheadBehind.ahead > 0 || input.aheadBehind.behind > 0) {
    return {
      state: "DIVERGED",
      detail: `${input.aheadBehind.ahead} ahead, ${input.aheadBehind.behind} behind`,
    };
  }
  return { state: "CLEAN" };
}

/**
 * Where a branch stands against its upstream. The inspection's status call
 * already answers this for the ordinary checkout, a branch tracking
 * `origin/<branch>`. Anything else (a local or renamed upstream, none at all, a
 * missing tracking ref) is looked up step by step from the branch config, which
 * is stricter than status: a local upstream never counts as a tracking ref.
 */
async function trackingState(
  g: GitRunner,
  repoPath: string,
  { branch, upstream, aheadBehind, unambiguousOriginRef }: RepoInspection,
): Promise<
  Pick<ClassifyInput, "upstream" | "upstreamRefExists" | "aheadBehind">
> {
  if (!branch) return {};
  if (
    aheadBehind &&
    upstream === `origin/${branch}` &&
    unambiguousOriginRef === `refs/remotes/${upstream}`
  ) {
    return { upstream, upstreamRefExists: true, aheadBehind };
  }
  const configured = await configuredUpstream(g, repoPath, branch);
  if (!configured) return {};
  const ref = `refs/remotes/${configured}`;
  if (!(await hasRef(g, repoPath, ref))) {
    return { upstream: configured, upstreamRefExists: false };
  }
  return {
    upstream: configured,
    upstreamRefExists: true,
    aheadBehind: await branchAb(g, repoPath, ref),
  };
}

export async function repoStatus(
  g: GitRunner,
  repository: RepositoryEntry,
  repoPath: string,
  { local = repository.local, ignoreUntracked }: InspectOptions = {},
  inspection?: RepoInspection,
): Promise<RepoStatus> {
  const base = { name: repository.name, path: repoPath };
  // Callers that already inspected (e.g. the workspace root, whose git-ness
  // gates inclusion) pass the inspection through so it is computed once.
  inspection ??= await inspectRepo(g, repoPath, { local, ignoreUntracked });

  if (!inspection.exists) {
    return { ...base, state: "MISSING" };
  }
  if (!inspection.isGit) {
    return {
      ...base,
      state: "INVALID",
      detail: "Path exists but is not a Git repository",
    };
  }

  if (inspection.statusError !== undefined) {
    return {
      ...base,
      defaultBranch: inspection.defaultBranch,
      state: "ERROR",
      detail: inspection.statusError,
    };
  }

  try {
    const { branch, defaultBranch: defaultBr, dirty } = inspection;
    if (local) return { ...base, branch, state: dirty ? "DIRTY" : "CLEAN" };
    const tracking = await trackingState(g, repoPath, inspection);
    const classified = classifyState({
      dirty,
      featureBranch: branch !== undefined && branch !== defaultBr,
      hasDefaultBranch: defaultBr !== undefined,
      ...tracking,
    });

    return {
      ...base,
      branch,
      defaultBranch: defaultBr,
      upstream: tracking.upstream,
      ahead: tracking.aheadBehind?.ahead,
      behind: tracking.aheadBehind?.behind,
      state: classified.state,
      detail: classified.detail,
    };
  } catch (err) {
    return {
      ...base,
      state: "ERROR",
      detail: err instanceof Error ? err.message : String(err),
    };
  }
}
