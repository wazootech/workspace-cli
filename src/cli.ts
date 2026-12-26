import type { ResolvedWorkspace } from "@/types.ts";
import { SystemGit } from "@/git.ts";
import { CliHelp, parseCliArgs } from "@/cli-args.ts";
import {
  detectConflicts,
  loadManifest,
  manifestPaths,
  resolveWorkspaceTree,
} from "@/manifest.ts";
import { type WarningHandler, warnOnStderr } from "@/manifest-shape.ts";
import { cliArgs, exit } from "@/runtime.ts";
import { flattenResolved, resolveManifestPath } from "@/shared.ts";
import type { CliOptions } from "@/shared.ts";

import * as addCmd from "@/commands/add.ts";
import * as checkCmd from "@/commands/check.ts";
import * as initCmd from "@/commands/init.ts";
import * as installCmd from "@/commands/install.ts";
import * as pathCmd from "@/commands/path.ts";
import * as retireCmd from "@/commands/retire.ts";
import * as removeCmd from "@/commands/remove.ts";
import * as sweepCmd from "@/commands/sweep.ts";
import * as updateCmd from "@/commands/update.ts";
import * as validateCmd from "@/commands/validate.ts";
import * as validateDepsCmd from "@/commands/validate-deps.ts";
import * as workspacesCmd from "@/commands/workspaces.ts";

export async function run(args: string[]): Promise<number> {
  const opts = parseCliArgs(args);

  switch (opts.command) {
    case "init":
      // init scaffolds a brand-new workspace; it must not require an existing
      // manifest.
      return await initCmd.run(opts);
    case "add":
      // add/remove edit the manifest file itself and produce their own
      // friendly errors when it is missing or malformed.
      return await addCmd.run(opts);
    case "retire":
      return await retireCmd.run(opts);
    case "remove":
      return await removeCmd.run(opts);
  }

  const manifestPath = await resolveManifestPath(opts);
  // install resolves the tree more than once; say each thing once.
  const warnings = new Set<string>();
  const warn: WarningHandler = (message) => {
    if (!warnings.has(message)) warnOnStderr(message);
    warnings.add(message);
  };
  const manifest = await loadManifest(manifestPath, warn);
  const g = new SystemGit();

  // validate checks the manifest alone first, then falls through to the same
  // resolution and conflict gate as check/install so it never reports valid
  // for a tree those commands reject (#144).
  if (opts.command === "validate") validateCmd.check(manifest);

  // Every command below resolves once; detected sub-workspaces reflect
  // whatever is currently on disk.
  const resolvedTree = await resolveWorkspaceTree(manifest, manifestPath, warn);

  if (reportConflicts(resolvedTree)) return 2;

  const paths = manifestPaths(manifest, manifestPath);
  let code = 0;
  switch (opts.command) {
    case "path":
      return await pathCmd.run(opts, resolvedTree, paths);
    case "workspaces":
      return await workspacesCmd.run(opts, resolvedTree);
    case "validate": {
      // `--deps` audits checkouts, so it continues into the resolved tree below.
      code = validateCmd.report(manifest, opts.strict ? warnings.size : 0);
      if (!opts.deps) return code;
    }
  }

  const resolvedManifest = flattenResolved(resolvedTree, manifest);

  switch (opts.command) {
    case "validate":
      return Math.max(
        code,
        await validateDepsCmd.run(opts, resolvedManifest, paths),
      );
    case "check":
      return await checkCmd.run(opts, resolvedManifest, paths, g);
    case "install":
      return await installConverged(opts, resolvedTree, manifestPath, g, warn);
    case "update":
      return await updateCmd.run(opts, resolvedManifest, paths, g);
    case "sweep":
      return await sweepCmd.run(opts, resolvedManifest, paths, g);
    default:
      return 2;
  }
}

function reportConflicts(resolvedTree: ResolvedWorkspace): boolean {
  const conflicts = detectConflicts(resolvedTree);
  if (conflicts.length > 0) {
    console.error("ERROR: Duplicate repository checkouts across workspaces:");
    for (const c of conflicts) {
      console.error(
        `  "${c.repoName}" at ${c.path} claimed by: ${c.claimedBy.join(", ")}`,
      );
    }
    return true;
  }
  return false;
}

async function installConverged(
  opts: CliOptions,
  initialTree: ResolvedWorkspace,
  manifestPath: string,
  g: SystemGit,
  warn: WarningHandler,
): Promise<number> {
  const rootManifest = initialTree.root;
  let tree = initialTree;
  const first = await installCmd.installPass(
    opts,
    flattenResolved(tree, rootManifest),
    manifestPaths(rootManifest, manifestPath),
    g,
  );
  let { code } = first;
  if (first.stop || opts.dryRun || opts.positional.length > 0) return code;

  for (let attempt = 0; attempt < 32; attempt++) {
    const next = await resolveWorkspaceTree(rootManifest, manifestPath, warn);
    if (reportConflicts(next)) return 2;
    if (next.repositories.length === tree.repositories.length) return code;
    tree = next;
    const pass = await installCmd.installPass(
      opts,
      flattenResolved(tree, rootManifest),
      manifestPaths(rootManifest, manifestPath),
      g,
    );
    // A missing local checkout still fails the install, once the rest is done.
    code = Math.max(code, pass.code);
    if (pass.stop) return code;
  }
  throw new Error(
    "Workspace resolution did not converge after 32 install passes",
  );
}

export async function main(): Promise<number> {
  try {
    return await run(cliArgs());
  } catch (error) {
    if (error instanceof CliHelp) {
      return 0;
    }
    console.error(error instanceof Error ? error.message : String(error));
    return 2;
  }
}

if (import.meta.main) {
  main().then((code) => exit(code));
}
