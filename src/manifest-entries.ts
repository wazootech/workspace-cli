import { type Repository, resolveRepository } from "./resolve.ts";
import { escapeControls } from "./terminal-text.ts";
import type { RepositoryEntry, WorkspaceContext } from "./types.ts";

/** Raw repository entry that passed the schema: a shorthand string or object. */
export type RawRepositoryEntry =
  | string
  | (Pick<RepositoryEntry, "name" | "local" | "url" | "description" | "tags"> &
      Pick<Repository, "owner" | "host">);

function resolveEntry(
  context: WorkspaceContext,
  entry: string | Repository,
  at: string,
): RepositoryEntry {
  try {
    return resolveRepository(context, entry);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${at}: ${escapeControls(message)}`);
  }
}

function normalizeEntry(
  entry: RawRepositoryEntry,
  context: WorkspaceContext,
  at: string,
): RepositoryEntry {
  if (typeof entry === "string") {
    return resolveEntry(context, entry, at);
  }
  const { name, local, url, owner, host, description, tags } = entry;
  const metadata: Pick<RepositoryEntry, "description" | "tags"> = {};
  if (description !== undefined) metadata.description = description;
  if (tags !== undefined) metadata.tags = tags.map((tag) => tag.trim());
  if (local) return { name, local, ...metadata };
  if (owner === undefined) return { name, url, ...metadata };
  const repository = resolveEntry(
    context,
    // A host that isn't a string only warns, and has always been ignored.
    { name, owner, host: typeof host === "string" ? host : undefined },
    at,
  );
  return { ...repository, ...metadata };
}

export function normalizeEntries(
  entries: RawRepositoryEntry[],
  context: WorkspaceContext,
  collection: string,
): RepositoryEntry[] {
  return entries.map((entry, index) =>
    normalizeEntry(entry, context, `${collection}[${index}]`),
  );
}
