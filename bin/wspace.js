#!/usr/bin/env node
// Calls main() itself: `import.meta.main` does not exist before Node 24.2.
import { main } from "../dist/cli.js";

process.exitCode = await main();
