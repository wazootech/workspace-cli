/**
 * Runtime edge — the one module in `src/` that touches the host runtime.
 *
 * `wspace` runs on Bun (from source or as a `bun build --compile` binary), and
 * on Node, Bun and Deno from the npm package. Two host interfaces do not exist on Node, so both are owned here:
 *
 *  - Deno's `Deno.*` globals, replaced with `node:` builtins; Deno implements
 *    the `node:` specifiers natively, so one implementation serves both
 *    runtimes;
 *  - `@std/fs`, which is Deno-only. Its `exists` and `walk` call the `Deno`
 *    global directly — in the TypeScript source *and* in the published
 *    JavaScript — so importing it type-checks and tests clean on Deno while
 *    throwing `ReferenceError: Deno is not defined` on Node. The two call
 *    shapes this CLI needs live here instead, as {@link pathExists} and
 *    {@link readDirectory}, which supports the walker in walk.ts.
 *
 * Nothing else in `src/` may import `node:*` or `@std/fs`. `@std/path` and
 * `@std/cli` are runtime-neutral and stay in use.
 *
 * Two host details genuinely differ and must not be hand-normalised:
 *
 *  - the OS name is `"windows"` on `Deno.build.os` and `"win32"` on
 *    `process.platform`, so platform checks go through {@link isWindows};
 *  - `Deno.args` has no Node equivalent, and `process.argv` is shaped
 *    `[runtime, scriptOrBinary, ...args]` on all of `deno run`, a compiled
 *    binary, and `node <script>` alike, so {@link cliArgs} drops the first two.
 *
 * See docs/adr/0007-runtime-neutral-engine.md.
 */

import { createInterface } from "node:readline";
import { spawn } from "node:child_process";
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  realpath,
  rm,
  rmdir,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import process from "node:process";
import { isAbsolute, join, relative } from "@std/path";

/** Output of a finished subprocess. Mirrors `Deno.Command#output()`. */
export interface ProcessResult {
  code: number;
  stdout: string;
  stderr: string;
}

/**
 * Run `binary` with `args` and capture both output streams.
 *
 * Resolves for every exit code, including non-zero: callers classify failure
 * from `code`, exactly as they did with `Deno.Command#output()`. Rejects only
 * when the binary cannot be spawned at all — for example when `gh` is not
 * installed — which is the shape `createMissingRemote` relies on to
 * report "gh CLI is not available".
 *
 * Stdin is detached so a subprocess can never block on a prompt (a credential
 * prompt from `git ls-remote` would otherwise hang the CLI).
 */
export function runProcess(
  binary: string,
  args: string[],
  options: { cwd?: string } = {},
): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, {
      cwd: options.cwd,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => {
      resolve({
        code: code ?? 0,
        stdout: stdout.trim(),
        stderr: stderr.trim(),
      });
    });
  });
}

/** Current working directory. */
export const currentDirectory = (): string => process.cwd();

/** terminalLines reads interactive input only, never a pipe. */
export function terminalLines() {
  const { stdin, stderr } = process;
  if (!stdin.isTTY || !stderr.isTTY) return;
  const lines = createInterface({ input: stdin, output: stderr });
  lines.once("close", () => stdin.unref());
  return lines;
}

/** CLI arguments: everything after the runtime and script/binary paths. */
export function cliArgs(): string[] {
  return process.argv.slice(2);
}

/** One environment variable, or undefined when it is not set. */
export const environmentVariable = (name: string): string | undefined =>
  process.env[name];

/**
 * Set the process exit code.
 *
 * Deliberately not `process.exit()`: exiting immediately can truncate buffered
 * stdout when output is piped, which would corrupt `--json` consumers. Setting
 * the code lets the event loop drain, and both runtimes honour it.
 */
export function exit(code: number): void {
  process.exitCode = code;
}

/** Read a file as UTF-8 text. Rejects when the file is missing. */
export function readTextFile(path: string): Promise<string> {
  return readFile(path, "utf8");
}

/** Write UTF-8 text to a file, creating or truncating it. */
export function writeTextFile(path: string, text: string): Promise<void> {
  return writeFile(path, text, "utf8");
}

/** Create a directory and any missing parents. Succeeds if it exists. */
export async function makeDirectory(path: string): Promise<void> {
  await mkdir(path, { recursive: true });
}

/** A directory entry, carrying the parts of `Deno.DirEntry` this CLI uses. */
export interface DirectoryEntry {
  name: string;
  isDirectory: boolean;
  /** A symbolic link or a Windows junction, whatever it points to. */
  isLink: boolean;
}

/** List a directory. Rejects when it is missing or unreadable. */
export async function readDirectory(path: string): Promise<DirectoryEntry[]> {
  const entries = await readdir(path, { withFileTypes: true });
  return entries.map((entry) => ({
    name: entry.name,
    isDirectory: entry.isDirectory(),
    isLink: entry.isSymbolicLink(),
  }));
}

/**
 * Whether a path exists, of any kind. Never rejects.
 *
 * Matches `@std/fs`'s `exists` for the cases this CLI hits, with one
 * deliberate divergence it does not share: a path that exists but cannot be
 * stat'd — permission denied, for instance — reads as absent here, where
 * `exists` reports it as present. Callers that must tell "missing" from
 * "unreadable" apart should use {@link readTextFile} or `stat` directly.
 */
export function pathExists(path: string): Promise<boolean> {
  return stat(path).then(
    () => true,
    () => false,
  );
}

/**
 * Recursively delete a path. Like `Deno.remove(dir, { recursive: true })`, this
 * rejects — without deleting anything — when the path does not exist.
 */
export function removePath(path: string): Promise<void> {
  return rm(path, { recursive: true });
}

/** Whether the path is itself a directory. A symlink is not, even to one. */
export async function isRealDirectory(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * isInsideDirectory compares real paths, so neither a link nor a short Windows
 * name can disguise either side. Rejects when one of them does not exist.
 */
export async function isInsideDirectory(
  root: string,
  path: string,
): Promise<boolean> {
  const from = relative(await realpath(root), await realpath(path));
  return !isAbsolute(from) && !/^\.\.(?:[\\/]|$)/.test(from);
}

/**
 * junctionLeaves says whether a link may be a junction to a directory outside
 * `root`. Windows reports junctions as links, but a junction's target is always
 * absolute. False for a relative link, a broken one and one to a file. Rejects
 * when the target cannot be read. The target is resolved in full, because a name
 * inside `root` can pass through another link that leaves it.
 */
export async function junctionLeaves(
  link: string,
  root: string,
): Promise<boolean> {
  if (!isAbsolute(await readlink(link))) return false;
  try {
    if (!(await stat(link)).isDirectory()) return false;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return false;
    }
    throw error;
  }
  return !(await isInsideDirectory(root, link));
}

/** Remove one directory, rejecting unless it is empty. Never recursive. */
export function removeEmptyDirectory(path: string): Promise<void> {
  return rmdir(path);
}

/** Create a unique temporary directory under the OS temp root. */
export function makeTempDirectory(prefix: string): Promise<string> {
  return mkdtemp(join(tmpdir(), prefix));
}

/**
 * True on Windows. `Deno.build.os` spells this `"windows"` and
 * `process.platform` spells it `"win32"`, so callers must not compare against
 * the literal themselves.
 */
export const isWindows = (): boolean => process.platform === "win32";
