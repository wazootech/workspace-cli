/**
 * The published `./cli` export. The build moves `cli.ts` into a file it shares
 * with the library, where `import.meta.main` is never true, so running this
 * export (`deno run npm:@wazootech/workspace/cli`) would do nothing and exit 0.
 * This file stays the entry, so it can start the command.
 */
import { main } from "./cli.ts";
import { exit } from "./runtime.ts";

export { main, run } from "./cli.ts";

if (import.meta.main) exit(await main());
