import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { rm, writeFile } from "node:fs/promises";
import { join } from "@std/path";
import { parseCliArgs } from "@/cli-args.ts";
import type { GitRunner } from "@/git.ts";
import { makeTempDir } from "./helpers.ts";

/** raw is the manifest every test starts from. */
export const raw = `{
  "owner": "acme",
  "repositories": [
    "keep",
    {"name":"demo", "url":"git@github.com:team/project.git"}
  ]
}`;
const source = "team/project";
const destination = "history/project";

/** GitHub is a fake `gh` that keeps the state of one repository. */
export class GitHub implements GitRunner {
  writes: string[] = [];
  archived = false;
  moved = false;
  admin = true;
  occupied = false;
  rejectArchived = false;
  fail = false;
  id = 7;
  wrongDestination = false;
  missingOrg = false;
  checkedRedirect = false;
  /** renamedTo makes the source redirect to another repository name. */
  renamedTo?: string;
  /** pending accepts the transfer without ever finishing it. */
  pending = false;
  /** ignoreArchive accepts a request to archive without doing it. */
  ignoreArchive = false;
  /** failArchive refuses to archive, but not to unarchive. */
  failArchive = false;
  /** onTransfer runs when GitHub accepts the transfer. */
  onTransfer = async () => {};
  /** destinationLookups counts how often the destination was read. */
  destinationLookups = 0;
  async run(args: string[]) {
    assert.deepEqual(args.slice(0, 3), ["api", "--hostname", "github.com"]);
    const [, , , path, , method, , field] = args;
    const ok = (body: unknown) => ({
      code: 0,
      stdout: JSON.stringify(body),
      stderr: "",
    });
    const error = (stderr: string) => ({ code: 1, stdout: "", stderr });
    if (method) this.writes.push(`${method} ${path} ${field}`);
    if (this.moved && path === "repos/" + source) this.checkedRedirect = true;
    if (path === "orgs/history" && this.missingOrg)
      return error("gh: Not Found (HTTP 404)");
    if (path === "orgs/history") return ok({ login: "history" });
    if (path === `repos/${destination}` && !method) this.destinationLookups++;
    if (path === `repos/${destination}` && !this.moved && !this.occupied)
      return error("gh: Not Found (HTTP 404)");
    if (method === "POST") {
      if (this.rejectArchived && this.archived)
        return error("gh: Cannot transfer an archived repository (HTTP 422)");
      if (this.fail) return error("gh: transfer denied (HTTP 403)");
      this.moved = !this.pending;
      await this.onTransfer();
      return ok({});
    }
    if (method === "PATCH") {
      if (this.failArchive && field === "archived=true")
        return error("gh: archive denied (HTTP 403)");
      if (!this.ignoreArchive) this.archived = field === "archived=true";
    }
    return ok({
      id:
        this.wrongDestination && path === "repos/" + destination ? 31 : this.id,
      full_name: this.moved ? destination : (this.renamedTo ?? source),
      archived: this.archived,
      has_pages: true,
      private: true,
      permissions: { admin: this.admin },
    });
  }
}

/** setup writes the manifest and parses a retire command for it. */
export async function setup(t: TestContext, ...flags: string[]) {
  const root = await makeTempDir();
  t.after(() => rm(root, { recursive: true, force: true }));
  // A changed copy of the source (mutation tests) must not reach the real GitHub.
  const { fetch: before } = globalThis;
  globalThis.fetch = Object.assign(
    async () => assert.fail("unexpected request"),
    before,
  );
  t.after(() => {
    globalThis.fetch = before;
  });
  const file = join(root, "workspace.json");
  await writeFile(file, raw);
  const opts = parseCliArgs([
    "retire",
    "demo",
    "--to",
    "history",
    "--manifest",
    file,
    ...flags,
  ]);
  return { file, opts, gh: new GitHub() };
}

/** unexpected fails a test that asks for confirmation. */
export const unexpected = async (): Promise<boolean> =>
  assert.fail("unexpected confirmation");
