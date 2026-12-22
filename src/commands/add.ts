import { validateManifestText } from "@/manifest.ts";
import { readTextFile, writeTextFile } from "@/runtime.ts";
import type { CreateRunners } from "@/commands/add-remote.ts";
import type { CliOptions } from "@/shared.ts";
import {
  applyEntryEdit,
  loadEditableManifest,
  manifestExtension,
  printRows,
} from "@/shared.ts";
import { resolveEntry } from "@/commands/add-entry.ts";
import type { WorkspaceManifest } from "@/types.ts";

/**
 * Append a repository to the manifest's repositories array. Accepts a GitHub
 * shorthand (optionally creating a missing GitHub repository first) or an
 * explicit URL or local checkout. Edits surgically and never touches local checkouts.
 */
export async function run(
  opts: CliOptions,
  runners?: CreateRunners,
): Promise<number> {
  const loaded = await loadEditableManifest(opts);
  if (!loaded.ok) return loaded.code;
  return await runAdd(opts, loaded.manifest, loaded.manifestPath, runners);
}

async function runAdd(
  opts: CliOptions,
  manifest: WorkspaceManifest,
  manifestPath: string,
  runners?: CreateRunners,
): Promise<number> {
  if (opts.positional.length > 1 && opts.name !== undefined) {
    console.error("Pass either a positional name or --name, not both");
    return 2;
  }
  const extra = opts.positional.slice(1);
  if (extra.length > 0) {
    console.error(`Unexpected arguments: ${extra.join(" ")}`);
    return 2;
  }

  const result = await resolveEntry(opts, manifest, runners);

  if (result === undefined) return 2;
  const { entry, entryName, rows } = result;

  const duplicate = [
    ...manifest.repositories,
    ...(manifest.workspaces ?? []),
  ].find((r) => r.name === entryName);
  if (duplicate) {
    console.error(`Duplicate repository name: ${entryName}`);
    return 2;
  }

  const raw = await readTextFile(manifestPath);
  const newText = applyEntryEdit(
    raw,
    manifestExtension(manifestPath),
    "add",
    entry,
    entryName,
    manifest,
    opts.asWorkspace ? "workspaces" : "repositories",
  );
  if (newText === undefined) return 2;

  try {
    validateManifestText(newText, manifestPath);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return 2;
  }

  rows.push({ name: entryName, action: opts.dryRun ? "WOULD_ADD" : "ADDED" });
  printRows(rows, opts.json);
  if (!opts.dryRun) {
    await writeTextFile(manifestPath, newText);
    if (!opts.local)
      console.log(`Next: run \`wspace install ${entryName}\` to clone it.`);
  }
  return 0;
}
