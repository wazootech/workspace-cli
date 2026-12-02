# ADR-0008: Publish on npm as `@wazootech/workspace`

- Status: accepted
- Date: 2026-12
- Amends: ADR-0004 (package name and install path), ADR-0007 (how Node users get
  the package)
- Related: [wazootech/workspace#85](https://github.com/wazootech/workspace/issues/85)

## Context

`wspace` was published on JSR as `@wazoo/workspace`. JSR's npm layer drops `bin`,
so it could not be run with `npx` or `bunx`, and Node users had to start
`node_modules/@wazoo/workspace/src/cli.js` by path. The organization decided to
move all of its packages to npm under one scope.

## Decision

1. The package is `@wazootech/workspace`, on npm only. The command stays `wspace`.
   `@wazoo/workspace` stops at 0.8.4.
2. `package.json` is the only manifest. `tsdown` builds `src/mod.ts` and
   `src/cli.ts` into `dist/`, as JavaScript with types.
3. The `@std` packages are bundled, because npm users can't install from JSR. The
   published package has no dependencies. `THIRD_PARTY_NOTICES.md` carries their
   licenses.
4. `bin/wspace.js` calls `main()` itself. `import.meta.main` does not exist before
   Node 24.2, so a command that relied on it would print nothing and exit 0.
5. CI installs the packed file into an empty project and uses it on Node, Bun and
   Deno, on Linux and Windows. The publish workflow checks the exact file it is
   about to publish, then the published version.

## Consequences

- `npx @wazootech/workspace`, `bunx @wazootech/workspace` and
  `deno run -A npm:@wazootech/workspace` all work.
- `npx wspace` runs someone else's package unless ours is installed (ADR-0004
  records that name). The README says so.
- Scripts that start `node_modules/@wazoo/workspace/src/cli.js` must call `wspace`
  instead. Files under `src/` are no longer published.
