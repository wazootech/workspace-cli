/**
 * check-package.ts — Install the npm package into an empty project and use it
 * the way a stranger would: on Node, Bun and Deno, with `npx` and `bunx`.
 *
 *     bun scripts/check-package.ts                                  # pack this checkout
 *     bun scripts/check-package.ts wazootech-workspace-0.8.5.tgz    # a packed file
 *     bun scripts/check-package.ts @wazootech/workspace@0.8.5       # from npm
 */

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { capture, type Result } from "./capture.ts";

const NAME = "@wazootech/workspace";
const BIN = { wspace: "bin/wspace.js" };
const EXPORTS = [".", "./cli"];
const REQUIRED = [
  "LICENSE",
  "README.md",
  "THIRD_PARTY_NOTICES.md",
  "schema/manifest.schema.json",
];
const IMPORT =
  /^\s*(?:import|export)\b(?:[^"'`;]*?\bfrom)?\s*["']([^"']+)["'];?$/gm;

const temp = await mkdtemp(join(tmpdir(), "wspace-package-"));
const project = join(temp, "project");
const empty = join(temp, "empty");
const run = (command: string, ...args: string[]) =>
  capture(command, args, project);
const succeed = (result: Result) => {
  assert.equal(result.code, 0, `${result.command}\n${result.output}`);
  return result.stdout;
};

/** The file or registry version to install. Packs this checkout by default. */
function target(): string {
  const given = process.argv[2];
  if (given) return existsSync(given) ? resolve(given) : given;
  const pack = ["pack", "--pack-destination", temp];
  const packed = succeed(capture("npm", pack, process.cwd()));
  return join(temp, packed.split("\n").at(-1)!);
}

/** Nothing in the package may need TypeScript, an alias or the JSR registry. */
async function checkFiles(root: string): Promise<void> {
  assert(!existsSync(join(root, "skills/wspace")), "unexpected wspace skill");
  for (const file of REQUIRED) assert(existsSync(join(root, file)), file);
  for (const name of await readdir(join(root, "dist"))) {
    assert.match(name, /\.(js|d\.ts)$/);
    const text = await readFile(join(root, "dist", name), "utf8");
    for (const [, specifier] of text.matchAll(IMPORT)) {
      assert.match(specifier!, /^(node:|\.\/)/, `${name}: ${specifier}`);
    }
  }
}

/** Every export loads with the same names everywhere, and its types resolve. */
async function checkExports(subpaths: string[]): Promise<void> {
  const specifiers = subpaths.map((s) => NAME + s.slice(1));
  const load = specifiers
    .map((s) => `console.log(Object.keys(await import("${s}")).sort().join());`)
    .join("\n");
  await writeFile(join(project, "load.mjs"), load);
  const node = succeed(run("node", "load.mjs"));
  assert.equal(node.split("\n").filter(Boolean).length, specifiers.length);
  assert.equal(succeed(run("bun", "load.mjs")), node);
  assert.equal(succeed(run("deno", "run", "-A", "load.mjs")), node);

  const types = specifiers.map(
    (s, i) => `import * as m${i} from "${s}"; void m${i};`,
  );
  await writeFile(join(project, "types.ts"), types.join("\n"));
  const flags = "--noEmit --strict --module nodenext --target es2022".split(
    " ",
  );
  succeed(run("npx", "--no-install", "tsc", ...flags, "types.ts"));
}

/** `wspace` answers, and reports failure, through every way of running it. */
async function checkCommand(spec: string): Promise<void> {
  const deno = ["deno", "run", "-A", "--minimum-dependency-age=0"];
  const onRegistry = !existsSync(spec);
  // From the empty folder nothing is installed, so these fetch the package.
  const ways: [cwd: string, ...command: string[]][] = [
    [empty, "npx", "--yes", `--package=${spec}`, "wspace"],
    [empty, "bunx", "--package", spec, "wspace"],
    [project, "npx", "--no-install", "wspace"],
    [project, "bun", `node_modules/${NAME}/bin/wspace.js`],
    [project, ...deno, `npm:${NAME}`],
    [project, ...deno, `npm:${NAME}/cli`],
  ];
  if (onRegistry) ways.push([empty, ...deno, `npm:${spec}`]);
  for (const [cwd, command, ...args] of ways) {
    const valid = succeed(capture(command!, [...args, "validate"], cwd));
    assert.match(valid, /Manifest valid: 0 repositories, 0 workspaces\./);
    const unknown = capture(command!, [...args, "no-such-command"], cwd);
    assert.match(unknown.output, /Unknown or missing command/);
    assert.notEqual(unknown.code, 0, `${unknown.command} hid the failure`);
    console.log(`ok: ${[command, ...args].join(" ").replace(temp, "")}`);
  }
}

try {
  for (const folder of [project, empty]) {
    await mkdir(folder);
    const manifest = { schemaVersion: 4, repositories: [], workspaces: [] };
    await writeFile(join(folder, "workspace.json"), JSON.stringify(manifest));
  }
  const spec = target();
  await writeFile(join(project, "package.json"), '{"private":true}');
  const tools = ["typescript@5.9"];
  // npm reuses a listing for 5 minutes, so a retry would miss a new version.
  const flags = ["--prefer-online", "--no-audit", "--no-fund"];
  succeed(run("npm", "install", ...flags, spec, ...tools));
  const root = join(project, "node_modules", NAME);
  const manifest = JSON.parse(
    await readFile(join(root, "package.json"), "utf8"),
  ) as { version: string; bin: unknown; exports: object };
  // A `wspace` elsewhere on this machine could answer for a missing command.
  assert.deepEqual(manifest.bin, BIN);
  assert.deepEqual(Object.keys(manifest.exports), EXPORTS);
  await checkFiles(root);
  await checkExports(EXPORTS);
  await checkCommand(spec);
  console.log(`${NAME} ${manifest.version} works on Node, Bun and Deno.`);
} finally {
  await rm(temp, { recursive: true, force: true });
}
