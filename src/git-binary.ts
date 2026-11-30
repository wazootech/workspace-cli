import { join } from "@std/path/windows";
import { isWindows, pathExists, runProcess } from "./runtime.ts";
import type { ProcessResult } from "./runtime.ts";

/**
 * Commands that only read the local repository. Network traffic and anything
 * that writes keep using `git` exactly as PATH finds it.
 */
const LOCAL_READS =
  /^(status|symbolic-ref --short|rev-parse|rev-list|show-ref|config --get|worktree list|diff --quiet|reflog show)( |$)/;

export function isLocalRead(args: string[]): boolean {
  const command = args.filter((arg) => arg !== "--no-optional-locks");
  return LOCAL_READS.test(command.join(" "));
}

/** Git for Windows' `git --exec-path`: `<root>/<arch>/libexec/git-core`. */
const EXEC_PATH =
  /^([A-Za-z]:[\\/].*[\\/](?:mingw64|mingw32|clangarm64))[\\/]libexec[\\/]git-core$/;

/** The executable beside an exec path, when it is a Git for Windows one. */
export function directGitPath(execPath: string): string | undefined {
  const root = execPath.match(EXEC_PATH)?.[1];
  return root === undefined ? undefined : join(root, "bin", "git.exe");
}

/** The parts of the host the lookup needs, replaceable in tests. */
export interface GitHost {
  windows: boolean;
  run: typeof runProcess;
  exists: typeof pathExists;
}

/**
 * Build the runner for local reads. Git for Windows puts a launcher on PATH
 * that starts the real `git.exe` as a second process. The runner asks once
 * where that executable is and starts it directly, falling back to `git`
 * whenever it cannot be found or started.
 */
export function localReadRunner(
  host: GitHost = { windows: isWindows(), run: runProcess, exists: pathExists },
): (args: string[], cwd?: string) => Promise<ProcessResult> {
  let lookup: Promise<string | undefined> | undefined;

  const locate = async () => {
    if (!host.windows) return undefined;
    try {
      const { code, stdout } = await host.run("git", ["--exec-path"]);
      const path = code === 0 ? directGitPath(stdout) : undefined;
      return path !== undefined && (await host.exists(path)) ? path : undefined;
    } catch {
      return undefined;
    }
  };

  return async (args, cwd) => {
    const direct = await (lookup ??= locate());
    if (direct !== undefined) {
      try {
        return await host.run(direct, args, { cwd });
      } catch {
        // Not startable, e.g. a Deno `--allow-run` list naming only `git`.
      }
    }
    return await host.run("git", args, { cwd });
  };
}

/** Shared so the executable is looked up once per process. */
export const runLocalRead = localReadRunner();
