import assert from "node:assert/strict";
import { rm, writeFile } from "node:fs/promises";
import { test } from "node:test";
import { join } from "@std/path";
import { Ajv2020 } from "ajv/dist/2020.js";
import { loadManifest } from "@/manifest.ts";
import { validateOwnerSegment, validateRepositoryName } from "@/names.ts";
import { makeTempDir, readText, runCli } from "./helpers.ts";

const url = "https://example.org/acme/a";

// ajv as others use it: its default strict mode refuses unknown keywords.
const SCHEMA = join(
  import.meta.dirname ?? ".",
  "../schema/manifest.schema.json",
);
const published = new Ajv2020({
  logger: { log: assert.fail, warn: assert.fail, error: assert.fail },
}).compile(JSON.parse(await readText(SCHEMA)));

/**
 * Load a manifest, returning its warnings or its error, and check that the
 * published schema agrees that it has a problem or has none.
 */
async function outcome(doc: unknown): Promise<string[] | string> {
  const result = await load(doc);
  const inCliOnly = /newer than supported|Set owner in|Duplicate/;
  if (!inCliOnly.test(String(result))) {
    assert.equal(published(doc), result.length === 0, JSON.stringify(doc));
  }
  return result;
}

async function load(doc: unknown): Promise<string[] | string> {
  const root = await makeTempDir();
  const file = join(root, "workspace.json");
  const warnings: string[] = [];
  const clean = (text: string) => text.replaceAll(file, "FILE");
  try {
    await writeFile(file, JSON.stringify(doc));
    await loadManifest(file, (...given) => {
      assert.equal(given.length, 1);
      warnings.push(clean(given[0]));
    });
    return warnings;
  } catch (error) {
    return clean((error as Error).message);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
const entry = (fields: object) => ({
  schemaVersion: 4,
  repositories: [{ name: "a", ...fields }],
});

test("the schema decides which sources an entry can have", async () => {
  const good = [
    { url },
    { url: "git@example.org:acme/a.git" },
    { owner: "acme" },
    { owner: "acme", host: "example.org" },
    { local: true },
    // An empty url beside an owner has always meant "expand the owner".
    { url: "", owner: "acme" },
  ];
  for (const fields of good) {
    assert.deepEqual(await outcome(entry(fields)), [], JSON.stringify(fields));
  }
  const at = "Manifest FILE: repositories[0]: ";
  const source = 'needs a name and a source: "url", "owner" or "local": true.';
  const withLocal = 'cannot be set on an entry with "local": true.';
  const bad: [object, string][] = [
    [{}, source],
    [{ name: undefined, url }, source],
    [{ url: "" }, '"url" must be a non-empty string.'],
    [{ url: 5 }, '"url" must be a non-empty string.'],
    [{ url, owner: "acme" }, '"url" and "owner" are mutually exclusive'],
    [{ owner: "a--b" }, '"owner" must be a non-empty string of letters'],
    [{ local: false }, '"local" must be true when present'],
    [{ local: true, url: "" }, `"url" ${withLocal}`],
    [{ local: true, owner: "acme" }, `"owner" ${withLocal}`],
    [{ local: true, host: "example.org" }, `"host" ${withLocal}`],
    [{ url, name: "a/b" }, '"name" must be 1 to 100 letters'],
  ];
  for (const [fields, message] of bad) {
    const shown = JSON.stringify(fields);
    const result = String(await outcome(entry(fields)));
    assert(result.startsWith(at + message), `${shown}: ${result}`);
  }
});

test("a manifest of the wrong shape is refused with its place", async () => {
  const cases: [unknown, string][] = [
    [null, "must be an object with a repositories array."],
    [[], "must be an object with a repositories array."],
    [{}, "must be an object with a repositories array."],
    [{ repositories: {} }, '"repositories" must be an array.'],
    [{ repositories: [], workspaces: null }, '"workspaces" must be an array.'],
    [
      { repositories: [], workspaceRoot: 5 },
      '"workspaceRoot" must be a string.',
    ],
    [
      { repositories: [], vaultDirectory: null },
      '"vaultDirectory" was removed',
    ],
    [{ repositories: [], owner: "" }, '"owner" must be a non-empty string'],
    [{ repositories: [null] }, "repositories[0]: must be a string such as"],
    [{ repositories: [], schemaVersion: 5 }, "schema version 5 is newer than"],
    [
      { repositories: [{ name: "a", url, tags: ["x", "a,b"] }] },
      'repositories[0].tags[1]: must be a non-empty string without commas. Found "a,b".',
    ],
  ];
  for (const [doc, message] of cases) {
    const result = String(await outcome(doc));
    assert(result.startsWith(`Manifest FILE: ${message}`), result);
  }
});

test("one error lists every problem and explains a misspelled field", async () => {
  const repositories = [{ name: "a", urls: url }, "a/b/c", { "~a/b": 1, url }];
  const lines = String(await outcome({ repositories })).split("\n  ");
  assert.equal(lines[0], "Manifest FILE:");
  assert.match(lines[1], /^repositories\[0\]: needs a name and a source/);
  assert.match(lines[2], /^repositories\[1\]: must be "repo" .*"a\/b\/c"\.$/);
  assert.match(lines[3], /^repositories\[2\]: needs a name and a source/);
  assert.match(lines[4], /^repositories\[0\]: "urls" .* Did you mean "url"\?$/);
  assert.match(lines[5], /^repositories\[2\]: "~a\/b" .* is ignored\.$/);
  assert.equal(lines.length, 6);

  // A clone URL in the wrong place may hold a password.
  const secret = await outcome({ repositories: ["https://u:pw@x.org/a"] });
  assert.match(String(secret), /use an object with name and url\.$/);
});

test("a problem names its entry past the tenth, beside a warning", async () => {
  const good = Array.from({ length: 12 }, (_, i) => `acme/r${i}`);
  const host = { name: "a", owner: "acme", host: "x/y" };
  const [warning] = await outcome({ repositories: [...good, host] });
  assert.match(warning, /^Manifest FILE: repositories\[12\]: "host" /);
  const lines = await outcome({ repositories: [host, { name: "b" }] });
  assert.match(String(lines), /\[1\]: needs a name[^]*\[0\]: "host" /);
  const ownerless = await outcome({ repositories: [...good, "bare"] });
  assert.match(String(ownerless), /repositories\[12\]: .*Set owner in/);
});

test("what 0.8.7 accepted against the schema still loads, with a warning", async () => {
  const cases: [object, RegExp][] = [
    [{ repositoriesDri: "x" }, /: "repositoriesDri" .*"repositoriesDir"\?$/],
    [{ Owner: "acme" }, /: "Owner" .* Did you mean "owner"\?$/],
    // The nearest name is a removed field, which would be bad advice.
    [{ vaultDirectorys: "x" }, /: "vaultDirectorys" .* is ignored\.$/],
    // The nearest name is a field that is already there.
    [
      { repositories: [{ name: "a", url, note: "x" }] },
      /: repositories\[0\]: "note" is not a known field and is ignored\.$/,
    ],
    [{ note: "x" }, /: "note" is not a known field and is ignored\.$/],
    [{ worktreesDirectory: "x" }, /: "worktreesDirectory" .*; remove it\.$/],
    [
      { repositories: [{ name: "a", owner: "acme", groups: ["x"] }] },
      /: repositories\[0\]: "groups" is no longer used .* use "tags"\.$/,
    ],
    [{ schemaVersion: "4" }, /: "schemaVersion" must be an integer\.$/],
    [{ schemaVersion: 0 }, /: "schemaVersion" must be >= 1\.$/],
    [{ $schema: 1 }, /: "\$schema" must be a string\.$/],
    [{ owner: "my_org" }, /: "owner" must be .* Found "my_org"\.$/],
    [{ host: null }, /: "host" must be a bare hostname/],
    [{ repositoriesDir: null }, /: "repositoriesDir" must be a string\.$/],
    [{ workspaceRoot: null }, /: "workspaceRoot" must be a string\.$/],
    [
      { repositories: [{ name: "a", owner: "acme", host: "https://x.org" }] },
      /: repositories\[0\]: "host" must be a bare hostname/,
    ],
    [
      { repositories: [{ name: "a", owner: "acme", host: 5 }] },
      /: repositories\[0\]: "host" must be a bare hostname/,
    ],
  ];
  for (const [fields, message] of cases) {
    const result = await outcome({ repositories: [], ...fields });
    assert(Array.isArray(result), String(result));
    assert.equal(result.length, 1, result.join("\n"));
    assert.match(result[0], message);
  }
});

test("names from the file are quoted, so they can't change the output", async () => {
  const odd = "5\n\u001b[31m\u009b\u202e";
  const shown = String.raw`"5\n\u001b[31m\u009b\u202e"`;
  const place = "Manifest FILE: repositories[0]: ";
  for (const [field, quoted] of [
    ["5", '"5"'],
    [odd, shown],
  ]) {
    const [warning] = await outcome(entry({ url, [field]: 1 }));
    assert(warning.startsWith(`${place}${quoted} is not a known`), warning);
  }
  const name = String(await outcome(entry({ name: odd, url })));
  assert(name.endsWith(`Found ${shown}.`), name);
  const owner = String(await outcome({ owner: odd, repositories: ["a"] }));
  assert(!/\p{Cc}/u.test(owner), owner);
});

test("a long tag with a comma is refused quickly", async () => {
  const tags = ["a".repeat(60_000) + ",", " ".repeat(60_000) + ","];
  const start = performance.now();
  for (const tag of tags) {
    const result = String(await load(entry({ url, tags: [tag] })));
    assert.match(result, /must be a non-empty string without commas/);
  }
  assert(performance.now() - start < 1000);
});

test("the schema and names.ts accept the same names", async () => {
  const accepts = (check: () => unknown) => {
    try {
      check();
      return true;
    } catch {
      return false;
    }
  };
  const long = (n: number) => "a".repeat(n);
  const names = [
    "a",
    ".github",
    "..",
    ".",
    "a..b",
    "a.git",
    "a.wiki",
    "a.gitx",
  ];
  names.push("-a", "a_b", "a b", "a\n", "é", "", long(100), long(101));
  for (const name of names) {
    const valid = accepts(() => validateRepositoryName(name));
    const shown = JSON.stringify(name);
    const object = await outcome(entry({ name, url }));
    assert.equal(Array.isArray(object), valid, `name: ${shown}`);
    const short = await outcome({ repositories: [`acme/${name}`] });
    assert.equal(Array.isArray(short), valid, `shorthand: ${shown}`);
  }
  const owners = ["a", "a-b", "a--b", "-a", "a-", "a_b", "a.b", "", "a\n"];
  owners.push(long(39), long(40));
  for (const owner of owners) {
    const valid = accepts(() => validateOwnerSegment(owner));
    const shown = JSON.stringify(owner);
    const object = await outcome(entry({ owner }));
    assert.equal(Array.isArray(object), valid, `owner: ${shown}`);
    const short = await outcome({ repositories: [`${owner}/a`] });
    assert.equal(Array.isArray(short), valid, `shorthand owner: ${shown}`);
  }
});

test("commands warn on stderr, and validate --strict fails", async (t) => {
  const root = await makeTempDir();
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "workspace.json");
  await writeFile(
    file,
    JSON.stringify({ repositories: [{ name: "a", local: true, tag: ["x"] }] }),
  );
  const cli = (...args: string[]) => runCli([...args, "--manifest", file]);
  const warning = `WARNING: Manifest ${file}: repositories[0]: "tag" is not a known field and is ignored. Did you mean "tags"?`;

  const valid = await cli("validate");
  assert.equal(valid.code, 0);
  assert.equal(valid.stderr.trim(), warning);
  assert.match(valid.stdout, /^Manifest valid: 1 repositories/);

  const strict = await cli("validate", "--strict");
  assert.equal(strict.code, 1);
  const summary = "Manifest not valid: 1 warning, and --strict allows none.";
  assert.equal(strict.stderr.trim(), `${warning}\n${summary}`);
  assert.equal(strict.stdout, "");

  // --deps still runs. It finds nothing here, and the failure stays.
  const plain = await cli("validate", "--deps");
  assert.equal(plain.code, 0);
  const both = await cli("validate", "--strict", "--deps");
  assert.equal(both.code, 1);
  assert.equal(both.stdout, plain.stdout.replace(/^Manifest valid.*\n/, ""));
  assert.notEqual(both.stdout, "");

  const check = await cli("check", "--json");
  assert.equal(check.stderr.trim(), warning);
  assert.equal(JSON.parse(check.stdout)[0].name, "a");

  const retire = await cli("retire", "missing", "--to", "history");
  assert.equal(retire.stderr.split("\n")[0].trim(), warning);

  await rm(file);
  const init = await cli("init", "--owner", "bad_owner");
  assert.equal(init.code, 2);
  assert.match(init.stderr, /Invalid repository owner: 'bad_owner'/);
  assert.equal((await cli("init", "--owner", "acme")).code, 0);
  assert.equal((await cli("validate", "--strict")).code, 0);
});
