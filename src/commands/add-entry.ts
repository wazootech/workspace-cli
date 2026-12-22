import { BARE_DEFAULT_HOST, resolveRepository } from "@/resolve.ts";
import { validateRepositoryName } from "@/names.ts";
import {
  createMissingRemote,
  type CreateRunners,
} from "@/commands/add-remote.ts";
import type { CliOptions, EditRow } from "@/shared.ts";
import type { NewEntry } from "@/manifest-edit.ts";
import type { WorkspaceManifest } from "@/types.ts";

interface ResolvedEntry {
  entry: NewEntry;
  entryName: string;
  rows: EditRow[];
}

/** resolveEntry determines what add will write to the manifest. */
export async function resolveEntry(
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
    console.error(
      "Usage: wspace add [<name>] [--local] [--url <url>] [--name <n>]",
    );
    return undefined;
  }

  if (opts.visibility !== undefined && !opts.create) {
    console.error("--visibility is only valid together with --create");
    return undefined;
  }

  if (opts.local) {
    if (!tryValidateName(shorthand)) return undefined;
    return {
      entry: { kind: "local", name: shorthand },
      entryName: shorthand,
      rows: [],
    };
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
