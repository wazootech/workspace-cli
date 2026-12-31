import type { WorkspaceManifest } from "./types.ts";
import { assertShape } from "./manifest-shape.ts";
import { validateRepositoryName } from "./names.ts";

/**
 * Validate a repository name. Delegates to names.ts for GitHub-aligned rules.
 * Kept as an alias for backwards compatibility.
 */
export function validateSafeName(name: string, _contextName = "Name"): void {
  validateRepositoryName(name);
}

/**
 * Validate a normalized manifest: the schema's rules, then the one rule it
 * can't express, that a name appears once across repositories and workspaces.
 */
export function validateManifest(manifest: WorkspaceManifest): void {
  assertShape(manifest, "Manifest");
  const seen = new Set<string>();
  for (const [kind, entries] of [
    ["repository", manifest.repositories],
    ["workspace", manifest.workspaces ?? []],
  ] as const) {
    for (const { name } of entries) {
      if (seen.has(name)) throw new Error(`Duplicate ${kind} name: ${name}`);
      seen.add(name);
    }
  }
}
