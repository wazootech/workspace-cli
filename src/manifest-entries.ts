import { type Repository, resolveRepository } from "./resolve.ts";
import type { RepositoryEntry, WorkspaceContext } from "./types.ts";

/** Raw repository entry — shorthand string or unvalidated object. */
export type RawRepositoryEntry = string | Record<string, unknown>;

function resolveEntry(
  context: WorkspaceContext,
  entry: string | Repository,
  at: string,
): RepositoryEntry {
  try {
    return resolveRepository(context, entry);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${at}: ${message}`);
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
  const { description } = entry;
  if (description !== undefined && typeof description !== "string") {
    throw new Error(`${at}: "description" must be a string when present.`);
  }
  const metadata = description === undefined ? {} : { description };
  const name = typeof entry.name === "string" ? entry.name : "";
  if (entry.owner === undefined) {
    return {
      name,
      url: typeof entry.url === "string" ? entry.url : "",
      ...metadata,
    };
  }
  if (entry.url !== undefined && entry.url !== "") {
    throw new Error(
      `${at} sets both "url" and "owner"; they are mutually exclusive - use "url" for an explicit clone target or "owner" to expand against the host.`,
    );
  }
  if (typeof entry.owner !== "string" || entry.owner === "") {
    throw new Error(`${at}: "owner" must be a non-empty string.`);
  }
  const repository = resolveEntry(
    context,
    {
      name,
      host: typeof entry.host === "string" ? entry.host : undefined,
      owner: entry.owner,
      url: typeof entry.url === "string" ? entry.url : undefined,
    },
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
