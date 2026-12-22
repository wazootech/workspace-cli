import assert from "node:assert/strict";
import { test } from "node:test";
import { Ajv2020 } from "ajv/dist/2020.js";
import { join } from "@std/path";
import { validateManifestText } from "@/manifest.ts";
import { readText } from "./helpers.ts";

const SCHEMA = join(
  import.meta.dirname ?? ".",
  "../schema/manifest.schema.json",
);

test("the schema and the CLI accept the same sources for an entry", async () => {
  const ajv = new Ajv2020({ strict: false, validateFormats: false });
  const inSchema = ajv.compile(JSON.parse(await readText(SCHEMA)));
  const accepts = (doc: unknown) => {
    try {
      validateManifestText(JSON.stringify(doc), "workspace.json");
      return true;
    } catch {
      return false;
    }
  };

  const url = "https://example.org/acme/a";
  const cases: [Record<string, unknown>, boolean][] = [
    [{ url }, true],
    [{ owner: "acme" }, true],
    [{ owner: "acme", host: "example.org" }, true],
    [{ local: true }, true],
    // An empty url beside an owner has always meant "expand the owner".
    [{ url: "", owner: "acme" }, true],
    [{}, false],
    [{ url: "" }, false],
    [{ url, owner: "acme" }, false],
    [{ local: false }, false],
    [{ local: true, url }, false],
    [{ local: true, url: "" }, false],
    [{ local: true, owner: "acme" }, false],
    [{ local: true, owner: "acme", url: "" }, false],
    [{ local: true, host: "example.org" }, false],
  ];
  for (const [source, valid] of cases) {
    const entry = { name: "a", ...source };
    const doc = { schemaVersion: 4, repositories: [entry] };
    const shown = JSON.stringify(entry);
    assert.equal(inSchema(doc), valid, `schema: ${shown}`);
    assert.equal(accepts(doc), valid, `CLI: ${shown}`);
  }
});
