import type { GitRunner } from "@/git.ts";
import type { ManifestPaths } from "@/manifest-paths.ts";
import type { CliOptions } from "@/cli-options.ts";
import { printRows, scopeManifest } from "@/output.ts";
import type { WorkspaceManifest } from "@/types.ts";
import { isBadInstallRow, stopsInstall } from "@/commands/install-rows.ts";
import { cloneMissing } from "@/commands/install-pass.ts";
import { rootStrayRows } from "@/strays.ts";

/** What one install pass concluded. */
export interface InstallOutcome {
  /** 1 when any entry could not be installed. */
  code: number;
  /** Whether that ends the install before child workspaces are visited. */
  stop: boolean;
}

/** run installs once and returns the exit code. See {@link installPass}. */
export async function run(
  ...args: Parameters<typeof installPass>
): Promise<number> {
  return (await installPass(...args)).code;
}

/**
 * Clone missing repositories from the pre-resolved manifest.
 * Receives the resolved manifest and paths from cli.ts — no re-resolution.
 */
export async function installPass(
  opts: CliOptions,
  manifest: WorkspaceManifest,
  paths: ManifestPaths,
  g: GitRunner,
): Promise<InstallOutcome> {
  const targets = opts.subcommand ? [opts.subcommand, ...opts.positional] : [];

  const scoped = scopeManifest(opts, manifest);

  const rows = await cloneMissing(g, scoped, paths, { ...opts, targets });
  // Warn (never fail) when a target already exists as a duplicate checkout at
  // the workspace root, outside its declared path.
  rows.push(
    ...(await rootStrayRows(
      scoped.repositories.filter(
        (r) => targets.length === 0 || targets.includes(r.name),
      ),
      paths,
    )),
  );
  printRows(rows, opts.json);

  const failed = rows.some(isBadInstallRow);
  if (!failed && rows.some((row) => row.state === "CLONED")) {
    console.error(
      `NOTE: Fresh clones do not contain files listed in .gitignore.\nRequired setup steps may include:\n  - Running npm install / deno install / pip install etc. in each repo\n  - Copying local credentials or .env files into the checkout manually\n  - Any repo-specific setup documented in each repo's README`,
    );
  }
  return { code: failed ? 1 : 0, stop: rows.some(stopsInstall) };
}
