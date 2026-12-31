/** The flags whose rules span more than one of them, as parsed. */
interface ParsedFlags {
  local: boolean;
  create: boolean;
  url?: string;
  visibility?: string;
  owner?: string;
  host?: string;
  name?: string;
}

/** parseTags splits --tags values, or returns undefined when there are none. */
export function parseTags(
  command: string,
  values: string[],
): string[] | undefined {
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

/** parseForks returns the parallel clone limit, or undefined for one at a time. */
export function parseForks(
  command: string,
  parallel: boolean,
  value?: string,
): number | undefined {
  if (!parallel && value === undefined) return undefined;
  if (command !== "install")
    throw new Error("--parallel and --forks require install");
  if (!parallel) throw new Error("--forks requires --parallel");
  if (value === undefined) return 4;
  const forks = Number(value);
  if (!Number.isSafeInteger(forks) || forks <= 0) {
    throw new Error("--forks requires a positive integer");
  }
  return forks;
}

/** parseLocal rejects --local with a flag that names a remote. */
export function parseLocal(command: string, flags: ParsedFlags): boolean {
  if (!flags.local) return false;
  if (!["add", "init"].includes(command))
    throw new Error("--local requires add or init");
  const { url, visibility, owner, host, name } = flags;
  const named = [url, visibility, owner, host, name];
  if (flags.create || named.some((value) => value !== undefined)) {
    throw new Error(
      "--local takes positional names and cannot be combined with --name, --url, --create, --visibility, --owner or --host",
    );
  }
  return true;
}
