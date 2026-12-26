import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { writeFile } from "node:fs/promises";
import process from "node:process";
import { parseCliArgs } from "@/cli-args.ts";
import { run } from "@/commands/retire.ts";
import { removeCommand } from "@/retire-recovery.ts";
import { readText } from "./helpers.ts";
import { raw, setup, unexpected } from "./retire_helpers.ts";

/** setTerminal decides whether a stream looks like a terminal during one test. */
function setTerminal(
  t: TestContext,
  stream: NodeJS.ReadStream | NodeJS.WriteStream,
  isTTY: boolean,
) {
  const before = Object.getOwnPropertyDescriptor(stream, "isTTY");
  Object.defineProperty(stream, "isTTY", { value: isTTY, configurable: true });
  t.after(() => {
    if (before) Object.defineProperty(stream, "isTTY", before);
    else Reflect.deleteProperty(stream, "isTTY");
  });
}

/** skipWaiting makes every timer fire at once and returns the requested delays. */
function skipWaiting(t: TestContext): number[] {
  const { setTimeout: before } = globalThis;
  const delays: number[] = [];
  globalThis.setTimeout = ((callback: () => void, delay: number) => {
    delays.push(delay);
    return before(callback, 0);
  }) as typeof setTimeout;
  t.after(() => {
    globalThis.setTimeout = before;
  });
  return delays;
}

/** failure runs a command that must fail and returns its message. */
async function failure(command: Promise<number>): Promise<string> {
  try {
    await command;
  } catch (error) {
    assert(error instanceof Error);
    return error.message;
  }
  return assert.fail("the command succeeded");
}

for (const [stdin, stderr] of [
  [false, false],
  [false, true],
  [true, false],
])
  test(`without -y, retire stops unless input and output are a terminal (${stdin}, ${stderr})`, async (t) => {
    const { file, opts, gh } = await setup(t);
    setTerminal(t, process.stdin, stdin);
    setTerminal(t, process.stderr, stderr);
    const message = await failure(run(opts, gh));
    assert.match(message, /needs a person's approval/);
    assert.match(message, /-y only after they approve/);
    assert.deepEqual(gh.writes, []);
    assert.equal(await readText(file), raw);
  });

test("a source renamed outside the destination asks for a new URL", async (t) => {
  const { file, opts, gh } = await setup(t, "-y");
  gh.renamedTo = "team/renamed";
  const message = await failure(run(opts, gh, unexpected));
  assert.match(message, /team\/project has moved to team\/renamed/);
  assert.match(message, /Update its URL in the manifest/);
  assert.doesNotMatch(message, /wspace remove|gh repo/);
  assert.deepEqual(gh.writes, []);
  assert.equal(await readText(file), raw);
});

test("a source already in the destination says how to finish", async (t) => {
  const { file, opts, gh } = await setup(t, "-y");
  gh.renamedTo = "History/project";
  const message = await failure(run(opts, gh, unexpected));
  assert.match(message, /`gh repo archive github\.com\/History\/project`/);
  assert(message.includes(`\`${removeCommand("demo", file)}\``), message);
  assert.deepEqual(gh.writes, []);
});

test("the suggested command repeats --manifest and quotes the path", () => {
  assert.equal(removeCommand("demo"), "wspace remove demo");
  assert.equal(
    removeCommand("demo", "/a/workspace.json"),
    "wspace remove demo --manifest /a/workspace.json",
  );
  assert.equal(
    removeCommand("demo", "C:\\my work\\workspace.json"),
    'wspace remove demo --manifest "C:\\my work\\workspace.json"',
  );
  const { manifestPath } = parseCliArgs([
    "remove",
    "demo",
    "--manifest",
    "a b",
  ]);
  assert.equal(manifestPath, "a b");
});

test("a pending transfer of an archived repository says to check again", async (t) => {
  const { opts, gh } = await setup(t, "-y");
  gh.archived = true;
  gh.pending = true;
  skipWaiting(t);
  const message = await failure(run(opts, gh, unexpected));
  assert.match(message, /it is archived/);
  assert.match(message, /check again before retrying/);
  assert.match(message, /`gh repo unarchive github\.com\/team\/project`/);
});

test("the original error is reported when the state lookup fails", async (t) => {
  const { file, opts, gh } = await setup(t, "-y");
  gh.fail = true;
  const answer = gh.run.bind(gh);
  let lookups = 0;
  gh.run = async (args) => {
    // Two writes are the archive and the refused transfer.
    if (gh.writes.length < 2) return await answer(args);
    lookups++;
    return { code: 1, stdout: "", stderr: "gh: offline" };
  };
  const message = await failure(run(opts, gh, unexpected));
  assert.match(message, /transfer denied/);
  assert.match(message, /Check ownership and archive status/);
  assert.doesNotMatch(message, /offline/);
  assert.equal(lookups, 1);
  assert.equal(await readText(file), raw);
});

test("a transfer that never finishes stops after ten checks", async (t) => {
  const { file, opts, gh } = await setup(t, "-y");
  gh.pending = true;
  const delays = skipWaiting(t);
  const message = await failure(run(opts, gh, unexpected));
  assert.match(message, /Transfer or archive not confirmed/);
  assert.match(message, /still in its original organization, and it is/);
  assert.match(message, /can take a few minutes/);
  assert.deepEqual(delays, Array(9).fill(1000));
  // One check before the transfer, ten after it, and one for the message.
  assert.equal(gh.destinationLookups, 12);
  assert.equal(await readText(file), raw);
});

test("the manifest stays when the moved repository is not archived", async (t) => {
  const { file, opts, gh } = await setup(t, "-y");
  gh.ignoreArchive = true;
  skipWaiting(t);
  const message = await failure(run(opts, gh, unexpected));
  assert.match(message, /Transfer or archive not confirmed/);
  assert.match(message, /The transfer succeeded/);
  assert.match(
    message,
    /`gh repo archive github\.com\/history\/project`, then remove/,
  );
  assert.match(message, /`wspace remove demo --manifest .*workspace\.json"?`/);
  assert.equal(await readText(file), raw);
});

test("a changed archive status invalidates the confirmation", async (t) => {
  const { opts, gh } = await setup(t);
  const command = run(opts, gh, async () => {
    gh.archived = true;
    return true;
  });
  assert.match(await failure(command), /changed during confirmation/);
  assert.deepEqual(gh.writes, []);
});

test("a refused transfer says that the repository is archived and not moved", async (t) => {
  const { file, opts, gh } = await setup(t, "-y");
  gh.fail = true;
  const message = await failure(run(opts, gh, unexpected));
  assert.match(message, /HTTP 403/);
  assert.match(message, /team\/project is still in its original organization/);
  assert.match(message, /it is archived/);
  assert.match(message, /`gh repo unarchive github\.com\/team\/project`/);
  assert.equal(await readText(file), raw);
});

test("a refused archive says that nothing changed", async (t) => {
  const { opts, gh } = await setup(t, "-y");
  gh.failArchive = true;
  const message = await failure(run(opts, gh, unexpected));
  assert.match(message, /archive denied/);
  assert.match(message, /it is not archived/);
  assert.doesNotMatch(message, /unarchive/);
});

test("a repository that could not be archived again says so", async (t) => {
  const { opts, gh } = await setup(t, "-y");
  gh.archived = true;
  gh.rejectArchived = true;
  gh.fail = true;
  gh.failArchive = true;
  const message = await failure(run(opts, gh, unexpected));
  assert.match(message, /transfer denied/);
  assert.match(message, /it is no longer archived/);
  assert.match(message, /`gh repo archive github\.com\/team\/project`/);
});

for (const change of [{ id: 8 }, { renamedTo: "elsewhere/project" }])
  test(`a source that changed during the transfer (${Object.keys(change)}) asks for a manual check`, async (t) => {
    const { opts, gh } = await setup(t, "-y");
    gh.pending = true;
    gh.onTransfer = async () => {
      Object.assign(gh, change);
    };
    skipWaiting(t);
    const message = await failure(run(opts, gh, unexpected));
    assert.match(message, /Check ownership and archive status/);
    assert.doesNotMatch(message, /still in its original/);
  });

test("a failed manifest edit after the transfer says how to finish", async (t) => {
  const { file, opts, gh } = await setup(t, "-y");
  gh.onTransfer = () => writeFile(file, raw + "\n");
  const message = await failure(run(opts, gh, unexpected));
  assert.match(message, /Manifest changed/);
  assert.match(message, /team\/project is now history\/project/);
  assert.match(message, /`wspace remove demo --manifest .*workspace\.json"?`/);
  assert.doesNotMatch(message, /gh repo archive/);
  assert.equal(await readText(file), raw + "\n");

  // Running it again must give the same advice.
  assert.match(
    await failure(run(opts, gh, unexpected)),
    /`wspace remove demo --manifest .*workspace\.json"?`/,
  );
  assert.equal(gh.writes.length, 2);
});

test("an unexpected repository at the destination asks for a manual check", async (t) => {
  const { opts, gh } = await setup(t, "-y");
  gh.wrongDestination = true;
  const message = await failure(run(opts, gh, unexpected));
  assert.match(message, /Check ownership and archive status/);
  assert.doesNotMatch(message, /wspace remove/);
});
