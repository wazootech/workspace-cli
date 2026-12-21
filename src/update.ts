import type { GitRunner } from "./git.ts";
import { fastForwardDefaultBranch } from "./update-fast-forward.ts";
import { type ManifestPaths, resolveRepositoryPath } from "./manifest-paths.ts";
import { mapConcurrent } from "./pool.ts";
import {
  type RepositoryEntry,
  ROOT_LABEL,
  type UpdateAction,
} from "./types.ts";
import { inspectRepo, type RepoInspection } from "./repo-inspect.ts";

async function planRepoUpdate(
  g: GitRunner,
  name: string,
  repoPath: string,
  dryRun: boolean,
  inspection?: RepoInspection,
): Promise<UpdateAction> {
  // Callers that already inspected (e.g. the workspace root, whose git-ness
  // gates inclusion) pass the inspection through so it is computed once.
  inspection ??= await inspectRepo(g, repoPath);

  if (!inspection.exists) {
    return { kind: "MISSING", name };
  }
  if (!inspection.isGit) {
    return {
      kind: "INVALID",
      name,
      detail: "Path exists but is not a Git repository",
    };
  }

  // A checkout git cannot read is never fetched or fast-forwarded.
  if (inspection.statusError !== undefined) {
    return { kind: "INVALID", name, detail: inspection.statusError };
  }

  const { branch, defaultBranch: defaultBranchName, dirty } = inspection;

  if (dirty) {
    return { kind: "SKIP_DIRTY", name, detail: "uncommitted changes" };
  }
  if (!branch) {
    return { kind: "SKIP_FEATURE", name, detail: "detached HEAD" };
  }
  if (branch !== defaultBranchName) {
    return {
      kind: "SKIP_FEATURE",
      name,
      detail: `${branch} != ${defaultBranchName}`,
    };
  }
  if (!defaultBranchName) {
    return {
      kind: "SKIP_NO_DEFAULT",
      name,
      detail: "no origin/HEAD",
    };
  }

  if (inspection.defaultBranchCheckedOutInWorktree) {
    return {
      kind: "SKIP_FEATURE",
      name,
      detail: `${defaultBranchName} checked out in a worktree`,
    };
  }

  // Dry-run: skip network calls (fetch) and mutations (merge).
  if (dryRun) {
    return {
      kind: "WOULD_FAST_FORWARD",
      name,
      detail: `origin/${defaultBranchName}`,
    };
  }

  return await fastForwardDefaultBranch(g, name, repoPath, defaultBranchName);
}

export async function planUpdate(
  g: GitRunner,
  repositories: RepositoryEntry[],
  paths: ManifestPaths,
  {
    dryRun = false,
    includeRoot = true,
  }: {
    dryRun?: boolean;
    includeRoot?: boolean;
  } = {},
): Promise<UpdateAction[]> {
  const actions: UpdateAction[] = [];

  // The workspace's own checkout (the directory hosting the manifest) is
  // subject to the same conservative update policy when it is a git repo.
  // Untracked files are ignored in its dirty probe: repos/ and worktrees/
  // are the expected workspace contents, not user work. Omitted when the
  // command is scoped to a sub-workspace.
  if (includeRoot) {
    const root = await inspectRepo(g, paths.root, {
      ignoreUntracked: true,
    });
    if (root.isGit) {
      actions.push(
        await planRepoUpdate(g, ROOT_LABEL, paths.root, dryRun, root),
      );
    }
  }

  // Each repository's fetch and fast-forward stay in order; repositories run
  // side by side, so the network round trips overlap.
  actions.push(
    ...(await mapConcurrent(
      repositories,
      async (repository): Promise<UpdateAction> => {
        const { name, error } = repository;
        if (error) return { kind: "INVALID", name, detail: error };
        if (repository.local) return { kind: "SKIP_LOCAL", name };
        const repoPath = resolveRepositoryPath(repository, paths);
        return await planRepoUpdate(g, name, repoPath, dryRun);
      },
    )),
  );
  return actions;
}

export async function runUpdate(
  g: GitRunner,
  manifest: { repositories: RepositoryEntry[] },
  paths: ManifestPaths,
  {
    dryRun = false,
    includeRoot = true,
  }: {
    dryRun?: boolean;
    includeRoot?: boolean;
  } = {},
): Promise<UpdateAction[]> {
  return await planUpdate(g, manifest.repositories, paths, {
    dryRun,
    includeRoot,
  });
}
