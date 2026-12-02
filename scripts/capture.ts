/** Run a command for `check-package.ts` and capture what it prints. */

import { spawnSync } from "node:child_process";
import process from "node:process";

export interface Result {
  command: string;
  code: number | null;
  stdout: string;
  /** Both streams, for error messages. */
  output: string;
}

/**
 * `npm` and `npx` are `.cmd` files on Windows, which only a shell can start.
 * The user's npm settings are ignored, so a local registry or peer setting
 * cannot hide a problem that strangers would hit.
 */
export function capture(command: string, args: string[], cwd: string): Result {
  const shell = process.platform === "win32";
  const child = spawnSync(
    command,
    shell ? args.map((a) => (/[\s&|<>^]/.test(a) ? `"${a}"` : a)) : args,
    {
      cwd,
      shell,
      encoding: "utf8",
      env: { ...process.env, npm_config_userconfig: "none", NO_COLOR: "1" },
    },
  );
  const stdout = (child.stdout ?? "").trim();
  const output = `${stdout}\n${child.stderr ?? ""}`.trim();
  return {
    command: [command, ...args].join(" "),
    code: child.status,
    stdout,
    output: child.error ? `${output}\n${child.error.message}` : output,
  };
}
