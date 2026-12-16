import type { GitRunner } from "@/git.ts";
import type { ManifestPaths } from "@/manifest.ts";
import type { CliOptions } from "@/shared.ts";
import { printRows, scopeManifest } from "@/shared.ts";
import { collectStatus, hasErrors } from "@/status.ts";
import type { WorkspaceManifest } from "@/types.ts";

export async function run(
  opts: CliOptions,
  manifest: WorkspaceManifest,
  paths: ManifestPaths,
  g: GitRunner,
): Promise<number> {
  const scoped = scopeManifest(opts, manifest);
  // Scoped runs leave the root out: check only what
  // was asked for, so an unrelated root state cannot flip the exit code.
  const rows = await collectStatus(g, scoped, paths, {
    includeRoot: opts.workspace === undefined && !opts.tags,
    includeStrays: !opts.tags,
    knownRepositories: manifest.repositories,
  });
  printRows(rows, opts.json);
  return hasErrors(rows, { strict: opts.strict }) ? 1 : 0;
}
