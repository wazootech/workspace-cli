import { parseArgs } from "@std/cli/parse-args";
import { parseForks, parseLocal, parseTags } from "@/cli-flags.ts";
import type { CliOptions } from "@/cli-options.ts";
import { usage } from "@/usage.ts";

const COMMANDS = [
  "check",
  "init",
  "install",
  "add",
  "remove",
  "retire",
  "path",
  "update",
  "sweep",
  "workspaces",
  "validate",
];

const COMMAND_ALIASES: Record<string, string> = {
  i: "install",
};

/** CliHelp signals a successful help request. */
export class CliHelp extends Error {}

/** parseCliArgs validates command-line options before running a command. */
export function parseCliArgs(args: string[]): CliOptions {
  for (const arg of args) {
    if (arg === "--") break;
    if (arg.startsWith("--parallel="))
      throw new Error(
        "--parallel takes no value. Use --forks <N> with --parallel.",
      );
  }
  const parsed = parseArgs(args, {
    boolean: [
      "local",
      "help",
      "yes",
      "parallel",
      "json",
      "stale",
      "dry-run",
      "create",
      "as-workspace",
      "delete-remote",
      "force",
      "strict",
      "offline",
      "deps",
    ],
    collect: ["tags"],
    string: [
      "tags",
      "to",
      "forks",
      "manifest",
      "workspace",
      "host",
      "owner",
      "url",
      "name",
      "visibility",
    ],
    alias: { h: "help", y: "yes" },
  });
  if (parsed.help) {
    usage();
    throw new CliHelp();
  }
  if ("tags-expr" in parsed) {
    throw new Error("--tags-expr is not supported. Use --tags instead.");
  }
  const positional = parsed._.map(String);
  const command = COMMAND_ALIASES[positional[0]] ?? positional[0];
  if (!command || !COMMANDS.includes(command)) {
    console.error(`Unknown or missing command: ${positional[0] ?? "(none)"}\n`);
    usage();
    throw new Error(`Unknown or missing command: ${positional[0] ?? "(none)"}`);
  }
  if (command === "retire") {
    for (const arg of args) {
      if (
        arg.startsWith("-") &&
        !/^(?:-y|--yes|--json|--dry-run|--(?:manifest|to)(?:=.*)?)$/.test(arg)
      )
        throw new Error(`Unsupported retire option: ${arg}`);
    }
  } else if (parsed.yes || parsed.to !== undefined) {
    throw new Error("--to and --yes require retire");
  }
  return {
    ...(command === "retire" && { to: parsed.to, yes: parsed.yes }),
    local: parseLocal(command, parsed),
    command,
    subcommand: positional[1],
    manifestPath: parsed.manifest,
    host: parsed.host,
    owner: parsed.owner,
    url: parsed.url,
    name: parsed.name,
    visibility: parsed.visibility,
    create: parsed.create ?? false,
    json: parsed.json ?? false,
    dryRun: parsed["dry-run"] ?? false,
    positional: positional.slice(1),
    workspace: parsed.workspace,
    forks: parseForks(command, parsed.parallel, parsed.forks),
    tags: parseTags(command, parsed.tags),
    asWorkspace: parsed["as-workspace"] ?? false,
    deleteRemote: parsed["delete-remote"] ?? false,
    force: parsed.force ?? false,
    strict: parsed.strict ?? false,
    offline: parsed.offline ?? false,
    deps: parsed.deps ?? false,
  };
}
