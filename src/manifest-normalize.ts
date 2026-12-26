import type { WorkspaceManifest } from "./types.ts";
import {
  normalizeEntries,
  type RawRepositoryEntry,
} from "./manifest-entries.ts";
import {
  assertShape,
  type WarningHandler,
  warnOnStderr,
} from "./manifest-shape.ts";
import { validateManifest } from "./manifest-validate.ts";
import { readTextFile } from "./runtime.ts";

/**
 * Raw manifest as produced by JSON parsing, true to these types only once
 * normalizeManifest has checked it. Repository entries are either shorthand
 * strings or objects; normalization resolves them into RepositoryEntry values.
 */
export interface RawManifest {
  schemaVersion?: number;
  owner?: string;
  host?: string;
  workspaceRoot?: string;
  repositoriesDir?: string;
  repositoriesDirectory?: string;
  workspacesDirectory?: string;
  repositories: RawRepositoryEntry[];
  workspaces?: RawRepositoryEntry[];
}

export function parseManifestText(
  manifestPath: string,
  raw: string,
): RawManifest {
  const extension = manifestPath
    .slice(manifestPath.lastIndexOf("."))
    .toLowerCase();
  if (extension !== ".json") {
    throw new Error(
      `Unsupported manifest format "${extension}" (supported: .json)`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Failed to parse manifest ${manifestPath}: ${message}`);
  }
  return parsed as RawManifest;
}

/**
 * Check a parsed manifest document against the schema, then normalize it into
 * a WorkspaceManifest. Expands shorthand repository entries — bare strings,
 * "owner/name" strings, and { name, owner } objects — against the manifest's
 * host (default github.com).
 */
export function normalizeManifest(
  doc: RawManifest,
  manifestPath: string,
  onWarning: WarningHandler = () => {},
): WorkspaceManifest {
  for (const warning of assertShape(doc, `Manifest ${manifestPath}`)) {
    onWarning(warning);
  }
  const context = { host: doc.host ?? "github.com", owner: doc.owner };
  const repositories = normalizeEntries(
    doc.repositories,
    context,
    `Manifest ${manifestPath}: repositories`,
  );
  const workspaces =
    doc.workspaces === undefined
      ? undefined
      : normalizeEntries(
          doc.workspaces,
          context,
          `Manifest ${manifestPath}: workspaces`,
        );
  return {
    schemaVersion: doc.schemaVersion,
    owner: doc.owner,
    host: doc.host,
    workspaceRoot: doc.workspaceRoot,
    repositoriesDir: doc.repositoriesDir ?? doc.repositoriesDirectory,
    repositoriesDirectory: doc.repositoriesDirectory,
    workspacesDirectory: doc.workspacesDirectory,
    repositories,
    workspaces,
  };
}

/**
 * Parse, normalize, and validate raw manifest text without touching the
 * filesystem. Used by manifest-editing commands to prove a rewritten
 * document is valid before it is written back.
 */
export function validateManifestText(
  raw: string,
  manifestPath: string,
  onWarning?: WarningHandler,
): WorkspaceManifest {
  const parsed = parseManifestText(manifestPath, raw);
  const normalized = normalizeManifest(parsed, manifestPath, onWarning);
  validateManifest(normalized);
  return normalized;
}

/**
 * loadManifest reads, checks and normalizes a manifest file. Problems that
 * don't make it unusable, such as an unknown field, go to `onWarning`.
 */
export async function loadManifest(
  manifestPath: string,
  onWarning: WarningHandler = warnOnStderr,
): Promise<WorkspaceManifest> {
  const raw = parseManifestText(manifestPath, await readTextFile(manifestPath));
  const manifest = normalizeManifest(raw, manifestPath, onWarning);
  validateManifest(manifest);
  return manifest;
}
