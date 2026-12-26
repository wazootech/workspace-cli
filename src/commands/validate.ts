import { validateManifest } from "@/manifest.ts";
import type { WorkspaceManifest } from "@/types.ts";

/** Throws when the manifest itself is invalid; prints nothing. */
export function check(manifest: WorkspaceManifest): void {
  validateManifest(manifest);
}

/**
 * Print the summary for a manifest that already passed every gate, and return
 * the exit code. `strictWarnings` counts the warnings that --strict refuses.
 */
export function report(
  manifest: WorkspaceManifest,
  strictWarnings = 0,
): number {
  if (strictWarnings > 0) {
    const count = `${strictWarnings} warning${strictWarnings === 1 ? "" : "s"}`;
    console.error(`Manifest not valid: ${count}, and --strict allows none.`);
    return 1;
  }
  const repositoryCount = manifest.repositories.length;
  const workspaceCount = manifest.workspaces?.length ?? 0;
  console.log(
    `Manifest valid: ${repositoryCount} repositories, ${workspaceCount} workspaces.`,
  );
  return 0;
}

export function run(manifest: WorkspaceManifest): number {
  check(manifest);
  return report(manifest);
}
