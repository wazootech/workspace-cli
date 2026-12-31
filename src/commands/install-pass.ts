import { join } from "@std/path";
import { clone } from "@/git.ts";
import type { GitRunner } from "@/git.ts";
import { type ManifestPaths, resolveRepositoryPath } from "@/manifest-paths.ts";
import type { CliOptions } from "@/cli-options.ts";
import { mapConcurrent } from "@/pool.ts";
import { makeDirectory, pathExists } from "@/runtime.ts";
import type { RepositoryEntry, WorkspaceManifest } from "@/types.ts";
import {
  type InstallRow,
  workspaceManifestMissing,
} from "@/commands/install-rows.ts";
import { clearBlockingPath } from "@/commands/install-force.ts";

interface InstallOptions extends Pick<
  CliOptions,
  "dryRun" | "force" | "forks"
> {
  targets: string[];
}

/** cloneMissing installs a single pass and returns rows in manifest order. */
export async function cloneMissing(
  g: GitRunner,
  manifest: WorkspaceManifest,
  paths: ManifestPaths,
  { targets, dryRun, force, forks }: InstallOptions,
): Promise<InstallRow[]> {
  if (!dryRun) {
    await makeDirectory(paths.repositoriesDirectory);
    if (paths.workspacesDirectory !== undefined) {
      await makeDirectory(paths.workspacesDirectory);
    }
  }
  let repositories = manifest.repositories;
  if (targets.length > 0) {
    const validNames = new Set(manifest.repositories.map((r) => r.name));
    for (const name of targets) {
      if (!validNames.has(name)) {
        const detail = `Repository "${name}" not found in manifest`;
        return [{ name, state: "UNKNOWN_REPO", detail }];
      }
    }
    const targetSet = new Set(targets);
    repositories = repositories.filter((r) => targetSet.has(r.name));
  }
  let stopped = false;
  return await mapConcurrent(
    repositories,
    async (repository): Promise<InstallRow> => {
      if (stopped)
        return {
          name: repository.name,
          state: "SKIPPED",
          detail: "Earlier install failed",
        };
      const repoPath = resolveRepositoryPath(repository, paths);
      const row = await installOne(g, repository, repoPath, { dryRun, force });
      if (forks !== undefined && row.state === "CLONE_FAILED") stopped = true;
      return row;
    },
    forks ?? 1,
  );
}

async function installOne(
  g: GitRunner,
  repository: RepositoryEntry,
  repoPath: string,
  { dryRun, force }: Pick<CliOptions, "dryRun" | "force">,
): Promise<InstallRow> {
  const { name, url, local } = repository;
  let cleared = false;
  if (force && !local) {
    const clearance = await clearBlockingPath(name, repoPath, dryRun);
    if (clearance.kind === "row") return clearance.row;
    cleared = clearance.kind === "cleared";
  }
  if (await pathExists(repoPath)) {
    const invalid = await workspaceManifestMissing(repository, repoPath);
    if (invalid) return invalid;
    if (await pathExists(join(repoPath, ".git")))
      return { name, state: "EXISTS" };
    return {
      name,
      state: "PATH_BLOCKED",
      detail: "Path exists but is not a Git repository",
    };
  }
  if (local || !url) {
    return {
      name,
      state: "MISSING",
      detail: `Local checkout missing at ${repoPath}. No remote to clone from.`,
    };
  }
  if (dryRun) return { name, state: "WOULD_CLONE" };
  const result = await clone(g, url, repoPath);
  if (result.code !== 0) {
    return {
      name,
      state: "CLONE_FAILED",
      detail: result.stderr.trim() || `Exit code ${result.code}`,
    };
  }
  return (
    (await workspaceManifestMissing(repository, repoPath)) ?? {
      name,
      state: "CLONED",
      ...(cleared && { detail: "cleared empty placeholder directory" }),
    }
  );
}
