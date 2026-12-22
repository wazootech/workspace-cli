import { fetch, type GitRunner, type WorktreeEntry } from "./git.ts";
import type { ManifestPaths } from "./manifest-paths.ts";
import { mapConcurrent, REPOSITORY_CONCURRENCY } from "./pool.ts";
import { deleteJudged } from "./sweep-delete.ts";
import { worktreeHold } from "./sweep-gates.ts";
import { isLocalEntry, localGitDirs } from "./sweep-local.ts";
import { nestedRepositoryHold } from "./sweep-nested.ts";
import type { SweepAction } from "./types.ts";
import type { RepositoryEntry } from "./types.ts";
import { linkedWorktrees, sweepTargets } from "./sweep-targets.ts";
import { proveMerged, resolveBaseline } from "./sweep-proof.ts";
import type { RemoteProofOptions } from "./sweep-pr-proof.ts";

export interface SweepOptions {
  dryRun?: boolean;
  /** Also delete `origin/<branch>`. Off by default: a sweep must never
   * silently delete remote refs. */
  deleteRemote?: boolean;
  /** Override the merge and clean-tree gates, even for a branch with no work. */
  force?: boolean;
  /** Omit the workspace root when scoping to a sub-workspace. */
  includeRoot?: boolean;
  /**
   * A `gh` runner for the remote proof tier, which recognises branches whose
   * PR was squash- or rebase-merged. Omit it to prove merges offline only.
   */
  gh?: GitRunner;
  /**
   * Entries whose `local` checkouts must be kept. Defaults to the manifest being
   * swept; pass the whole one when sweeping a part of it.
   */
  registered?: RepositoryEntry[];
}

/** The options every per-worktree step reads, defaults applied. */
type ResolvedOptions = Required<
  Pick<SweepOptions, "dryRun" | "force" | "deleteRemote">
> &
  Pick<SweepOptions, "gh"> & {
    /** The git directories of the registered local checkouts. */
    localDirs: Set<string>;
  };

async function sweepWorktree(
  g: GitRunner,
  name: string,
  repoPath: string,
  entry: WorktreeEntry,
  baseline: string,
  defaultBranchName: string,
  opts: ResolvedOptions,
): Promise<SweepAction> {
  const branch = entry.branch;

  if (!branch) {
    const detail = "no branch to prove";
    return { kind: "SKIP_DETACHED", name, worktree: entry.path, detail };
  }
  // Narrowed to a definite branch, so every row below carries a branch name.
  const base = { name, branch, worktree: entry.path };

  const hold = await worktreeHold(g, entry, opts.force);
  if (hold) return { ...hold, ...base };

  const remote: RemoteProofOptions | undefined = opts.gh && {
    gh: opts.gh,
    baseBranch: defaultBranchName,
    fetchMissing: !opts.dryRun,
  };
  // The listed commit is what gets judged, and all that may be deleted, with
  // or without --force.
  const judged = { branch, tip: entry.head };
  const verdict = await proveMerged(g, repoPath, baseline, judged, remote);
  if (verdict.kind !== "MERGED" && !opts.force) {
    return { kind: verdict.kind, ...base, detail: verdict.detail };
  }
  const detail =
    verdict.kind === "MERGED" ? verdict.detail : `forced (${verdict.detail})`;

  // Last, because it reads the whole tree: only a doomed worktree pays for it.
  const nested = await nestedRepositoryHold(g, entry.path);
  if (nested) return { ...nested, ...base };

  if (opts.dryRun) {
    return { kind: "WOULD_REMOVE", ...base, detail };
  }

  const doomed = { entry, branch, detail, mergedHead: verdict.mergedHead };
  const outcome = await deleteJudged(g, repoPath, doomed, opts);
  // `kind` first, as in every other row: it is the table's column order.
  return { kind: outcome.kind, ...base, detail: outcome.detail };
}

/**
 * Plan or run a sweep for one repository. Returns no rows when the path is not
 * a git checkout (the workspace root may legitimately be a plain directory) or
 * when it has no candidate worktrees.
 */
async function sweepRepo(
  g: GitRunner,
  name: string,
  repoPath: string,
  opts: ResolvedOptions,
): Promise<SweepAction[]> {
  const found = await linkedWorktrees(g, repoPath);
  if (!found) return [];

  const { defaultBranch: defaultBranchName, candidates } = found;
  if (!defaultBranchName) {
    return [{ kind: "SKIP_NO_DEFAULT", name, detail: "no origin/HEAD" }];
  }
  if (candidates.length === 0) return [];

  // A dry run must not touch the network; a real run needs fresh refs to
  // prove against.
  if (!opts.dryRun && !(await fetch(g, repoPath))) {
    return [{ kind: "FAILED", name, detail: "fetch failed" }];
  }

  const baseline = await resolveBaseline(g, repoPath, defaultBranchName);
  const rows: SweepAction[] = [];
  for (const entry of candidates) {
    const { branch, path: worktree } = entry;
    if (await isLocalEntry(g, worktree, opts.localDirs)) {
      const detail = "registered as a local entry";
      rows.push({ kind: "SKIP_LOCAL", name, branch, worktree, detail });
      continue;
    }
    if (entry.branch === defaultBranchName) {
      // A default branch checked out in a linked worktree is never a target:
      // deleting it would rewrite the checkout update fast-forwards.
      rows.push({
        kind: "SKIP_DEFAULT",
        name,
        branch: entry.branch,
        worktree: entry.path,
        detail: "default branch is never a sweep target",
      });
      continue;
    }
    rows.push(
      await sweepWorktree(
        g,
        name,
        repoPath,
        entry,
        baseline,
        defaultBranchName,
        opts,
      ),
    );
  }
  return rows;
}

export async function runSweep(
  g: GitRunner,
  manifest: { repositories: RepositoryEntry[] },
  paths: ManifestPaths,
  {
    dryRun = false,
    deleteRemote = false,
    force = false,
    includeRoot = true,
    gh,
    registered = manifest.repositories,
  }: SweepOptions = {},
): Promise<SweepAction[]> {
  const localDirs = await localGitDirs(g, registered, paths);
  const opts: ResolvedOptions = { dryRun, force, deleteRemote, gh, localDirs };

  // A dry run only reads, so repositories can be judged side by side. A real
  // run deletes worktrees and branches, so it takes one repository at a time.
  const rows = await mapConcurrent(
    sweepTargets(manifest.repositories, paths, includeRoot),
    ({ name, path }) => sweepRepo(g, name, path, opts),
    dryRun ? REPOSITORY_CONCURRENCY : 1,
  );
  return rows.flat();
}
