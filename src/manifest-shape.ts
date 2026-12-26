/**
 * Check a manifest's shape with the published JSON Schema,
 * `schema/manifest.schema.json`. The schema holds the rules and their messages;
 * this module says where each problem is and whether it stops the command.
 */
import { type SchemaError, validate } from "./generated/validate-manifest.js";
import { CURRENT_SCHEMA_VERSION } from "./manifest-discovery.ts";
import { closest } from "./closest.ts";

/** WarningHandler receives each problem that doesn't stop a command. */
export type WarningHandler = (message: string) => void;

/** warnOnStderr is the default WarningHandler. */
export function warnOnStderr(message: string): void {
  console.error(`WARNING: ${message}`);
}

const DIRECTORIES =
  /^\/(workspaceRoot|repositoriesDir|repositoriesDirectory|workspacesDirectory)$/;

/**
 * Releases up to 0.8.7 accepted what these rules refuse, so breaking one only
 * warns: an upgrade must not refuse a manifest that worked before.
 */
function isWarning(error: SchemaError): boolean {
  const { keyword, instancePath, data, parentSchema } = error;
  if (keyword === "additionalProperties" || parentSchema.deprecated) {
    return true;
  }
  if (/^\/(\$schema|schemaVersion)$/.test(instancePath)) return true;
  // An owner that no entry uses was never checked, nor was an entry's host.
  if (instancePath === "/owner") return /^(pattern|maxLength)$/.test(keyword);
  if (/^\/\w+\/\d+\/host$/.test(instancePath)) return keyword !== "not";
  // null has always meant the default here.
  const optional = instancePath === "/host" || DIRECTORIES.test(instancePath);
  return data === null && optional;
}

/** Path to the value or missing field an error is about. */
function pathOf(error: SchemaError): string[] {
  const path = error.instancePath
    .split("/")
    .slice(1)
    .map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~"));
  if (error.keyword === "additionalProperties") {
    path.push(String(error.params.additionalProperty));
  }
  return path;
}

/** Write a path the way messages start: `repositories[0]: "tags" `. */
function describePath(path: string[]): string {
  const isIndex = (part: string) => /^\d+$/.test(part);
  const last = path.at(-1);
  const field = last !== undefined && !isIndex(last) ? last : undefined;
  const parents = field === undefined ? path : path.slice(0, -1);
  const where = parents
    .map((part) => (isIndex(part) ? `[${part}]` : `.${part}`))
    .join("")
    .slice(1);
  return (where && `${where}: `) + (field === undefined ? "" : `"${field}" `);
}

function explain({
  keyword,
  params,
  message,
  parentSchema,
  data,
}: SchemaError) {
  if (keyword === "additionalProperties") {
    const known = Object.entries(parentSchema.properties ?? {})
      .filter(([, property]) => !property.not)
      .map(([name]) => name);
    const guess = closest(String(params.additionalProperty), known);
    return `is not a known field and is ignored.${guess ? ` Did you mean "${guess}"?` : ""}`;
  }
  // ajv writes "must be string".
  const grammatical = message
    .replace(/^must be (?=integer|array)/, "must be an ")
    .replace(/^must be (?=string)/, "must be a ");
  const text = parentSchema.errorMessage ?? `${grammatical}.`;
  // Never quote what may be a clone URL: it can hold a password.
  const quotable = /^(pattern|maxLength)$/.test(keyword);
  return quotable && !/[:@]/.test(String(data))
    ? `${text} Found ${JSON.stringify(data)}.`
    : text;
}

/** Problems in a manifest, each starting with its place in the file. */
interface ShapeProblems {
  errors: string[];
  warnings: string[];
}

/** findProblems lists what the schema refuses, one problem per place. */
function findProblems(manifest: unknown): ShapeProblems {
  const problems: ShapeProblems = { errors: [], warnings: [] };
  if (validate(manifest)) return problems;
  // ajv adds an "if" error on top of the errors of the branch it chose.
  const found = (validate.errors ?? []).filter(
    ({ keyword }) => keyword !== "if",
  );
  const seen = new Set<string>();
  for (const group of ["errors", "warnings"] as const) {
    for (const error of found) {
      if (isWarning(error) !== (group === "warnings")) continue;
      const path = describePath(pathOf(error));
      if (seen.has(path)) continue;
      seen.add(path);
      problems[group].push(path + explain(error));
    }
  }
  return problems;
}

/**
 * assertShape throws one error that lists every problem in a manifest, and
 * returns the warnings when nothing stops the command. `label` names the
 * manifest at the start of each message.
 */
export function assertShape(manifest: unknown, label: string): string[] {
  const version = (manifest as { schemaVersion?: unknown } | null)
    ?.schemaVersion;
  // The schema can't say this: it describes every version, not this release.
  if (Number(version) > CURRENT_SCHEMA_VERSION) {
    throw new Error(
      `${label}: schema version ${version} is newer than supported (${CURRENT_SCHEMA_VERSION}). Update wspace to read it.`,
    );
  }
  const { errors, warnings } = findProblems(manifest);
  if (errors.length === 1 && warnings.length === 0) {
    throw new Error(`${label}: ${errors[0]}`);
  }
  if (errors.length > 0) {
    // An unknown field is often the reason a required one is missing.
    throw new Error([`${label}:`, ...errors, ...warnings].join("\n  "));
  }
  return warnings.map((warning) => `${label}: ${warning}`);
}
