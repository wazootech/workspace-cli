/**
 * The Deno side of `wspace validate --deps` (Bun: `bun-release-age.ts`).
 *
 * Deno 2.9 refuses to install a JSR or npm release younger than
 * `minimumDependencyAge` (24 hours by default). For packages this workspace
 * publishes itself, that delay either fails CI loudly (exact pins) or silently
 * resolves a caret range to the previous release. The workspace standard is to
 * keep the delay for third-party dependencies and exempt first-party packages
 * by name:
 *
 * ```json
 * "minimumDependencyAge": { "age": "P1D", "exclude": ["jsr:@wazoo/reasoner"] }
 * ```
 *
 * A package is first-party when some checked-out repo publishes a `name` in the
 * same scope: from its `jsr.json` or `deno.json` (JSR), or from a root
 * `package.json` that is not `private` (npm). `exclude` takes exact package
 * names with their registry prefix, so every imported first-party package must
 * be listed.
 */

import { parse as parseJsonc } from "@std/jsonc";
import { type ConfigFile, collectConfigFiles } from "./config-files.ts";
import { parseObject } from "./parse-object.ts";

/** One parsed `deno.json` / `deno.jsonc` found inside a repository checkout. */
export interface DenoConfigFile {
  repo: string;
  /** Path relative to the repository root, with forward slashes. */
  file: string;
  config: Record<string, unknown>;
}

export interface DependencyAgeFinding {
  repo: string;
  file: string;
  kind: "zero-age" | "missing-exclude";
  message: string;
}

const CONFIG_NAME = /^deno\.jsonc?$/;

/** Find and parse every Deno config under `repoPaths` (`name` → checkout dir). */
export async function collectDenoConfigs(
  repoPaths: Map<string, string>,
): Promise<DenoConfigFile[]> {
  const files = await collectConfigFiles(repoPaths, CONFIG_NAME);
  return files.flatMap(({ repo, file, text }) => {
    const config = parseObject(text, parseJsonc);
    return config ? [{ repo, file, config }] : [];
  });
}

/**
 * The name a root `package.json` publishes to npm. Nested manifests are
 * fixtures, templates and vendored code as often as packages, so they do not
 * make a scope ours.
 */
function npmPublishedName({ file, text }: ConfigFile): unknown {
  if (file !== "package.json") return undefined;
  const manifest = parseObject(text, JSON.parse);
  return manifest?.["private"] === true ? undefined : manifest?.["name"];
}

/** The scopes this workspace publishes, from each manifest's `name`. */
export function firstPartyScopes(
  configs: DenoConfigFile[],
  jsrManifests: ConfigFile[] = [],
  npmManifests: ConfigFile[] = [],
): Set<string> {
  const names = [
    ...configs.map(({ config }) => config.name),
    ...jsrManifests.map(({ text }) => parseObject(text, JSON.parse)?.["name"]),
    ...npmManifests.map(npmPublishedName),
  ];
  const scopes = new Set<string>();
  for (const name of names) {
    const scope = typeof name === "string" ? scopeOf(name) : undefined;
    if (scope) scopes.add(scope);
  }
  return scopes;
}

/** `jsr:@scope/name…` or `npm:@scope/name…`, without a version or subpath. */
const REGISTRY_SPECIFIER = /^((?:jsr|npm):\/?(@[^/@]+\/[^/@]+))/;

function scopeOf(packageName: string): string | undefined {
  return /^(@[^/]+)\//.exec(packageName)?.[1];
}

function isZeroAge(value: unknown): boolean {
  if (value === 0 || value === "0") return true;
  if (typeof value === "object" && value !== null) {
    const age = (value as { age?: unknown }).age;
    return age === 0 || age === "0";
  }
  return false;
}

function excludedNames(value: unknown): Set<string> {
  const names = new Set<string>();
  if (typeof value === "object" && value !== null) {
    const exclude = (value as { exclude?: unknown }).exclude;
    if (Array.isArray(exclude)) {
      for (const item of exclude) {
        if (typeof item === "string") names.add(item);
      }
    }
  }
  return names;
}

/** Apply the rule to already-parsed configs. Pure; no I/O. */
export function auditDependencyAge(
  configs: DenoConfigFile[],
  scopes: Set<string> = firstPartyScopes(configs),
): DependencyAgeFinding[] {
  const findings: DependencyAgeFinding[] = [];
  for (const { repo, file, config } of configs) {
    const age = config.minimumDependencyAge;
    if (isZeroAge(age)) {
      findings.push({
        repo,
        file,
        kind: "zero-age",
        message:
          "minimumDependencyAge is 0, which disables the delay for every dependency; " +
          'use {"age": "P1D", "exclude": [...]} to exempt first-party packages only',
      });
    }

    const imports = config.imports;
    if (typeof imports !== "object" || imports === null) continue;
    const excluded = excludedNames(age);
    const missing = new Set<string>();
    for (const specifier of Object.values(imports)) {
      if (typeof specifier !== "string") continue;
      const [, matched, name] = REGISTRY_SPECIFIER.exec(specifier) ?? [];
      if (!matched || !name || config.name === name) continue;
      const entry = matched.replace(":/", ":");
      const scope = scopeOf(name);
      if (scope && scopes.has(scope) && !excluded.has(entry)) {
        missing.add(entry);
      }
    }
    // A zero age already exempts everything; the zero-age finding covers it.
    if (isZeroAge(age)) continue;
    for (const name of [...missing].sort()) {
      findings.push({
        repo,
        file,
        kind: "missing-exclude",
        message: `imports first-party ${name} but minimumDependencyAge.exclude does not list it`,
      });
    }
  }
  return findings;
}
