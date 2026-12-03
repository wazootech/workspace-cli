import { BARE_DEFAULT_HOST, resolveRepository } from "@/resolve.ts";
import { validateManifestText } from "@/manifest.ts";
import { validateRepositoryName } from "@/names.ts";
import { readTextFile, writeTextFile } from "@/runtime.ts";
import {
  createMissingRemote,
  type CreateRunners,
} from "@/commands/add-remote.ts";
import type { CliOptions, EditRow } from "@/shared.ts";
import {
  applyEntryEdit,
  loadEditableManifest,
  manifestExtension,
  printRows,
} from "@/shared.ts";
import type { NewEntry } from "@/manifest-edit.ts";
import type { WorkspaceManifest } from "@/types.ts";

/**
 * Append a repository to the manifest's repositories array. Accepts a GitHub
 * shorthand (optionally creating a missing GitHub repository first) or an
 * explicit URL. Edits surgically and never touches local checkouts.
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
    console.log(`Next: run \`wspace install ${entryName}\` to clone it.`);
  }
  return 0;
}

interface ResolvedEntry {
  entry: NewEntry;
  entryName: string;
  rows: EditRow[];
}

async function resolveEntry(
  opts: CliOptions,
  manifest: WorkspaceManifest,
  runners?: CreateRunners,
): Promise<ResolvedEntry | undefined> {
  if (opts.url !== undefined) {
    if (opts.create) {
      console.error(
        "--create applies to GitHub shorthand entries only; an explicit --url already names its remote",
      );
      return undefined;
    }

    const entryName =
      opts.name ?? opts.positional[0] ?? deriveNameFromUrl(opts.url!);
    if (!tryValidateName(entryName)) return undefined;

    return {
      entry: { kind: "object", name: entryName, url: opts.url! },
      entryName,
      rows: [],
    };
  }

  const shorthand = opts.positional[0];
  if (!shorthand) {
    console.error("Usage: wspace add [<name>] [--url <url>] [--name <n>]");
    return undefined;
  }

  if (opts.visibility !== undefined && !opts.create) {
    console.error("--visibility is only valid together with --create");
    return undefined;
  }

  const host = manifest.host ?? BARE_DEFAULT_HOST;
  let expanded;
  try {
    expanded = resolveRepository({ host, owner: manifest.owner }, shorthand);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return undefined;
  }

  if (!tryValidateName(expanded.name)) return undefined;

  let rows: EditRow[] = [];

  if (opts.create) {
    const created = await createMissingRemote(expanded, host, opts, runners);
    if (typeof created === "string") {
      console.error(created);
      return undefined;
    }
    rows = created;
  }

  // Without --create: expand shorthand and add to manifest. No remote probe.
  // Remote validation is the user's responsibility or handled by `wspace install`.

  return {
    entry: { kind: "shorthand", raw: shorthand },
    entryName: expanded.name,
    rows,
  };
}

function tryValidateName(name: string): boolean {
  try {
    validateRepositoryName(name);
    return true;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    return false;
  }
}

function deriveNameFromUrl(url: string): string {
  let path = url;
  if (path.includes("://")) path = path.slice(path.indexOf("://") + 3);
  const segments = path.split("/").filter((s) => s !== "");
  const lastSegment = segments[segments.length - 1];
  if (!lastSegment) {
    throw new Error(`Cannot derive a repository name from "${url}"`);
  }
  const derived = decodeURIComponent(lastSegment).replace(/\.git$/, "");
  if (!derived) {
    throw new Error(`Cannot derive a repository name from "${url}"`);
  }
  return derived;
}
