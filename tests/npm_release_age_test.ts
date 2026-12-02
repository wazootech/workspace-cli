import { test } from "node:test";
import assert from "node:assert/strict";
import { auditBunReleaseAge } from "@/bun-release-age.ts";
import type { ConfigFile } from "@/config-files.ts";
import { auditDependencyAge, firstPartyScopes } from "@/dependency-age.ts";

const scopes = new Set(["@wazootech"]);

function file(name: string, body: object | string, repo = "app"): ConfigFile {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  return { repo, file: name, text };
}

const delay = (excludes: string[]) =>
  file(
    "bunfig.toml",
    `[install]\nminimumReleaseAge = 86400\nminimumReleaseAgeExcludes = ${JSON.stringify(excludes)}\n`,
  );

const missing = (bunfig: ConfigFile, dependencies: Record<string, string>) =>
  auditBunReleaseAge(
    [bunfig],
    [file("package.json", { name: "app", dependencies })],
    scopes,
  ).map((f) => f.message.split(" ").at(-1));

const denoConfig = (
  imports: Record<string, string>,
  exclude: string[] = [],
) => ({
  repo: "app",
  file: "deno.json",
  config: { imports, minimumDependencyAge: { age: "P1D", exclude } },
});

test("npm names: a root package.json that is not private publishes its scope", () => {
  const found = firstPartyScopes(
    [],
    [],
    [
      file("package.json", { name: "@wazootech/sparql-engine" }),
      file("package.json", { name: "@private/app", private: true }),
      file("templates/a/package.json", { name: "@template/a" }),
      file("package.json", { name: "unscoped" }),
      file("package.json", "{ not json"),
    ],
  );
  assert.deepEqual([...found], ["@wazootech"]);
});

test("npm names: Bun needs the package name in the excludes", () => {
  const dependencies = { "@wazootech/worlds-sdk": "^0.11.3", zod: "^4" };
  assert.deepEqual(missing(delay([]), dependencies), ["@wazootech/worlds-sdk"]);
  assert.deepEqual(missing(delay(["@wazootech/worlds-sdk"]), dependencies), []);
});

test("npm names: an alias is judged by the package it installs", () => {
  assert.deepEqual(
    missing(delay([]), {
      engine: "npm:@wazootech/sparql-engine@0.5.8",
      "@wazootech/looks-first-party": "npm:zod@4",
    }),
    ["@wazootech/sparql-engine"],
  );
});

test("npm names: dependencies that skip the registry need no exclude", () => {
  assert.deepEqual(
    missing(delay([]), {
      "@wazootech/a": "workspace:*",
      "@wazootech/b": "file:../b",
      "@wazootech/c": "github:wazootech/c",
      "@wazootech/d": "https://example.com/d.tgz",
    }),
    [],
  );
});

test("npm names: Deno needs the npm specifier in the excludes", () => {
  const imports = {
    a: "npm:@wazootech/reasoner@^0.4.4",
    b: "npm:/@wazootech/tools@^1/memory",
    c: "npm:zod@4",
  };
  const entries = ["npm:@wazootech/reasoner", "npm:@wazootech/tools"];
  const found = auditDependencyAge([denoConfig(imports)], scopes);
  assert.deepEqual(
    found.map((f) => f.message.split(" ")[2]),
    entries,
  );
  assert.deepEqual(
    auditDependencyAge([denoConfig(imports, entries)], scopes),
    [],
  );
});

test("npm names: a jsr exclude does not exempt the npm package", () => {
  const config = denoConfig({ a: "npm:@wazootech/reasoner@^0.4.4" }, [
    "jsr:@wazootech/reasoner",
  ]);
  assert.equal(auditDependencyAge([config], scopes).length, 1);
});
