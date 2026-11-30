import { join } from "@std/path";
import { defaultBranch, type GitRunner } from "./git.ts";
import type { CheckoutStatus } from "./git-status.ts";
import { environmentVariable, pathExists, readTextFile } from "./runtime.ts";

/** Set, these make git read refs from somewhere other than `.git`. */
const REDIRECTS = ["GIT_DIR", "GIT_COMMON_DIR"];
const HEAD = /^(ref: refs\/\S+|[0-9a-f]{40}|[0-9a-f]{64})\n$/;
const OBJECT_ID = /^([0-9a-f]{40}|[0-9a-f]{64})\n$/;
const SYMREF = /^ref: refs\/remotes\/origin\/(\S+)\n$/;
/** A branch name that is certainly valid and safe to use as a file path. */
const PLAIN_NAME = /^[\w-]+(\.[\w-]+)*(\/[\w-]+(\.[\w-]+)*)*$/;
const RESERVED_NAME = /\.lock(\/|$)|(^|\/)HEAD$/;
const PACKED_LINE = /^(\^[0-9a-f]+|([0-9a-f]{40}|[0-9a-f]{64}) refs\/\S+)$/;
/** Windows git cannot open longer paths unless `core.longpaths` is set. */
const PATH_LIMIT = 240;

/** Names in `packed-refs`, or undefined when git might reject the file. */
async function packedRefs(gitDir: string): Promise<Set<string> | undefined> {
  const path = join(gitDir, "packed-refs");
  if (!(await pathExists(path))) return new Set();
  const lines = (await readTextFile(path)).split("\n");
  if (lines.pop() !== "") return undefined;
  if (lines[0]?.startsWith("# ")) lines.shift();
  if (!lines.every((line) => PACKED_LINE.test(line))) return undefined;
  return new Set(lines.map((line) => line.slice(line.indexOf(" ") + 1)));
}

async function readOrdinary(repoPath: string): Promise<string | undefined> {
  if (REDIRECTS.some((name) => environmentVariable(name) !== undefined)) return;
  const gitDir = join(repoPath, ".git");
  const read = (file: string) => readTextFile(join(gitDir, file));
  const has = (file: string) => pathExists(join(gitDir, file));
  // Git skips a `.git` it does not accept and answers from an enclosing
  // repository. A `.git` file fails here too: HEAD cannot be read through it.
  if (!HEAD.test(await read("HEAD")) || !(await has("objects"))) return;
  if (await has("commondir")) return;
  // Reftable, or any later ref storage, has to be declared in the config.
  if (/refstorage/i.test(await read("config"))) return;

  const symref = await read("refs/remotes/origin/HEAD");
  const branch = symref.match(SYMREF)?.[1];
  if (!branch || !PLAIN_NAME.test(branch) || RESERVED_NAME.test(branch)) return;
  const short = `origin/${branch}`;
  const target = `refs/remotes/${short}`;
  if (join(gitDir, target).length > PATH_LIMIT) return;
  const packed = await packedRefs(gitDir);
  if (!packed) return;
  // The target has to be a direct ref: git follows a symref chain to its end.
  const direct = (await has(target))
    ? OBJECT_ID.test(await read(target))
    : packed.has(target);
  if (!direct) return;
  // Any of these makes the short name ambiguous, and git prints a longer one.
  for (const prefix of ["", "refs/", "refs/tags/", "refs/heads/"]) {
    const rival = prefix + short;
    if (packed.has(rival) || (await has(rival))) return;
  }
  return branch;
}

/**
 * The branch `git symbolic-ref --short refs/remotes/origin/HEAD` would name,
 * read from the files of an ordinary checkout. Undefined means "ask git":
 * something is unusual, or unreadable, and the files might answer differently.
 */
export async function readOriginHead(
  repoPath: string,
): Promise<string | undefined> {
  try {
    return await readOrdinary(repoPath);
  } catch {
    return undefined;
  }
}

/**
 * `defaultBranch` for a checkout whose status is being read alongside, without a
 * second git process where possible. The files count only once status has
 * succeeded: git refuses repositories (broken config, unknown format, another
 * owner) whose ref files look fine.
 */
export async function checkoutDefaultBranch(
  g: GitRunner,
  repoPath: string,
  status: Promise<CheckoutStatus>,
): Promise<string | undefined> {
  const onDisk = await readOriginHead(repoPath);
  if (onDisk !== undefined && (await status).error === undefined) return onDisk;
  return await defaultBranch(g, repoPath);
}
