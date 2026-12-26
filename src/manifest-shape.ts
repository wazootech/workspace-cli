/**
 * Check a manifest's shape with `src/manifest-schema.source.json`, which the
 * published JSON Schema is made from. It holds the rules and their messages;
 * this module says where each problem is and whether it stops the command.
 */
import { type SchemaError, validate } from "./generated/validate-manifest.js";
import { CURRENT_SCHEMA_VERSION } from "./manifest-discovery.ts";
import { closest } from "./closest.ts";
import { quote } from "./terminal-text.ts";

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

/**
 * Say where an error is, the way messages start: `repositories[0]: "tags" `.
 * In the pointer, a number is always an index, because no known field is named
 * with digits. An unknown field can have any name, so it is kept apart.
 */
function describePlace({ keyword, instancePath, params }: SchemaError): string {
  const isIndex = (part: string) => /^\d+$/.test(part);
  const path = instancePath.split("/").slice(1);
  let field: string | undefined;
  if (keyword === "additionalProperties") {
    field = String(params.additionalProperty);
  } else if (path.length > 0 && !isIndex(path[path.length - 1])) {
    field = path.pop();
  }
  const where = path
    .map((part) => (isIndex(part) ? `[${part}]` : `.${part}`))
    .join("")
    .slice(1);
  return (
    (where && `${where}: `) + (field === undefined ? "" : `${quote(field)} `)
  );
}

function explain({
  keyword,
  params,
  message,
  parentSchema,
  data,
}: SchemaError) {
  if (keyword === "additionalProperties") {
    // Neither a removed field nor one that is already there is a good guess.
    const known = Object.entries(parentSchema.properties ?? {})
      .filter(
        ([name, { removed }]) =>
          !removed && !Object.hasOwn(data as object, name),
      )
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
    ? `${text} Found ${quote(data)}.`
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
      const path = describePlace(error);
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
