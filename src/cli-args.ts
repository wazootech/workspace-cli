import { parseArgs } from "@std/cli/parse-args";
import type { CliOptions } from "@/cli-options.ts";
import { usage } from "@/usage.ts";

const COMMANDS = [
  "check",
  "init",
  "install",
  "add",
  "remove",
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

function parseTags(command: string, values: string[]): string[] | undefined {
  if (!values.length) return undefined;
  if (!["check", "install", "update", "sweep"].includes(command)) {
    throw new Error(`--tags is not supported by ${command}`);
  }
  const tags = values.flatMap((value) =>
    value.split(",").map((tag) => tag.trim()),
  );
  if (tags.includes("")) throw new Error("--tags requires non-empty tags");
  return tags;
}

/** parseCliArgs validates command-line options before running a command. */
export function parseCliArgs(args: string[]): CliOptions {
  const parsed = parseArgs(args, {
    boolean: [
      "local",
      "help",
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
      "manifest",
      "workspace",
      "host",
      "owner",
      "url",
      "name",
      "visibility",
    ],
    alias: { h: "help" },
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
  if (parsed.local) {
    if (!["add", "init"].includes(command))
      throw new Error("--local requires add or init");
    if (
      parsed.create ||
      [
        parsed.url,
        parsed.visibility,
        parsed.owner,
        parsed.host,
        parsed.name,
      ].some((value) => value !== undefined)
    ) {
      throw new Error(
        "--local takes positional names and cannot be combined with --name, --url, --create, --visibility, --owner or --host",
      );
    }
  }
  return {
    local: parsed.local,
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
    tags: parseTags(command, parsed.tags),
    asWorkspace: parsed["as-workspace"] ?? false,
    deleteRemote: parsed["delete-remote"] ?? false,
    force: parsed.force ?? false,
    strict: parsed.strict ?? false,
    offline: parsed.offline ?? false,
    deps: parsed.deps ?? false,
  };
}
