import type { WorkspaceManifest } from "./types.ts";
import { CURRENT_SCHEMA_VERSION } from "./manifest-discovery.ts";
import { validateRepositoryName } from "./names.ts";

/**
 * Validate a repository name. Delegates to names.ts for GitHub-aligned rules.
 * Kept as an alias for backwards compatibility.
 */
export function validateSafeName(name: string, _contextName = "Name"): void {
  validateRepositoryName(name);
}

function requiredEntryMessage(repository: unknown): string {
  return `Repository entries are either bare strings or objects with name and one of url, owner or local: true: ${JSON.stringify(
    repository,
  )}`;
}

function registerName(
  seen: Set<string>,
  name: string,
  contextName: string,
): void {
  validateRepositoryName(name);
  if (seen.has(name)) {
    throw new Error(`Duplicate ${contextName.toLowerCase()}: ${name}`);
  }
  seen.add(name);
}

export function validateManifest(manifest: WorkspaceManifest): void {
  if (
    manifest.schemaVersion !== undefined &&
    manifest.schemaVersion > CURRENT_SCHEMA_VERSION
  ) {
    throw new Error(
      `Manifest schema version ${manifest.schemaVersion} is newer than supported (${CURRENT_SCHEMA_VERSION})`,
    );
  }
  const seen = new Set<string>();
  for (const [collection, entries] of [
    ["repositories", manifest.repositories],
    ["workspaces", manifest.workspaces ?? []],
  ] as const) {
    for (const repository of entries) {
      if (
        !repository.name ||
        (repository.local ? "url" in repository : !repository.url)
      ) {
        throw new Error(requiredEntryMessage(repository));
      }
      registerName(
        seen,
        repository.name,
        collection === "repositories" ? "Repository name" : "Workspace name",
      );
    }
  }
}
