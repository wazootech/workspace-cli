import type { ResolvedWorkspace, WorkspaceManifest } from "./types.ts";
import type { CliOptions } from "./cli-options.ts";

export function printRows(rows: unknown[], json: boolean): void {
  if (json) {
    console.log(JSON.stringify(rows, null, 2));
  } else {
    console.table(rows);
  }
}

/** scopeManifest selects entries in the requested workspace with every requested tag. */
export function scopeManifest(
  opts: Pick<CliOptions, "workspace" | "tags">,
  manifest: WorkspaceManifest,
): WorkspaceManifest {
  const repositories = manifest.repositories.filter(
    (repo) =>
      (!opts.workspace || repo.workspace === opts.workspace) &&
      (!opts.tags || opts.tags.every((tag) => repo.tags?.includes(tag))),
  );
  return { ...manifest, repositories };
}

/**
 * Flatten a resolved tree into the manifest shape commands consume.
 */
export function flattenResolved(
  resolved: ResolvedWorkspace,
  root: WorkspaceManifest,
): WorkspaceManifest {
  return {
    ...root,
    repositories: resolved.repositories,
    workspaces: [],
  };
}
